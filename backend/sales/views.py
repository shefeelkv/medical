from decimal import Decimal
from django.db import transaction
from django.utils import timezone
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from accounts.permissions import IsSalesWriteOrReadOnly
from audit.utils import log_audit
from deliveries.models import Delivery, DeliveryItem
from deliveries.views import generate_delivery_number
from finance.models import LedgerEntry
from inventory.models import InventoryTransaction, StockBatch
from inventory.services import InsufficientStockError, InventoryService
from .models import Order
from .serializers import (
    OrderItemCreateSerializer,
    OrderSerializer,
    add_item_to_order,
    generate_order_number,
)


def _can_modify_order(user, order: Order) -> bool:
    if user.has_role('ADMIN'):
        return True
    return order.created_by_id == user.id and order.order_date == timezone.localdate()


def _reverse_order_deliveries(order: Order, user, reason: str):
    """Reverse all completed deliveries for an order (stock + consignment sold_qty + ledger)."""
    deliveries = list(
        Delivery.objects.select_for_update()
        .filter(order=order, status='COMPLETED')
        .prefetch_related('items__order_item__product', 'items__batch')
    )
    reversed_amount = Decimal('0.00')
    for d in deliveries:
        for di in d.items.all():
            if di.batch_id:
                batch = StockBatch.objects.select_for_update().get(pk=di.batch_id)
                batch.quantity_available += di.delivered_base_qty
                batch.save(update_fields=['quantity_available', 'updated_at'])
                InventoryTransaction.objects.create(
                    product=di.order_item.product,
                    batch=batch,
                    ownership_type=batch.ownership_type,
                    transaction_type='ADJUSTMENT',
                    quantity_change=di.delivered_base_qty,
                    balance_after=batch.quantity_available,
                    unit_cost=di.unit_cost_snapshot,
                    reference_type='OrderReversal',
                    reference_id=str(order.id),
                    notes=f'Reversal of {d.delivery_number}: {reason}',
                    created_by=user,
                )
                if batch.ownership_type == 'CONSIGNMENT' and batch.consignment_item_id:
                    ci = batch.consignment_item
                    ci.sold_qty = max(0, ci.sold_qty - di.delivered_base_qty)
                    ci.save(update_fields=['sold_qty'])

        if d.total_delivered_amount > 0:
            LedgerEntry.objects.create(
                shop=order.shop,
                entry_type='ADJUSTMENT',
                entry_date=timezone.localdate(),
                debit=Decimal('0.00'),
                credit=d.total_delivered_amount,
                description=f'Reversal of {d.delivery_number} ({order.order_number}): {reason}'[:255],
                reference_type='OrderReversal',
                reference_id=str(order.id),
                created_by=user,
            )
            reversed_amount += d.total_delivered_amount

        d.status = 'CANCELLED'
        d.notes = (f'{d.notes}\nReversed: {reason}').strip()
        d.save(update_fields=['status', 'notes'])

    # Reset delivered qty on order items
    for oi in order.items.all():
        if oi.base_quantity_delivered != 0:
            oi.base_quantity_delivered = 0
            oi.save(update_fields=['base_quantity_delivered'])

    return reversed_amount


