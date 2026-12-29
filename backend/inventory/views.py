from datetime import timedelta
from decimal import Decimal
from django.db.models import Sum
from django.utils import timezone
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from accounts.permissions import IsAdminRole
from audit.utils import log_audit
from products.models import Product
from .models import InventoryTransaction, StockBatch
from .services import InsufficientStockError, InventoryService


class StockBatchSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_sku = serializers.CharField(source='product.sku', read_only=True)
    base_unit = serializers.CharField(source='product.base_unit', read_only=True)
    box_conversion_qty = serializers.IntegerField(source='product.box_conversion_qty', read_only=True)
    supplier_name = serializers.CharField(source='supplier.name', read_only=True, default='')
    days_to_expiry = serializers.SerializerMethodField()

    class Meta:
        model = StockBatch
        fields = [
            'id', 'product', 'product_name', 'product_sku', 'base_unit',
            'box_conversion_qty', 'batch_number', 'expiry_date', 'ownership_type',
            'supplier', 'supplier_name', 'unit_cost', 'quantity_available',
            'quantity_reserved', 'days_to_expiry', 'created_at', 'updated_at',
        ]

    def get_days_to_expiry(self, obj):
        if not obj.expiry_date:
            return None
        return (obj.expiry_date - timezone.localdate()).days


class InventoryTransactionSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_sku = serializers.CharField(source='product.sku', read_only=True)
    batch_number = serializers.CharField(source='batch.batch_number', read_only=True, default='')
    created_by_name = serializers.CharField(source='created_by.username', read_only=True, default='System')

    class Meta:
        model = InventoryTransaction
        fields = [
            'id', 'product', 'product_name', 'product_sku', 'batch', 'batch_number',
            'ownership_type', 'transaction_type', 'quantity_change', 'balance_after',
            'unit_cost', 'reference_type', 'reference_id', 'notes', 'created_by_name', 'created_at',
        ]


class StockBatchViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = StockBatch.objects.select_related('product', 'supplier').all()
    serializer_class = StockBatchSerializer
    permission_classes = [permissions.IsAuthenticated]
    search_fields = ['product__name', 'product__sku', 'batch_number', 'supplier__name']
    filterset_fields = ['product', 'ownership_type', 'supplier']

    def get_queryset(self):
        qs = super().get_queryset()
        if self.request.query_params.get('in_stock') == '1':
            qs = qs.filter(quantity_available__gt=0)
        near_expiry_days = self.request.query_params.get('near_expiry_days')
        if near_expiry_days:
            cutoff = timezone.localdate() + timedelta(days=int(near_expiry_days))
            qs = qs.filter(quantity_available__gt=0, expiry_date__isnull=False, expiry_date__lte=cutoff)
        return qs

    @action(detail=False, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def quick_add(self, request):
        """Simple Add Stock for UI (no batch/expiry/consignment fields required)."""
        product = Product.objects.filter(pk=request.data.get('product')).first()
        if not product:
            return Response({'detail': 'Product not found.'}, status=status.HTTP_404_NOT_FOUND)
        qty = int(request.data.get('quantity', 0))
        unit_type = request.data.get('unit_type', 'PIECE')
        if qty <= 0:
            return Response({'detail': 'Quantity must be greater than zero.'}, status=status.HTTP_400_BAD_REQUEST)
        conv = product.box_conversion_qty if unit_type == 'BOX' else 1
        base_qty = qty * conv
        batch = InventoryService.add_stock(
            product=product,
            batch_number='STOCK',
            expiry_date=None,
            ownership_type='OWNED',
            quantity=base_qty,
            unit_cost=product.purchase_price,
            transaction_type='ADJUSTMENT',
            notes=f'Quick add +{qty} {unit_type.lower()} ({base_qty} {product.base_unit})',
            user=request.user,
        )
        log_audit(
            user=request.user, action='CREATE', entity_type='StockBatch',
            entity_id=batch.id, summary=f'Quick add +{base_qty} {product.base_unit} for {product.name}', request=request,
        )
        return Response({'product_id': product.id, 'added_base_qty': base_qty, 'new_stock': InventoryService.get_available_qty(product)}, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['post'], permission_classes=[IsAdminRole])
    def opening_stock(self, request):
        product = Product.objects.filter(pk=request.data.get('product')).first()
        if not product:
            return Response({'detail': 'Product not found.'}, status=status.HTTP_404_NOT_FOUND)
        qty = int(request.data.get('quantity', 0))
        if qty <= 0:
            return Response({'detail': 'Quantity must be positive.'}, status=status.HTTP_400_BAD_REQUEST)
        batch = InventoryService.add_stock(
            product=product,
            batch_number=request.data.get('batch_number', 'OPENING'),
            expiry_date=request.data.get('expiry_date') or None,
            ownership_type=request.data.get('ownership_type', 'OWNED'),
            quantity=qty,
            unit_cost=Decimal(str(request.data.get('unit_cost', product.purchase_price))),
            transaction_type='OPENING',
            notes=request.data.get('notes', 'Opening stock entry'),
            user=request.user,
        )
        log_audit(
            user=request.user, action='CREATE', entity_type='StockBatch',
            entity_id=batch.id, summary=f'Opening stock +{qty} for {product.name}', request=request,
        )
        return Response(StockBatchSerializer(batch).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], permission_classes=[IsAdminRole])
    def adjust(self, request, pk=None):
        batch = self.get_object()
        try:
            qty_change = int(request.data.get('quantity_change', 0))
            txn_type = request.data.get('transaction_type', 'ADJUSTMENT')
            notes = request.data.get('notes', '')
            updated = InventoryService.adjust_batch(
                batch=batch,
                quantity_change=qty_change,
                transaction_type=txn_type,
                notes=notes,
                user=request.user,
            )
            log_audit(
                user=request.user, action='UPDATE', entity_type='StockBatch',
                entity_id=batch.id, summary=f'Stock {txn_type} ({qty_change}) on {batch.product.name} batch {batch.batch_number}',
                request=request,
            )
            return Response(StockBatchSerializer(updated).data)
        except (InsufficientStockError, ValueError) as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=['get'])
    def fefo_preview(self, request):
        product_id = request.query_params.get('product_id')
        qty = int(request.query_params.get('qty', 0))
        product = Product.objects.filter(pk=product_id).first()
        if not product:
            return Response({'detail': 'Product not found.'}, status=status.HTTP_404_NOT_FOUND)
        return Response(InventoryService.preview_fefo_allocation(product, qty))

    @action(detail=False, methods=['get'])
    def summary(self, request):
        from sales.models import OrderItem

        today = timezone.localdate()
        cutoff = today + timedelta(days=60)
        products = Product.objects.filter(is_active=True).only(
            'id', 'name', 'sku', 'base_unit', 'box_conversion_qty',
            'purchase_price', 'default_selling_price', 'min_stock_level',
        )

        # Single SQL aggregate for owned & consignment stock per product
        stock_map = {}
        for sr in (
            StockBatch.objects.filter(quantity_available__gt=0)
            .values('product_id', 'ownership_type')
            .annotate(t=Sum('quantity_available'))
        ):
            pid = sr['product_id']
            if pid not in stock_map:
                stock_map[pid] = {'OWNED': 0, 'CONSIGNMENT': 0}
            stock_map[pid][sr['ownership_type']] = int(sr['t'] or 0)

        # Pending (ordered but undelivered) quantities per product across open orders
        pending_map = {}
        open_items = OrderItem.objects.filter(
            order__status__in=['CONFIRMED', 'PENDING_DELIVERY', 'PARTIALLY_DELIVERED']
        ).values('product_id', 'base_quantity_ordered', 'base_quantity_delivered')
        for oi in open_items:
            pend = max(0, (oi['base_quantity_ordered'] or 0) - (oi['base_quantity_delivered'] or 0))
            if pend > 0:
                pid = oi['product_id']
                pending_map[pid] = pending_map.get(pid, 0) + pend

        low_stock = []
        product_rows = []
        near_expiry_qs = StockBatch.objects.filter(
            quantity_available__gt=0, expiry_date__isnull=False, expiry_date__lte=cutoff
        ).select_related('product', 'supplier').order_by('expiry_date')
        near_expiry_count = near_expiry_qs.count()
        near_expiry = list(near_expiry_qs[:30])
        total_owned_units = 0
        total_consignment_units = 0
        total_pending_units = 0
        for p in products:
            counts = stock_map.get(p.id, {})
            owned = counts.get('OWNED', 0)
            cons = counts.get('CONSIGNMENT', 0)
            pend = pending_map.get(p.id, 0)
            total_owned_units += owned
            total_consignment_units += cons
            total_pending_units += pend
            avail = owned + cons
            is_low = avail <= p.min_stock_level
            product_rows.append(
                {
                    'id': p.id,
                    'name': p.name,
                    'sku': p.sku,
                    'base_unit': p.base_unit,
                    'box_conversion_qty': p.box_conversion_qty,
                    'purchase_price': float(p.purchase_price),
                    'default_selling_price': float(p.default_selling_price),
                    'min_stock_level': p.min_stock_level,
                    'owned_stock': owned,
                    'consignment_stock': cons,
                    'available_stock': avail,
                    'pending_qty': pend,
                    'is_low_stock': is_low,
                }
            )
            if is_low:
                low_stock.append(
                    {
                        'product_id': p.id,
                        'name': p.name,
                        'sku': p.sku,
                        'available': avail,
                        'min_stock_level': p.min_stock_level,
                        'base_unit': p.base_unit,
                    }
                )
        return Response(
            {
                'total_owned_units': total_owned_units,
                'total_consignment_units': total_consignment_units,
                'total_pending_units': total_pending_units,
                'low_stock_count': len(low_stock),
                'low_stock_products': low_stock[:20],
                'near_expiry_count': near_expiry_count,
                'near_expiry_batches': StockBatchSerializer(near_expiry, many=True).data,
                'products': product_rows,
            }
        )

    @action(detail=False, methods=['get'])
    def date_summary(self, request):
        """Stock summary by date range: in-hand (cost & selling, owned/consignment separate), sold, returned, damaged, expired."""
        from datetime import date
        from deliveries.models import DeliveryItem
        from finance.models import SalesReturnItem

        today = timezone.localdate()
        start_str = request.query_params.get('start_date')
        end_str = request.query_params.get('end_date')
        start_d = date.fromisoformat(start_str) if start_str else today.replace(day=1)
        end_d = date.fromisoformat(end_str) if end_str else today

        owned_qty = 0
        owned_cost = Decimal('0.00')
        owned_sell = Decimal('0.00')
        cons_qty = 0
        cons_cost = Decimal('0.00')
        cons_sell = Decimal('0.00')

        for b in StockBatch.objects.filter(quantity_available__gt=0).select_related('product'):
            cost_val = b.quantity_available * b.unit_cost
            sell_val = b.quantity_available * b.product.default_selling_price
            if b.ownership_type == 'OWNED':
                owned_qty += b.quantity_available
                owned_cost += cost_val
                owned_sell += sell_val
            else:
                cons_qty += b.quantity_available
                cons_cost += cost_val
                cons_sell += sell_val

        # Sold in date range (completed deliveries only)
        sold_items = DeliveryItem.objects.filter(
            delivery__delivery_date__range=[start_d, end_d], delivery__status='COMPLETED'
        )
        sold_qty = sum((i.delivered_base_qty for i in sold_items), 0)
        sold_amt = sum((i.line_total for i in sold_items), Decimal('0.00'))

        # Returned in date range
        ret_items = SalesReturnItem.objects.filter(sales_return__return_date__range=[start_d, end_d]).select_related('product')
        returned_qty = sum((r.base_quantity for r in ret_items if r.restock), 0)
        returned_val = sum((r.line_total for r in ret_items if r.restock), Decimal('0.00'))

        # Damaged (non-restocked returns + DAMAGED inventory transactions)
        dmg_returns = [r for r in ret_items if not r.restock]
        damaged_qty = sum((r.base_quantity for r in dmg_returns), 0)
        damaged_val = sum((r.base_quantity * r.product.purchase_price for r in dmg_returns), Decimal('0.00'))
        for t in InventoryTransaction.objects.filter(transaction_type='DAMAGED', created_at__date__range=[start_d, end_d]):
            damaged_qty += abs(t.quantity_change)
            damaged_val += abs(t.quantity_change) * t.unit_cost

        # Expired batches currently on hand
        exp_batches = StockBatch.objects.filter(
            quantity_available__gt=0, expiry_date__isnull=False, expiry_date__lt=today
        )
        expired_qty = sum((b.quantity_available for b in exp_batches), 0)
        expired_val = sum((b.quantity_available * b.unit_cost for b in exp_batches), Decimal('0.00'))

        return Response(
            {
                'start_date': start_d.isoformat(),
                'end_date': end_d.isoformat(),
                'owned': {'qty': owned_qty, 'cost_value': float(owned_cost), 'selling_value': float(owned_sell)},
                'consignment': {'qty': cons_qty, 'cost_value': float(cons_cost), 'selling_value': float(cons_sell)},
                'sold': {'qty': sold_qty, 'amount': float(sold_amt)},
                'returned': {'qty': returned_qty, 'value': float(returned_val)},
                'damaged': {'qty': damaged_qty, 'value': float(damaged_val)},
                'expired': {'qty': expired_qty, 'value': float(expired_val)},
            }
        )


class InventoryTransactionViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = InventoryTransaction.objects.select_related('product', 'batch', 'created_by').all()
    serializer_class = InventoryTransactionSerializer
    permission_classes = [permissions.IsAuthenticated]
    search_fields = ['product__name', 'product__sku', 'batch__batch_number', 'reference_id', 'notes']
    filterset_fields = ['product', 'transaction_type', 'ownership_type']
