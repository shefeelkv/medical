from decimal import Decimal
from django.db import transaction
from django.db.models import Max, Sum
from django.utils import timezone
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from accounts.permissions import IsAdminOrSales, IsAdminRole
from audit.utils import log_audit
from deliveries.models import DeliveryItem
from inventory.services import InventoryService
from shops.models import Shop
from .models import Expense, LedgerEntry, Payment, SalesReturn, SalesReturnItem


def generate_number(prefix: str, model, field: str):
    today = timezone.localdate().strftime('%Y%m%d')
    last = model.objects.filter(**{f'{field}__startswith': f'{prefix}-{today}-'}).order_by('-id').first()
    seq = 1
    if last:
        try:
            seq = int(getattr(last, field).split('-')[-1]) + 1
        except (ValueError, IndexError):
            seq = model.objects.count() + 1
    return f'{prefix}-{today}-{seq:04d}'


class PaymentSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source='shop.name', read_only=True)
    shop_place = serializers.CharField(source='shop.place', read_only=True)
    created_by_name = serializers.CharField(source='created_by.username', read_only=True, default='System')
    has_been_reversed = serializers.SerializerMethodField()

    class Meta:
        model = Payment
        fields = [
            'id', 'payment_number', 'shop', 'shop_name', 'shop_place',
            'amount', 'payment_method', 'payment_date', 'reference_no',
            'notes', 'is_advance', 'is_reversal', 'reverses_payment',
            'has_been_reversed', 'created_by_name', 'created_at',
        ]
        read_only_fields = ['payment_number', 'is_reversal', 'reverses_payment', 'created_at']

    def get_has_been_reversed(self, obj):
        return obj.reversals.exists()


class LedgerEntrySerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source='shop.name', read_only=True)
    created_by_name = serializers.CharField(source='created_by.username', read_only=True, default='System')

    class Meta:
        model = LedgerEntry
        fields = [
            'id', 'shop', 'shop_name', 'entry_type', 'entry_date',
            'debit', 'credit', 'description', 'reference_type',
            'reference_id', 'created_by_name', 'created_at',
        ]


class SalesReturnItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)

    class Meta:
        model = SalesReturnItem
        fields = ['id', 'product', 'product_name', 'batch', 'base_quantity', 'unit_price', 'line_total', 'restock']
        read_only_fields = ['line_total']


class SalesReturnSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source='shop.name', read_only=True)
    items = SalesReturnItemSerializer(many=True)

    class Meta:
        model = SalesReturn
        fields = ['id', 'return_number', 'shop', 'shop_name', 'order', 'return_date', 'total_amount', 'reason', 'items', 'created_at']
        read_only_fields = ['return_number', 'total_amount', 'created_at']


