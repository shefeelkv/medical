from decimal import Decimal
from django.db import transaction
from django.utils import timezone
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.response import Response

from accounts.permissions import IsAdminOrDelivery
from audit.utils import log_audit
from finance.models import LedgerEntry
from inventory.services import InsufficientStockError, InventoryService
from sales.models import Order, OrderItem
from .models import Delivery, DeliveryItem


def generate_delivery_number():
    today = timezone.localdate().strftime('%Y%m%d')
    last = Delivery.objects.filter(delivery_number__startswith=f'DEL-{today}-').order_by('-id').first()
    seq = 1
    if last:
        try:
            seq = int(last.delivery_number.split('-')[-1]) + 1
        except (ValueError, IndexError):
            seq = Delivery.objects.count() + 1
    return f'DEL-{today}-{seq:04d}'


class DeliveryItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='order_item.product.name', read_only=True)
    product_sku = serializers.CharField(source='order_item.product.sku', read_only=True)
    base_unit = serializers.CharField(source='order_item.product.base_unit', read_only=True)
    batch_number = serializers.CharField(source='batch.batch_number', read_only=True, default='')

    class Meta:
        model = DeliveryItem
        fields = [
            'id', 'order_item', 'product_name', 'product_sku', 'base_unit',
            'batch', 'batch_number', 'ownership_type', 'delivered_base_qty',
            'unit_price_snapshot', 'unit_cost_snapshot', 'line_total',
        ]


class DeliverySerializer(serializers.ModelSerializer):
    order_number = serializers.CharField(source='order.order_number', read_only=True)
    shop_id = serializers.IntegerField(source='order.shop_id', read_only=True)
    shop_name = serializers.CharField(source='order.shop.name', read_only=True)
    delivered_by_name = serializers.SerializerMethodField()
    items = DeliveryItemSerializer(many=True, read_only=True)

    class Meta:
        model = Delivery
        fields = [
            'id', 'delivery_number', 'order', 'order_number', 'shop_id', 'shop_name',
            'delivered_by', 'delivered_by_name', 'delivery_date', 'status',
            'total_delivered_amount', 'notes', 'items', 'created_at',
        ]

    def get_delivered_by_name(self, obj):
        if not obj.delivered_by:
            return ''
        return obj.delivered_by.full_name or obj.delivered_by.username