class OrderViewSet(viewsets.ModelViewSet):
    queryset = (
        Order.objects.select_related('shop', 'route', 'created_by')
        .prefetch_related('items__product')
        .all()
    )
    serializer_class = OrderSerializer
    permission_classes = [IsSalesWriteOrReadOnly]
    search_fields = ['order_number', 'shop__name', 'shop__place', 'notes']
    filterset_fields = ['shop', 'route', 'status', 'order_date']

    def get_queryset(self):
        qs = super().get_queryset()
        if self.request.query_params.get('pending') == '1':
            qs = qs.filter(status__in=['CONFIRMED', 'PENDING_DELIVERY', 'PARTIALLY_DELIVERED'])
        return qs

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        data = request.data
        client_offline_id = data.get('client_offline_id') or None
        if client_offline_id:
            existing = Order.objects.filter(client_offline_id=client_offline_id).first()
            if existing:
                return Response(
                    {
                        'detail': 'Order already synced (idempotent).',
                        'order': OrderSerializer(existing).data,
                        'duplicate': True,
                    },
                    status=status.HTTP_200_OK,
                )

        items_raw = data.get('items', [])
        if not items_raw:
            return Response({'detail': 'At least one product item is required.'}, status=status.HTTP_400_BAD_REQUEST)

        item_serializer = OrderItemCreateSerializer(data=items_raw, many=True)
        item_serializer.is_valid(raise_exception=True)

        shop_id = data.get('shop')
        route_id = data.get('route') or None
        order_date = data.get('order_date') or timezone.localdate().isoformat()
        order_status = data.get('status', 'CONFIRMED')
        if order_status not in ('DRAFT', 'CONFIRMED', 'PENDING_DELIVERY'):
            order_status = 'CONFIRMED'

        from shops.models import Shop
        shop = Shop.objects.filter(pk=shop_id).first()
        if not shop:
            return Response({'detail': 'Shop not found.'}, status=status.HTTP_404_NOT_FOUND)

        order = Order.objects.create(
            order_number=generate_order_number(),
            shop=shop,
            route_id=route_id or shop.route_id,
            order_date=order_date,
            status=order_status,
            notes=data.get('notes', ''),
            client_offline_id=client_offline_id,
            created_by=request.user,
            updated_by=request.user,
        )

        for item_data in item_serializer.validated_data:
            add_item_to_order(order, item_data)

        order.recalculate_totals()
        shop.last_order_date = order_date
        shop.save(update_fields=['last_order_date'])

        log_audit(
            user=request.user,
            action='SYNC' if client_offline_id else 'CREATE',
            entity_type='Order',
            entity_id=order.id,
            summary=f'Created order {order.order_number} for {shop.name} (₹{order.total_amount})',
            new_data={'order_number': order.order_number, 'total': str(order.total_amount), 'status': order.status},
            request=request,
        )
        shop_name = shop.name
        order_no = order.order_number
        order_total = order.total_amount
        shop_id_val = shop.id
        transaction.on_commit(
            lambda: __import__('accounts.push', fromlist=['send_push_to_roles']).send_push_to_roles(
                ['ADMIN', 'DELIVERY'],
                title=f'New Order: {shop_name}',
                body=f'{order_no} · ₹{order_total}',
                url=f'/shops/{shop_id_val}',
                tag=f'order-{order_no}',
            )
        )
        return Response(OrderSerializer(order).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def add_items(self, request, pk=None):
        """Repeat-order method B: Add products to an existing pending/confirmed order."""
        order = self.get_object()
        if order.status in ('DELIVERED', 'CANCELLED'):
            return Response(
                {'detail': 'Cannot modify a delivered or cancelled order.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        items_raw = request.data.get('items', [])
        if not items_raw:
            return Response({'detail': 'No items provided.'}, status=status.HTTP_400_BAD_REQUEST)
        item_serializer = OrderItemCreateSerializer(data=items_raw, many=True)
        item_serializer.is_valid(raise_exception=True)
        old_total = str(order.total_amount)
        for item_data in item_serializer.validated_data:
            add_item_to_order(order, item_data)
        order.recalculate_totals()
        order.refresh_delivery_status()
        order.updated_by = request.user
        order.save(update_fields=['updated_by'])
        log_audit(
            user=request.user, action='UPDATE', entity_type='Order',
            entity_id=order.id, summary=f'Added {len(items_raw)} item(s) to {order.order_number}',
            old_data={'total': old_total}, new_data={'total': str(order.total_amount)}, request=request,
        )
        return Response(OrderSerializer(order).data)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def repeat(self, request, pk=None):
        """Repeat-order method A: Create a brand new order copying items from a previous order."""
        source = self.get_object()
        new_order = Order.objects.create(
            order_number=generate_order_number(),
            shop=source.shop,
            route=source.route,
            order_date=timezone.localdate(),
            status='CONFIRMED',
            notes=f'Repeat of {source.order_number}',
            created_by=request.user,
            updated_by=request.user,
        )
        for src_item in source.items.select_related('product').all():
            add_item_to_order(
                new_order,
                {
                    'product': src_item.product,
                    'unit_type': src_item.unit_type,
                    'ordered_qty': src_item.ordered_qty,
                },
            )
        new_order.recalculate_totals()
        source.shop.last_order_date = new_order.order_date
        source.shop.save(update_fields=['last_order_date'])
        log_audit(
            user=request.user, action='CREATE', entity_type='Order',
            entity_id=new_order.id, summary=f'Repeated order {source.order_number} as {new_order.order_number}',
            request=request,
        )
        return Response(OrderSerializer(new_order).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def cancel(self, request, pk=None):
        """Cancel order/bill with automatic reversal of delivered stock and shop ledger. Order number is never reused."""
        order = Order.objects.select_for_update().select_related('shop').get(pk=pk)
        if not _can_modify_order(request.user, order):
            return Response(
                {'detail': 'Staff can only edit or cancel their own orders from today.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if order.status == 'CANCELLED':
            return Response({'detail': 'Order is already cancelled.'}, status=status.HTTP_400_BAD_REQUEST)

        reason = request.data.get('reason', 'Order cancelled')
        old_status = order.status
        old_total = str(order.total_amount)
        reversed_amount = _reverse_order_deliveries(order, request.user, reason)

        order.status = 'CANCELLED'
        order.notes = (f'{order.notes}\nCancelled: {reason}').strip()
        order.updated_by = request.user
        order.save(update_fields=['status', 'notes', 'updated_by', 'updated_at'])

        log_audit(
            user=request.user,
            action='REVERSE',
            entity_type='Order',
            entity_id=order.id,
            summary=f'Cancelled order {order.order_number} (reversed ₹{reversed_amount})',
            old_data={'status': old_status, 'total': old_total},
            new_data={'status': 'CANCELLED', 'reversed_amount': str(reversed_amount)},
            request=request,
        )
        return Response(
            {
                'detail': f'Order {order.order_number} cancelled.',
                'reversed_amount': float(reversed_amount),
                'order': OrderSerializer(order).data,
            }
        )

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def edit_order(self, request, pk=None):
        """Edit an order: reverses prior delivered stock & ledger, then applies corrected items & optional delivery."""
        order = Order.objects.select_for_update().select_related('shop').get(pk=pk)
        if not _can_modify_order(request.user, order):
            return Response(
                {'detail': 'Staff can only edit their own orders from today.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if order.status == 'CANCELLED':
            return Response({'detail': 'Cannot edit a cancelled order.'}, status=status.HTTP_400_BAD_REQUEST)

        items_raw = request.data.get('items', [])
        if not items_raw:
            return Response({'detail': 'Provide at least one item.'}, status=status.HTTP_400_BAD_REQUEST)
        reason = request.data.get('reason', 'Order edited')
        old_total = str(order.total_amount)
        old_items_snapshot = [
            {'product': i.product.name, 'qty': i.ordered_qty, 'delivered': i.base_quantity_delivered, 'price': str(i.unit_price)}
            for i in order.items.select_related('product').all()
        ]

        # 1. Reverse existing completed deliveries (stock + ledger)
        _reverse_order_deliveries(order, request.user, reason)

        # 2. Update/create items WITHOUT deleting historical OrderItems referenced by DeliveryItems
        existing_by_key = {
            (oi.product_id, oi.unit_type): oi
            for oi in order.items.all()
        }
        seen_ids = set()
        delivered_to_apply = []
        for row in items_raw:
            ser = OrderItemCreateSerializer(data=row)
            ser.is_valid(raise_exception=True)
            vd = ser.validated_data
            product = vd['product']
            unit_type = vd.get('unit_type', 'PIECE')
            key = (product.id, unit_type)

            if key in existing_by_key and existing_by_key[key].id not in seen_ids:
                oi = existing_by_key[key]
                conv = product.box_conversion_qty if unit_type == 'BOX' else 1
                ordered_qty = int(vd['ordered_qty'])
                base_qty = ordered_qty * conv
                oi.ordered_qty = ordered_qty
                oi.conversion_qty_snapshot = conv
                oi.base_quantity_ordered = base_qty
                oi.base_quantity_delivered = 0
                if vd.get('unit_price') is not None:
                    oi.unit_price = Decimal(str(vd['unit_price']))
                oi.line_total = oi.unit_price * base_qty
                oi.save()
            else:
                oi = add_item_to_order(order, vd)

            seen_ids.add(oi.id)
            del_qty = int(row.get('delivered_qty', 0))
            if del_qty > 0:
                conv = oi.conversion_qty_snapshot
                delivered_to_apply.append((oi, min(oi.base_quantity_ordered, del_qty * conv)))

        # Delete only unused OrderItems; zero out any referenced by historical DeliveryItems
        for oi in order.items.exclude(id__in=seen_ids):
            if oi.delivery_items.exists():
                oi.ordered_qty = 0
                oi.base_quantity_ordered = 0
                oi.base_quantity_delivered = 0
                oi.line_total = Decimal('0.00')
                oi.save(update_fields=['ordered_qty', 'base_quantity_ordered', 'base_quantity_delivered', 'line_total'])
            else:
                oi.delete()

        order.recalculate_totals()
        order.status = 'CONFIRMED'
        order.updated_by = request.user
        order.save(update_fields=['status', 'updated_by', 'updated_at'])

        # 3. Re-deliver corrected quantities atomically if provided
        if delivered_to_apply:
            try:
                delivery = Delivery.objects.create(
                    delivery_number=generate_delivery_number(),
                    order=order,
                    delivered_by=request.user,
                    delivery_date=timezone.localdate(),
                    notes=f'Corrected delivery ({reason})',
                    created_by=request.user,
                )
                del_total = Decimal('0.00')
                for oi, base_qty in delivered_to_apply:
                    deductions = InventoryService.deduct_fefo(
                        product=oi.product,
                        quantity=base_qty,
                        transaction_type='DELIVERY_OUT',
                        reference_type='Delivery',
                        reference_id=str(delivery.id),
                        notes=f'{delivery.delivery_number} (edit of {order.order_number})',
                        user=request.user,
                    )
                    for batch, taken in deductions:
                        lt = oi.unit_price * taken
                        DeliveryItem.objects.create(
                            delivery=delivery,
                            order_item=oi,
                            batch=batch,
                            ownership_type=batch.ownership_type,
                            delivered_base_qty=taken,
                            unit_price_snapshot=oi.unit_price,
                            unit_cost_snapshot=batch.unit_cost,
                            line_total=lt,
                        )
                        del_total += lt
                    oi.base_quantity_delivered = base_qty
                    oi.save(update_fields=['base_quantity_delivered'])
                delivery.total_delivered_amount = del_total
                delivery.save(update_fields=['total_delivered_amount'])
                LedgerEntry.objects.create(
                    shop=order.shop,
                    entry_type='DELIVERED_SALE',
                    entry_date=timezone.localdate(),
                    debit=del_total,
                    credit=Decimal('0.00'),
                    description=f'Corrected bill {delivery.delivery_number} ({order.order_number})',
                    reference_type='Delivery',
                    reference_id=str(delivery.id),
                    created_by=request.user,
                )
            except InsufficientStockError as exc:
                transaction.set_rollback(True)
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        order.refresh_delivery_status()
        log_audit(
            user=request.user,
            action='UPDATE',
            entity_type='Order',
            entity_id=order.id,
            summary=f'Edited order {order.order_number}: {reason}',
            old_data={'total': old_total, 'items': old_items_snapshot},
            new_data={'total': str(order.total_amount), 'status': order.status},
            request=request,
        )
        return Response(OrderSerializer(order).data)

    @action(detail=False, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def sync_offline(self, request):
        """Process batch of offline order drafts with conflict/idempotency reporting."""
        drafts = request.data.get('orders', [])
        results = []
        for draft in drafts:
            cid = draft.get('client_offline_id')
            if cid and Order.objects.filter(client_offline_id=cid).exists():
                existing = Order.objects.get(client_offline_id=cid)
                results.append({'client_offline_id': cid, 'status': 'duplicate', 'order_number': existing.order_number})
                continue
            try:
                with transaction.atomic():
                    items_ser = OrderItemCreateSerializer(data=draft.get('items', []), many=True)
                    items_ser.is_valid(raise_exception=True)
                    from shops.models import Shop
                    shop = Shop.objects.get(pk=draft['shop'])
                    order = Order.objects.create(
                        order_number=generate_order_number(),
                        shop=shop,
                        route_id=draft.get('route') or shop.route_id,
                        order_date=draft.get('order_date') or timezone.localdate().isoformat(),
                        status='CONFIRMED',
                        notes=draft.get('notes', ''),
                        client_offline_id=cid,
                        created_by=request.user,
                        updated_by=request.user,
                    )
                    for item_data in items_ser.validated_data:
                        add_item_to_order(order, item_data)
                    order.recalculate_totals()
                    shop.last_order_date = order.order_date
                    shop.save(update_fields=['last_order_date'])
                    results.append({'client_offline_id': cid, 'status': 'synced', 'order_number': order.order_number, 'order_id': order.id})
            except Exception as exc:
                results.append({'client_offline_id': cid, 'status': 'conflict', 'error': str(exc)})
        return Response({'results': results})