class PaymentViewSet(viewsets.ModelViewSet):
    queryset = Payment.objects.select_related('shop', 'created_by').all()
    serializer_class = PaymentSerializer
    permission_classes = [permissions.IsAuthenticated]
    search_fields = ['payment_number', 'shop__name', 'reference_no', 'notes']
    filterset_fields = ['shop', 'payment_method', 'payment_date', 'is_reversal']

    def get_permissions(self):
        if self.action in ('destroy',):
            # Never delete historical payments; use reversals.
            return [IsAdminRole()]
        if self.action in ('create', 'reverse'):
            return [IsAdminOrSales()]
        return [permissions.IsAuthenticated()]

    def destroy(self, request, *args, **kwargs):
        return Response(
            {'detail': 'Historical payments cannot be deleted. Use the Reverse action instead.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        payment = serializer.save(
            payment_number=generate_number('PAY', Payment, 'payment_number'),
            created_by=request.user,
        )
        LedgerEntry.objects.create(
            shop=payment.shop,
            entry_type='PAYMENT',
            entry_date=payment.payment_date,
            debit=Decimal('0.00'),
            credit=payment.amount,
            description=f'Payment {payment.payment_number} ({payment.payment_method})' + (' [Advance]' if payment.is_advance else ''),
            reference_type='Payment',
            reference_id=str(payment.id),
            created_by=request.user,
        )
        shop_obj = payment.shop
        if not shop_obj.last_visit_date or payment.payment_date >= shop_obj.last_visit_date:
            shop_obj.last_visit_date = payment.payment_date
            update_fields = ['last_visit_date', 'updated_at']
            if shop_obj.next_visit_date and shop_obj.next_visit_date <= payment.payment_date:
                shop_obj.next_visit_date = None
                update_fields.append('next_visit_date')
            shop_obj.save(update_fields=update_fields)

        log_audit(
            user=request.user, action='CREATE', entity_type='Payment',
            entity_id=payment.id, summary=f'Payment {payment.payment_number} ₹{payment.amount} from {payment.shop.name}',
            new_data={'amount': str(payment.amount), 'method': payment.payment_method},
            request=request,
        )
        shop_name_val = payment.shop.name
        shop_id_val = payment.shop_id
        pay_amt = payment.amount
        pay_method = payment.payment_method
        pay_no = payment.payment_number
        transaction.on_commit(
            lambda: __import__('accounts.push', fromlist=['send_push_to_roles']).send_push_to_roles(
                ['ADMIN'],
                title=f'Payment Received: {shop_name_val}',
                body=f'₹{pay_amt} ({pay_method}) · {pay_no}',
                url=f'/shops/{shop_id_val}',
                tag=f'payment-{pay_no}',
            )
        )
        return Response(PaymentSerializer(payment).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    @transaction.atomic
    def reverse(self, request, pk=None):
        """Reverse a historical payment without deleting it."""
        original = self.get_object()
        if original.is_reversal:
            return Response({'detail': 'Cannot reverse a reversal entry.'}, status=status.HTTP_400_BAD_REQUEST)
        if original.reversals.exists():
            return Response({'detail': 'Payment has already been reversed.'}, status=status.HTTP_400_BAD_REQUEST)
        reason = request.data.get('reason', 'Payment correction / reversal')
        rev = Payment.objects.create(
            payment_number=generate_number('REV', Payment, 'payment_number'),
            shop=original.shop,
            amount=original.amount,
            payment_method=original.payment_method,
            payment_date=timezone.localdate(),
            reference_no=f'REV-{original.payment_number}',
            notes=reason,
            is_reversal=True,
            reverses_payment=original,
            created_by=request.user,
        )
        LedgerEntry.objects.create(
            shop=original.shop,
            entry_type='PAYMENT_REVERSAL',
            entry_date=rev.payment_date,
            debit=original.amount,
            credit=Decimal('0.00'),
            description=f'Reversal of {original.payment_number}: {reason}',
            reference_type='Payment',
            reference_id=str(rev.id),
            created_by=request.user,
        )
        log_audit(
            user=request.user, action='REVERSE', entity_type='Payment',
            entity_id=original.id, summary=f'Reversed payment {original.payment_number} (₹{original.amount})',
            request=request,
        )
        return Response(PaymentSerializer(rev).data, status=status.HTTP_201_CREATED)


class LedgerEntryViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = LedgerEntry.objects.select_related('shop', 'created_by').all()
    serializer_class = LedgerEntrySerializer
    permission_classes = [permissions.IsAuthenticated]
    filterset_fields = ['shop', 'entry_type', 'entry_date']
    search_fields = ['shop__name', 'description', 'reference_id']

    @action(detail=False, methods=['post'], permission_classes=[IsAdminRole])
    def adjustment(self, request):
        shop = Shop.objects.filter(pk=request.data.get('shop')).first()
        if not shop:
            return Response({'detail': 'Shop not found.'}, status=status.HTTP_404_NOT_FOUND)
        debit = Decimal(str(request.data.get('debit', '0')))
        credit = Decimal(str(request.data.get('credit', '0')))
        description = request.data.get('description', '').strip()
        if (debit <= 0 and credit <= 0) or not description:
            return Response({'detail': 'Provide debit or credit amount and a reason description.'}, status=status.HTTP_400_BAD_REQUEST)
        entry = LedgerEntry.objects.create(
            shop=shop,
            entry_type='ADJUSTMENT',
            entry_date=request.data.get('entry_date') or timezone.localdate(),
            debit=debit,
            credit=credit,
            description=description,
            reference_type='Adjustment',
            reference_id='MANUAL',
            created_by=request.user,
        )
        log_audit(
            user=request.user, action='CREATE', entity_type='LedgerEntry',
            entity_id=entry.id, summary=f'Ledger adjustment for {shop.name} (D:{debit} C:{credit})',
            request=request,
        )
        return Response(LedgerEntrySerializer(entry).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['get'])
    def credit_summary(self, request):
        shops = Shop.objects.filter(is_active=True).select_related('route')
        rows = []
        total_outstanding = Decimal('0.00')
        for s in shops:
            bal = s.get_outstanding_balance()
            if bal != Decimal('0.00'):
                total_outstanding += bal
                rows.append(
                    {
                        'shop_id': s.id,
                        'shop_name': s.name,
                        'place': s.place,
                        'phone': s.phone,
                        'route_name': s.route.name if s.route else '',
                        'balance': float(bal),
                        'last_order_date': s.last_order_date.isoformat() if s.last_order_date else None,
                    }
                )
        rows.sort(key=lambda r: r['balance'], reverse=True)
        return Response({'total_outstanding': float(total_outstanding), 'shops': rows})


class SalesReturnViewSet(viewsets.ModelViewSet):
    queryset = SalesReturn.objects.select_related('shop', 'order').prefetch_related('items__product').all()
    serializer_class = SalesReturnSerializer
    permission_classes = [IsAdminOrSales]

    @action(detail=False, methods=['get'])
    def eligible(self, request):
        """Return only shops where sales/deliveries happened and items sold to each shop."""
        qs = DeliveryItem.objects.filter(
            delivery__order__shop__is_active=True,
            delivered_base_qty__gt=0,
        )
        shop_id = request.query_params.get('shop')
        if shop_id:
            qs = qs.filter(delivery__order__shop_id=shop_id)

        rows = (
            qs.values(
                'delivery__order__shop_id',
                'delivery__order__shop__name',
                'order_item__product_id',
                'order_item__product__name',
            )
            .annotate(
                sold_qty=Sum('delivered_base_qty'),
                last_price=Max('unit_price_snapshot'),
            )
            .order_by('delivery__order__shop__name', 'order_item__product__name')
        )

        shops_map = {}
        items_by_shop = {}
        for r in rows:
            sid = r['delivery__order__shop_id']
            sname = r['delivery__order__shop__name']
            pid = r['order_item__product_id']
            pname = r['order_item__product__name']
            if sid not in shops_map:
                shops_map[sid] = {'id': sid, 'name': sname}
                items_by_shop[str(sid)] = []
            items_by_shop[str(sid)].append({
                'id': pid,
                'name': pname,
                'sold_qty': int(r['sold_qty'] or 0),
                'last_price': float(r['last_price'] or 0),
            })

        return Response({
            'shops': list(shops_map.values()),
            'items_by_shop': items_by_shop,
        })

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        items_data = serializer.validated_data.pop('items', [])
        if not items_data:
            return Response({'detail': 'Provide at least one item.'}, status=status.HTTP_400_BAD_REQUEST)
        sr = SalesReturn.objects.create(
            return_number=generate_number('SRN', SalesReturn, 'return_number'),
            created_by=request.user,
            **serializer.validated_data,
        )
        total = Decimal('0.00')
        for item in items_data:
            qty = item['base_quantity']
            price = item['unit_price']
            line_total = price * qty
            SalesReturnItem.objects.create(
                sales_return=sr,
                product=item['product'],
                batch=item.get('batch'),
                base_quantity=qty,
                unit_price=price,
                line_total=line_total,
                restock=item.get('restock', True),
            )
            if item.get('restock', True):
                InventoryService.add_stock(
                    product=item['product'],
                    batch_number=item['batch'].batch_number if item.get('batch') else 'RETURN',
                    expiry_date=item['batch'].expiry_date if item.get('batch') else None,
                    ownership_type=item['batch'].ownership_type if item.get('batch') else 'OWNED',
                    quantity=qty,
                    unit_cost=item['product'].purchase_price,
                    transaction_type='CUSTOMER_RETURN',
                    reference_type='SalesReturn',
                    reference_id=str(sr.id),
                    notes=f'Return {sr.return_number}',
                    user=request.user,
                )
            total += line_total

        sr.total_amount = total
        sr.save(update_fields=['total_amount'])

        LedgerEntry.objects.create(
            shop=sr.shop,
            entry_type='SALES_RETURN',
            entry_date=sr.return_date,
            debit=Decimal('0.00'),
            credit=total,
            description=f'Sales return {sr.return_number}: {sr.reason}'[:255],
            reference_type='SalesReturn',
            reference_id=str(sr.id),
            created_by=request.user,
        )
        log_audit(
            user=request.user, action='CREATE', entity_type='SalesReturn',
            entity_id=sr.id, summary=f'Sales return {sr.return_number} ₹{total} for {sr.shop.name}',
            request=request,
        )
        return Response(SalesReturnSerializer(sr).data, status=status.HTTP_201_CREATED)


class ExpenseSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source='created_by.username', read_only=True, default='System')

    class Meta:
        model = Expense
        fields = ['id', 'category', 'amount', 'expense_date', 'notes', 'created_by_name', 'created_at']
        read_only_fields = ['created_at']


class ExpenseViewSet(viewsets.ModelViewSet):
    queryset = Expense.objects.select_related('created_by').all()
    serializer_class = ExpenseSerializer
    permission_classes = [permissions.IsAuthenticated]
    filterset_fields = ['category', 'expense_date']
    search_fields = ['notes', 'category']

    def perform_create(self, serializer):
        exp = serializer.save(created_by=self.request.user)
        log_audit(
            user=self.request.user, action='CREATE', entity_type='Expense',
            entity_id=exp.id, summary=f'Expense {exp.category} ₹{exp.amount}',
            request=self.request,
        )

    def perform_update(self, serializer):
        exp = serializer.save()
        log_audit(
            user=self.request.user, action='UPDATE', entity_type='Expense',
            entity_id=exp.id, summary=f'Updated expense {exp.category} ₹{exp.amount}',
            request=self.request,
        )

    def destroy(self, request, *args, **kwargs):
        if not (request.user.is_superuser or request.user.has_any_role('ADMIN')):
            return Response(
                {'detail': 'Only Admin can delete expense records.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        exp = self.get_object()
        summary = f'Deleted expense {exp.category} ₹{exp.amount} ({exp.expense_date})'
        exp_id = exp.id
        exp.delete()
        log_audit(
            user=request.user, action='DELETE', entity_type='Expense',
            entity_id=exp_id, summary=summary,
            request=request,
        )
        return Response(status=status.HTTP_204_NO_CONTENT)