class DeliveryViewSet(viewsets.ModelViewSet):
    queryset = (
        Delivery.objects.select_related('order__shop', 'delivered_by')
        .prefetch_related('items__order_item__product', 'items__batch')
        .all()
    )
    serializer_class = DeliverySerializer
    permission_classes = [permissions.IsAuthenticated]
    search_fields = ['delivery_number', 'order__order_number', 'order__shop__name']
    filterset_fields = ['order', 'delivered_by', 'delivery_date', 'status']

    def get_permissions(self):
        if self.action in ('create', 'update', 'partial_update', 'destroy'):
            return [IsAdminOrDelivery()]
        return [permissions.IsAuthenticated()]

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        order_id = request.data.get('order')
        items_input = request.data.get('items', [])
        delivery_date = request.data.get('delivery_date') or timezone.localdate().isoformat()
        delivered_by_id = request.data.get('delivered_by') or request.user.id
        notes = request.data.get('notes', '')

        order = Order.objects.select_for_update().select_related('shop').filter(pk=order_id).first()
        if not order:
            return Response({'detail': 'Order not found.'}, status=status.HTTP_404_NOT_FOUND)
        if order.status in ('CANCELLED', 'DELIVERED'):
            return Response({'detail': f'Order is already {order.status}.'}, status=status.HTTP_400_BAD_REQUEST)
        if not items_input:
            return Response({'detail': 'Provide at least one item quantity to deliver.'}, status=status.HTTP_400_BAD_REQUEST)

        delivery = Delivery.objects.create(
            delivery_number=generate_delivery_number(),
            order=order,
            delivered_by_id=delivered_by_id,
            delivery_date=delivery_date,
            notes=notes,
            created_by=request.user,
        )

        total_delivered_value = Decimal('0.00')

        try:
            oi_ids = [row.get('order_item') for row in items_input if int(row.get('delivered_base_qty', 0)) > 0]
            oi_map = {
                oi.id: oi
                for oi in OrderItem.objects.select_for_update().select_related('product').filter(
                    order=order, id__in=oi_ids
                )
            }
            delivery_items_to_create = []
            order_items_to_update = []

            for row in items_input:
                oi_id = row.get('order_item')
                qty_to_deliver = int(row.get('delivered_base_qty', 0))
                if qty_to_deliver <= 0:
                    continue

                oi = oi_map.get(int(oi_id)) if oi_id is not None else None
                if not oi:
                    raise ValueError(f'Order item {oi_id} does not belong to order {order.order_number}.')

                if qty_to_deliver > oi.base_quantity_pending:
                    raise ValueError(
                        f'Cannot deliver {qty_to_deliver} of {oi.product.name}; only {oi.base_quantity_pending} pending.'
                    )

                # Atomic FEFO stock deduction (prevents negative stock)
                deductions = InventoryService.deduct_fefo(
                    product=oi.product,
                    quantity=qty_to_deliver,
                    transaction_type='DELIVERY_OUT',
                    reference_type='Delivery',
                    reference_id=str(delivery.id),
                    notes=f'{delivery.delivery_number} for {order.order_number} ({order.shop.name})',
                    user=request.user,
                )

                for batch, taken_qty in deductions:
                    line_total = oi.unit_price * taken_qty
                    delivery_items_to_create.append(
                        DeliveryItem(
                            delivery=delivery,
                            order_item=oi,
                            batch=batch,
                            ownership_type=batch.ownership_type,
                            delivered_base_qty=taken_qty,
                            unit_price_snapshot=oi.unit_price,
                            unit_cost_snapshot=batch.unit_cost,
                            line_total=line_total,
                        )
                    )
                    total_delivered_value += line_total

                oi.base_quantity_delivered += qty_to_deliver
                order_items_to_update.append(oi)

            if delivery_items_to_create:
                DeliveryItem.objects.bulk_create(delivery_items_to_create)
            if order_items_to_update:
                OrderItem.objects.bulk_update(order_items_to_update, ['base_quantity_delivered'])

            if total_delivered_value <= Decimal('0.00'):
                raise ValueError('No positive delivery quantities were processed.')

            delivery.total_delivered_amount = total_delivered_value
            delivery.save(update_fields=['total_delivered_amount'])

            # Update order status (PARTIALLY_DELIVERED or DELIVERED)
            order.refresh_delivery_status()

            # CRITICAL BUSINESS RULE:
            # Only delivered quantities create sales receivables in the shop ledger!
            LedgerEntry.objects.create(
                shop=order.shop,
                entry_type='DELIVERED_SALE',
                entry_date=delivery_date,
                debit=total_delivered_value,
                credit=Decimal('0.00'),
                description=f'Delivery {delivery.delivery_number} (Order {order.order_number})',
                reference_type='Delivery',
                reference_id=str(delivery.id),
                created_by=request.user,
            )

            # Mark shop visited on delivery date so Today progress reflects deliveries
            from datetime import date as _date
            del_date_obj = delivery_date if isinstance(delivery_date, _date) else _date.fromisoformat(str(delivery_date))
            if not order.shop.last_visit_date or del_date_obj >= order.shop.last_visit_date:
                order.shop.last_visit_date = del_date_obj
                update_fields = ['last_visit_date', 'updated_at']
                if order.shop.next_visit_date and order.shop.next_visit_date <= del_date_obj:
                    order.shop.next_visit_date = None
                    update_fields.append('next_visit_date')
                order.shop.save(update_fields=update_fields)

            log_audit(
                user=request.user,
                action='DELIVER',
                entity_type='Delivery',
                entity_id=delivery.id,
                summary=f'Delivered {delivery.delivery_number} for {order.order_number} (₹{total_delivered_value})',
                new_data={
                    'order': order.order_number,
                    'delivered_amount': str(total_delivered_value),
                    'order_status': order.status,
                },
                request=request,
            )
            del_no = delivery.delivery_number
            ord_no = order.order_number
            shop_name_val = order.shop.name
            shop_id_val = order.shop_id
            del_amt = total_delivered_value
            del_prod_ids = [row.get('order_item') for row in items_input]
            del_order_id = order.id

            def _notify_delivery():
                from accounts.push import notify_low_stock_products, send_push_to_roles
                from products.models import Product as ProdModel
                send_push_to_roles(
                    ['ADMIN'],
                    title=f'Delivery Completed: {shop_name_val}',
                    body=f'{del_no} ({ord_no}) · ₹{del_amt}',
                    url=f'/shops/{shop_id_val}',
                    tag=f'delivery-{del_no}',
                )
                prod_ids = list(
                    OrderItem.objects.filter(id__in=del_prod_ids, order_id=del_order_id)
                    .values_list('product_id', flat=True)
                    .distinct()
                )
                if prod_ids:
                    notify_low_stock_products(ProdModel.objects.filter(id__in=prod_ids))

            transaction.on_commit(_notify_delivery)
            return Response(DeliverySerializer(delivery).data, status=status.HTTP_201_CREATED)

        except (InsufficientStockError, ValueError) as exc:
            transaction.set_rollback(True)
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
