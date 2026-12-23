from decimal import Decimal
from django.db import transaction
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from accounts.permissions import IsAdminOrReadOnly, IsAdminRole
from audit.utils import log_audit
from inventory.services import InventoryService
from products.models import Product
from .models import (
    ConsignmentReceipt,
    ConsignmentReceiptItem,
    ConsignmentSettlement,
    Supplier,
    WholesalePurchase,
    WholesalePurchaseItem,
)


class SupplierSerializer(serializers.ModelSerializer):
    class Meta:
        model = Supplier
        fields = '__all__'


class WholesalePurchaseItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_sku = serializers.CharField(source='product.sku', read_only=True)

    class Meta:
        model = WholesalePurchaseItem
        fields = [
            'id', 'product', 'product_name', 'product_sku', 'batch_number',
            'expiry_date', 'unit_type', 'quantity', 'conversion_qty_snapshot',
            'base_quantity', 'purchase_price', 'line_total',
        ]
        read_only_fields = ['conversion_qty_snapshot', 'base_quantity', 'line_total']


class WholesalePurchaseSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source='supplier.name', read_only=True)
    created_by_name = serializers.CharField(source='created_by.username', read_only=True, default='')
    items = WholesalePurchaseItemSerializer(many=True)

    class Meta:
        model = WholesalePurchase
        fields = [
            'id', 'supplier', 'supplier_name', 'invoice_number', 'purchase_date',
            'total_amount', 'paid_amount', 'payment_status', 'notes',
            'items', 'created_by_name', 'created_at',
        ]
        read_only_fields = ['total_amount', 'created_at']

    @transaction.atomic
    def create(self, validated_data):
        items_data = validated_data.pop('items', [])
        if not items_data:
            raise serializers.ValidationError({'items': 'At least one item is required.'})
        request = self.context.get('request')
        user = request.user if request else None

        purchase = WholesalePurchase.objects.create(**validated_data, created_by=user)
        total = Decimal('0.00')

        for item in items_data:
            product = item['product']
            unit_type = item.get('unit_type', 'PIECE')
            qty = item['quantity']
            conv = product.box_conversion_qty if unit_type == 'BOX' else 1
            base_qty = qty * conv
            unit_price = Decimal(str(item['purchase_price']))
            line_total = unit_price * base_qty

            pi = WholesalePurchaseItem.objects.create(
                purchase=purchase,
                product=product,
                batch_number=item['batch_number'],
                expiry_date=item.get('expiry_date'),
                unit_type=unit_type,
                quantity=qty,
                conversion_qty_snapshot=conv,
                base_quantity=base_qty,
                purchase_price=unit_price,
                line_total=line_total,
            )
            # Increase OWNED inventory atomically
            InventoryService.add_stock(
                product=product,
                batch_number=pi.batch_number,
                expiry_date=pi.expiry_date,
                ownership_type='OWNED',
                quantity=base_qty,
                unit_cost=unit_price,
                transaction_type='WHOLESALE_IN',
                supplier=purchase.supplier,
                reference_type='WholesalePurchase',
                reference_id=str(purchase.id),
                notes=f'Invoice {purchase.invoice_number}',
                user=user,
            )
            total += line_total

        purchase.total_amount = total
        if purchase.paid_amount >= total and total > 0:
            purchase.payment_status = 'PAID'
        elif purchase.paid_amount > 0:
            purchase.payment_status = 'PARTIAL'
        else:
            purchase.payment_status = 'UNPAID'
        purchase.save(update_fields=['total_amount', 'payment_status'])

        log_audit(
            user=user, action='CREATE', entity_type='WholesalePurchase',
            entity_id=purchase.id, summary=f'Wholesale purchase {purchase.invoice_number} (₹{total})',
            new_data={'supplier': purchase.supplier.name, 'total': str(total)},
            request=request,
        )
        return purchase


class ConsignmentReceiptItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_sku = serializers.CharField(source='product.sku', read_only=True)
    unsold_qty = serializers.IntegerField(read_only=True)
    unsettled_sold_qty = serializers.IntegerField(read_only=True)

    class Meta:
        model = ConsignmentReceiptItem
        fields = [
            'id', 'product', 'product_name', 'product_sku', 'batch_number',
            'expiry_date', 'received_qty', 'sold_qty', 'returned_qty',
            'settled_qty', 'unsold_qty', 'unsettled_sold_qty', 'unit_cost',
        ]
        read_only_fields = ['sold_qty', 'returned_qty', 'settled_qty']


class ConsignmentReceiptSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source='supplier.name', read_only=True)
    items = ConsignmentReceiptItemSerializer(many=True)

    class Meta:
        model = ConsignmentReceipt
        fields = [
            'id', 'supplier', 'supplier_name', 'receipt_number', 'received_date',
            'status', 'notes', 'items', 'created_at',
        ]
        read_only_fields = ['status', 'created_at']

    @transaction.atomic
    def create(self, validated_data):
        items_data = validated_data.pop('items', [])
        if not items_data:
            raise serializers.ValidationError({'items': 'At least one consignment item is required.'})
        request = self.context.get('request')
        user = request.user if request else None

        receipt = ConsignmentReceipt.objects.create(**validated_data, created_by=user)
        for item in items_data:
            ci = ConsignmentReceiptItem.objects.create(consignment=receipt, **item)
            InventoryService.add_stock(
                product=ci.product,
                batch_number=ci.batch_number,
                expiry_date=ci.expiry_date,
                ownership_type='CONSIGNMENT',
                quantity=ci.received_qty,
                unit_cost=ci.unit_cost,
                transaction_type='CONSIGNMENT_IN',
                supplier=receipt.supplier,
                consignment_item=ci,
                reference_type='ConsignmentReceipt',
                reference_id=str(receipt.id),
                notes=f'Consignment {receipt.receipt_number}',
                user=user,
            )

        log_audit(
            user=user, action='CREATE', entity_type='ConsignmentReceipt',
            entity_id=receipt.id, summary=f'Consignment receipt {receipt.receipt_number} from {receipt.supplier.name}',
            request=request,
        )
        return receipt


class ConsignmentSettlementSerializer(serializers.ModelSerializer):
    supplier_name = serializers.CharField(source='supplier.name', read_only=True)
    consignment_number = serializers.CharField(source='consignment.receipt_number', read_only=True, default='')

    class Meta:
        model = ConsignmentSettlement
        fields = [
            'id', 'supplier', 'supplier_name', 'consignment', 'consignment_number',
            'settlement_date', 'settled_amount', 'payment_method', 'reference_no',
            'notes', 'created_at',
        ]


class SupplierViewSet(viewsets.ModelViewSet):
    queryset = Supplier.objects.all()
    serializer_class = SupplierSerializer
    permission_classes = [IsAdminOrReadOnly]
    search_fields = ['name', 'contact_person', 'phone']
    filterset_fields = ['is_active']


class WholesalePurchaseViewSet(viewsets.ModelViewSet):
    queryset = WholesalePurchase.objects.select_related('supplier', 'created_by').prefetch_related('items__product').all()
    serializer_class = WholesalePurchaseSerializer
    permission_classes = [IsAdminRole]
    search_fields = ['invoice_number', 'supplier__name']
    filterset_fields = ['supplier', 'payment_status', 'purchase_date']

    def get_permissions(self):
        if self.action in ('list', 'retrieve'):
            return [permissions.IsAuthenticated()]
        return [IsAdminRole()]

    @action(detail=True, methods=['post'])
    def record_payment(self, request, pk=None):
        purchase = self.get_object()
        amount = Decimal(str(request.data.get('amount', '0')))
        if amount <= 0:
            return Response({'detail': 'Amount must be positive.'}, status=status.HTTP_400_BAD_REQUEST)
        purchase.paid_amount = purchase.paid_amount + amount
        if purchase.paid_amount >= purchase.total_amount:
            purchase.payment_status = 'PAID'
        else:
            purchase.payment_status = 'PARTIAL'
        purchase.save(update_fields=['paid_amount', 'payment_status'])
        log_audit(
            user=request.user, action='UPDATE', entity_type='WholesalePurchase',
            entity_id=purchase.id, summary=f'Recorded supplier payment ₹{amount} on {purchase.invoice_number}',
            request=request,
        )
        return Response(WholesalePurchaseSerializer(purchase).data)


class ConsignmentReceiptViewSet(viewsets.ModelViewSet):
    queryset = ConsignmentReceipt.objects.select_related('supplier').prefetch_related('items__product').all()
    serializer_class = ConsignmentReceiptSerializer
    permission_classes = [IsAdminRole]
    search_fields = ['receipt_number', 'supplier__name']
    filterset_fields = ['supplier', 'status']

    def get_permissions(self):
        if self.action in ('list', 'retrieve'):
            return [permissions.IsAuthenticated()]
        return [IsAdminRole()]


class ConsignmentSettlementViewSet(viewsets.ModelViewSet):
    queryset = ConsignmentSettlement.objects.select_related('supplier', 'consignment').all()
    serializer_class = ConsignmentSettlementSerializer
    permission_classes = [IsAdminRole]
    filterset_fields = ['supplier', 'consignment']

    def perform_create(self, serializer):
        s = serializer.save(created_by=self.request.user)
        if s.consignment:
            c = s.consignment
            c.status = 'PARTIALLY_SETTLED'
            c.save(update_fields=['status'])
        log_audit(
            user=self.request.user, action='CREATE', entity_type='ConsignmentSettlement',
            entity_id=s.id, summary=f'Consignment settlement ₹{s.settled_amount} to {s.supplier.name}',
            request=self.request,
        )
