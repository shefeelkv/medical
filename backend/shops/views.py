from datetime import timedelta
from decimal import Decimal
from django.db import transaction
from django.db.models import DecimalField, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from accounts.permissions import IsSalesWriteOrReadOnly
from audit.utils import log_audit
from deliveries.models import Delivery, DeliveryItem
from deliveries.views import generate_delivery_number
from finance.models import LedgerEntry, Payment
from finance.views import generate_number
from inventory.services import InsufficientStockError, InventoryService
from products.models import Product, ShopProductPrice
from routes.models import RouteShop
from sales.models import Order, OrderItem
from sales.serializers import generate_order_number
from .models import Shop


def _compute_due_info(shop: Shop):
    today = timezone.localdate()
    if shop.next_visit_date:
        next_due = shop.next_visit_date
        days_overdue = (today - next_due).days
        return next_due, max(0, days_overdue), today >= next_due
    days = shop.reminder_days or 26
    ref_date = max(
        [d for d in [shop.last_visit_date, shop.last_order_date] if d is not None],
        default=None,
    )
    if ref_date is None:
        return today, 0, True
    next_due = ref_date + timedelta(days=days)
    days_overdue = (today - next_due).days
    return next_due, max(0, days_overdue), today >= next_due


def _annotate_balances(qs):
    zero = Value(Decimal('0.00'), output_field=DecimalField(max_digits=14, decimal_places=2))
    return qs.annotate(
        _total_debit=Coalesce(Sum('ledger_entries__debit'), zero),
        _total_credit=Coalesce(Sum('ledger_entries__credit'), zero),
    )


def _balance_of(shop: Shop) -> Decimal:
    if hasattr(shop, '_total_debit') and hasattr(shop, '_total_credit'):
        return (shop._total_debit or Decimal('0.00')) - (shop._total_credit or Decimal('0.00'))
    return shop.get_outstanding_balance()


class ShopSerializer(serializers.ModelSerializer):
    route_name = serializers.CharField(source='route.name', read_only=True, default='')
    outstanding_balance = serializers.SerializerMethodField()
    next_due_date = serializers.SerializerMethodField()
    days_overdue = serializers.SerializerMethodField()
    is_due = serializers.SerializerMethodField()

    class Meta:
        model = Shop
        fields = [
            'id', 'name', 'place', 'owner_name', 'phone', 'alt_phone',
            'address', 'route', 'route_name', 'notes', 'opening_balance',
            'outstanding_balance', 'gstin', 'last_visit_date', 'last_order_date',
            'reminder_days', 'next_visit_date', 'next_due_date', 'days_overdue', 'is_due',
            'is_active', 'created_at', 'updated_at',
        ]
        read_only_fields = ['last_visit_date', 'last_order_date', 'created_at', 'updated_at']

    def get_outstanding_balance(self, obj):
        return float(_balance_of(obj))

    def get_next_due_date(self, obj):
        next_due, _, _ = _compute_due_info(obj)
        return next_due.isoformat()

    def get_days_overdue(self, obj):
        _, days_overdue, _ = _compute_due_info(obj)
        return days_overdue

    def get_is_due(self, obj):
        _, _, is_due = _compute_due_info(obj)
        return is_due

    def validate_opening_balance(self, value):
        if self.instance is not None and value != self.instance.opening_balance:
            raise serializers.ValidationError(
                'Opening balance can only be set during shop creation / initial migration. Use ledger adjustments instead.'
            )
        return value


class ShopViewSet(viewsets.ModelViewSet):
    queryset = _annotate_balances(Shop.objects.select_related('route').all())
    serializer_class = ShopSerializer
    permission_classes = [IsSalesWriteOrReadOnly]
    search_fields = ['name', 'place', 'phone', 'alt_phone', 'owner_name']
    filterset_fields = ['route', 'is_active']
    ordering_fields = ['name', 'place', 'last_order_date', 'created_at']

    @transaction.atomic
    def perform_create(self, serializer):
        shop = serializer.save(created_by=self.request.user, updated_by=self.request.user)
        # Create immutable opening balance ledger entry if non-zero
        if shop.opening_balance and shop.opening_balance != Decimal('0.00'):
            debit = shop.opening_balance if shop.opening_balance > 0 else Decimal('0.00')
            credit = abs(shop.opening_balance) if shop.opening_balance < 0 else Decimal('0.00')
            LedgerEntry.objects.create(
                shop=shop,
                entry_type='OPENING_BALANCE',
                entry_date=timezone.localdate(),
                debit=debit,
                credit=credit,
                description=f'Opening balance on shop creation ({shop.name})',
                reference_type='Shop',
                reference_id=str(shop.id),
                created_by=self.request.user,
            )
        # Auto-assign to route sequence if route selected
        if shop.route_id:
            seq = RouteShop.objects.filter(route=shop.route).count() + 1
            RouteShop.objects.get_or_create(route=shop.route, shop=shop, defaults={'visit_sequence': seq})
        log_audit(
            user=self.request.user, action='CREATE', entity_type='Shop',
            entity_id=shop.id, summary=f'Created shop {shop.name} ({shop.place})',
            new_data={'name': shop.name, 'opening_balance': str(shop.opening_balance)},
            request=self.request,
        )

    def perform_update(self, serializer):
        old_route_id = serializer.instance.route_id
        shop = serializer.save(updated_by=self.request.user)
        if shop.route_id and shop.route_id != old_route_id:
            seq = RouteShop.objects.filter(route=shop.route).count() + 1
            RouteShop.objects.get_or_create(route=shop.route, shop=shop, defaults={'visit_sequence': seq})
        log_audit(
            user=self.request.user, action='UPDATE', entity_type='Shop',
            entity_id=shop.id, summary=f'Updated shop {shop.name}', request=self.request,
        )

    def destroy(self, request, *args, **kwargs):
        """Delete fully if never used; otherwise deactivate to keep history."""
        if not request.user.has_role('ADMIN'):
            return Response({'detail': 'Only Admin can delete shops.'}, status=status.HTTP_403_FORBIDDEN)
        shop = self.get_object()
        is_used = (
            shop.orders.exists()
            or shop.payments.exists()
            or shop.ledger_entries.exists()
            or shop.sales_returns.exists()
        )
        if is_used:
            shop.is_active = False
            shop.updated_by = request.user
            shop.save(update_fields=['is_active', 'updated_by', 'updated_at'])
            log_audit(
                user=request.user, action='UPDATE', entity_type='Shop',
                entity_id=shop.id, summary=f'Deactivated used shop {shop.name} (history kept)',
                request=request,
            )
            return Response({'action': 'deactivated', 'detail': f'{shop.name} deactivated (history kept).'})
        name = shop.name
        sid = shop.id
        shop.delete()
        log_audit(
            user=request.user, action='DELETE', entity_type='Shop',
            entity_id=sid, summary=f'Deleted unused shop {name}',
            request=request,
        )
        return Response({'action': 'deleted', 'detail': f'{name} deleted.'})

    @action(detail=True, methods=['get'])
    def ledger(self, request, pk=None):
        shop = self.get_object()
        entries = shop.ledger_entries.order_by('entry_date', 'id')
        running = Decimal('0.00')
        rows = []
        for e in entries:
            running += (e.debit - e.credit)
            rows.append(
                {
                    'id': e.id,
                    'entry_date': e.entry_date.isoformat(),
                    'entry_type': e.entry_type,
                    'description': e.description,
                    'reference_type': e.reference_type,
                    'reference_id': e.reference_id,
                    'debit': float(e.debit),
                    'credit': float(e.credit),
                    'running_balance': float(running),
                    'created_by': e.created_by.username if e.created_by else 'System',
                    'created_at': e.created_at.isoformat(),
                }
            )
        return Response({'shop_id': shop.id, 'shop_name': shop.name, 'balance': float(running), 'entries': rows})

    @action(detail=True, methods=['get'])
    def orders(self, request, pk=None):
        shop = self.get_object()
        from sales.serializers import OrderSerializer
        qs = shop.orders.prefetch_related('items__product').order_by('-order_date', '-id')[:50]
        return Response(OrderSerializer(qs, many=True).data)

    @action(detail=True, methods=['get'])
    def payments(self, request, pk=None):
        shop = self.get_object()
        qs = shop.payments.select_related('created_by').order_by('-payment_date', '-id')[:50]
        return Response(
            [
                {
                    'id': p.id,
                    'payment_number': p.payment_number,
                    'amount': float(p.amount),
                    'payment_method': p.payment_method,
                    'payment_date': p.payment_date.isoformat(),
                    'reference_no': p.reference_no,
                    'notes': p.notes,
                    'is_advance': p.is_advance,
                    'is_reversal': p.is_reversal,
                    'created_by': p.created_by.username if p.created_by else 'System',
                }
                for p in qs
            ]
        )

    @action(detail=True, methods=['get'])
    def history(self, request, pk=None):
        """Date-grouped shop history: orders, bills (deliveries), payments, and returns."""
        shop = self.get_object()
        current_balance = float(_balance_of(shop))
        events = []

        for o in (
            shop.orders.select_related('created_by')
            .prefetch_related('items__product')
            .order_by('-order_date', '-id')[:40]
        ):
            events.append({
                'type': 'ORDER',
                'id': o.id,
                'date': o.order_date.isoformat(),
                'title': o.order_number,
                'subtitle': f'{o.status.replace("_", " ")}',
                'amount': float(o.total_amount),
                'status': o.status,
                'created_by': o.created_by.username if o.created_by else 'System',
                'items': [
                    {'name': i.product.name, 'qty': i.ordered_qty, 'unit_type': i.unit_type, 'delivered_base': i.base_quantity_delivered, 'unit_price': float(i.unit_price), 'line_total': float(i.line_total)}
                    for i in o.items.all()
                ],
            })

        for d in (
            Delivery.objects.filter(order__shop=shop)
            .select_related('order')
            .prefetch_related('items__order_item__product')
            .order_by('-delivery_date', '-id')[:40]
        ):
            events.append({
                'type': 'BILL',
                'id': d.id,
                'order_id': d.order_id,
                'date': d.delivery_date.isoformat(),
                'title': d.delivery_number,
                'subtitle': f'Order {d.order.order_number} · {d.status}',
                'amount': float(d.total_delivered_amount),
                'status': d.status,
                'bill': {
                    'shop_id': shop.id,
                    'shop_name': shop.name,
                    'shop_phone': shop.phone,
                    'date': d.delivery_date.isoformat(),
                    'order_number': d.order.order_number,
                    'delivery_number': d.delivery_number,
                    'old_balance': 0,
                    'delivered_items': [
                        {'name': di.order_item.product.name, 'unit_type': di.order_item.unit_type, 'qty': di.delivered_base_qty, 'base_unit': di.order_item.product.base_unit, 'unit_price': float(di.unit_price_snapshot), 'line_total': float(di.line_total)}
                        for di in d.items.all()
                    ],
                    'delivered_total': float(d.total_delivered_amount),
                    'pending_items': [],
                    'amount_received': 0,
                    'payment_method': 'CASH',
                    'new_balance': current_balance,
                },
            })

        # Compute historical before/after balance per payment in a single lightweight query
        running_bal = Decimal('0.00')
        payment_balances = {}
        for le in (
            shop.ledger_entries.order_by('entry_date', 'id')
            .values('reference_type', 'reference_id', 'debit', 'credit')
        ):
            before = running_bal
            running_bal += (le['debit'] or Decimal('0.00')) - (le['credit'] or Decimal('0.00'))
            if le['reference_type'] == 'Payment' and le['reference_id']:
                payment_balances[le['reference_id']] = (before, running_bal)

        payments = list(shop.payments.prefetch_related('reversals').order_by('-payment_date', '-id')[:40])
        for p in payments:
            is_reversed = bool(list(p.reversals.all()))
            before_bal, after_bal = payment_balances.get(
                str(p.id),
                (current_balance + float(p.amount), current_balance),
            )
            bill_payload = None
            if not p.is_reversal:
                bill_payload = {
                    'title': f'Payment Receipt ({p.payment_number})',
                    'is_payment_receipt': True,
                    'shop_id': shop.id,
                    'shop_name': shop.name,
                    'shop_phone': shop.phone,
                    'date': p.payment_date.isoformat(),
                    'payment_number': p.payment_number,
                    'payment_method': p.payment_method,
                    'payment_notes': p.notes or '',
                    'old_balance': float(before_bal),
                    'delivered_items': [],
                    'delivered_total': 0,
                    'pending_items': [],
                    'amount_received': float(p.amount),
                    'new_balance': float(after_bal),
                }
            events.append({
                'type': 'PAYMENT',
                'id': p.id,
                'date': p.payment_date.isoformat(),
                'title': p.payment_number,
                'subtitle': f'{p.payment_method}' + (' · Reversed' if is_reversed else (' · Reversal' if p.is_reversal else '')),
                'amount': float(p.amount),
                'is_reversal': p.is_reversal,
                'bill': bill_payload,
            })

        for r in shop.sales_returns.order_by('-return_date', '-id')[:40]:
            events.append({
                'type': 'RETURN',
                'id': r.id,
                'date': r.return_date.isoformat(),
                'title': r.return_number,
                'subtitle': r.reason or 'Sales return',
                'amount': float(r.total_amount),
            })

        events.sort(key=lambda e: (e['date'], e['id']), reverse=True)
        return Response(events)

    @action(detail=False, methods=['get'], permission_classes=[permissions.IsAuthenticated])
    def due_today(self, request):
        """Shops in route order with visited progress and overdue status."""
        today = timezone.localdate()
        shops = _annotate_balances(Shop.objects.filter(is_active=True).select_related('route'))
        seq_map = {
            (rs.route_id, rs.shop_id): rs.visit_sequence
            for rs in RouteShop.objects.all()
        }
        items = []
        visited_count = 0
        due_count = 0
        overdue_count = 0
        total_balance = Decimal('0.00')
        for s in shops:
            next_due, days_overdue, is_due = _compute_due_info(s)
            bal = _balance_of(s)
            visited_today = s.last_visit_date == today
            if visited_today:
                visited_count += 1
            if is_due and not visited_today:
                due_count += 1
            if days_overdue > 0 and not visited_today:
                overdue_count += 1
            total_balance += bal
            items.append(
                {
                    'id': s.id,
                    'name': s.name,
                    'place': s.place,
                    'owner_name': s.owner_name,
                    'phone': s.phone,
                    'route_id': s.route_id,
                    'route_name': s.route.name if s.route else 'Other',
                    'visit_sequence': seq_map.get((s.route_id, s.id), 9999),
                    'reminder_days': s.reminder_days,
                    'outstanding_balance': float(bal),
                    'last_visit_date': s.last_visit_date.isoformat() if s.last_visit_date else None,
                    'last_order_date': s.last_order_date.isoformat() if s.last_order_date else None,
                    'next_visit_date': s.next_visit_date.isoformat() if s.next_visit_date else None,
                    'next_due_date': next_due.isoformat(),
                    'days_overdue': days_overdue,
                    'is_overdue': days_overdue > 0,
                    'is_due': is_due,
                    'visited_today': visited_today,
                }
            )
        # Overdue first, then route order (visit_sequence)
        items.sort(key=lambda x: (x['visited_today'], -x['days_overdue'], not x['is_due'], x['route_name'], x['visit_sequence'], x['name']))
        if request.query_params.get('view') == 'summary':
            return Response(
                {
                    'date': today.isoformat(),
                    'total_shops': len(items),
                    'visited_today': visited_count,
                    'due_count': due_count,
                    'overdue_count': overdue_count,
                    'total_balance': float(total_balance),
                    'shops': items,
                }
            )
        # Default list response returns only shops still due (not yet visited today)
        return Response([x for x in items if x['is_due'] and not x['visited_today']])

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def mark_visited(self, request, pk=None):
        """Complete a shop visit task so it leaves Today's due queue until the next cycle."""
        shop = self.get_object()
        today = timezone.localdate()
        update_fields = ['last_visit_date', 'updated_at']
        shop.last_visit_date = today
        if shop.next_visit_date and shop.next_visit_date <= today:
            shop.next_visit_date = None
            update_fields.append('next_visit_date')
        shop.save(update_fields=update_fields)
        next_due, _, _ = _compute_due_info(shop)
        log_audit(
            user=request.user,
            action='UPDATE',
            entity_type='Shop',
            entity_id=shop.id,
            summary=f'Completed visit for {shop.name} (next due {next_due.isoformat()})',
            request=request,
        )
        return Response({
            'id': shop.id,
            'last_visit_date': shop.last_visit_date.isoformat(),
            'next_visit_date': shop.next_visit_date.isoformat() if shop.next_visit_date else None,
            'next_due_date': next_due.isoformat(),
            'reminder_days': shop.reminder_days,
            'detail': f'Visit completed. Next reminder on {next_due.isoformat()}.',
        })

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    @transaction.atomic
    def quick_bill(self, request, pk=None):
        """Single-screen Save: new or append to pending order + full/partial delivery + optional payment."""
        shop = Shop.objects.select_for_update().get(pk=pk)
        today = timezone.localdate()
        old_balance = shop.get_outstanding_balance()

        items_raw = request.data.get('items', [])
        target_order_id = request.data.get('target_order_id') or None
        amount_received = Decimal(str(request.data.get('amount_received') or '0'))
        payment_method = request.data.get('payment_method', 'CASH')
        notes = request.data.get('notes', '')

        order = None
        delivery = None
        payment = None
        delivered_total = Decimal('0.00')
        delivered_summary = []
        pending_summary = []

        valid_items = [i for i in items_raw if int(i.get('ordered_qty', 0)) > 0]

        if valid_items:
            if target_order_id:
                order = Order.objects.select_for_update().filter(
                    pk=target_order_id, shop=shop
                ).exclude(status__in=['DELIVERED', 'CANCELLED']).first()
            if order is None:
                order = Order.objects.create(
                    order_number=generate_order_number(),
                    shop=shop,
                    route=shop.route,
                    order_date=today,
                    status='CONFIRMED',
                    notes=notes,
                    created_by=request.user,
                    updated_by=request.user,
                )

            prod_ids = [row.get('product') for row in valid_items if row.get('product') is not None]
            prod_map = Product.objects.in_bulk(prod_ids)
            price_map = {
                sp.product_id: sp
                for sp in ShopProductPrice.objects.filter(shop=shop, product_id__in=prod_map.keys())
            }

            order_items_to_create = []
            pending_delivery_meta = []
            for row in valid_items:
                product = prod_map.get(int(row.get('product'))) if row.get('product') is not None else None
                if not product:
                    transaction.set_rollback(True)
                    return Response({'detail': 'Product not found.'}, status=status.HTTP_404_NOT_FOUND)
                unit_type = row.get('unit_type', 'PIECE')
                qty = int(row.get('ordered_qty', 0))
                conv = product.box_conversion_qty if unit_type == 'BOX' else 1
                base_qty = qty * conv

                # Support full/partial delivery via delivered_qty OR boolean deliver_now
                if 'delivered_qty' in row and row['delivered_qty'] is not None:
                    del_qty = max(0, min(qty, int(row['delivered_qty'])))
                else:
                    del_qty = qty if row.get('deliver_now', True) else 0
                del_base_qty = del_qty * conv
                pend_qty = qty - del_qty

                special = price_map.get(product.id)
                applicable_price = special.selling_price if special else product.default_selling_price

                custom_price = row.get('unit_price')
                if custom_price is not None and str(custom_price) != '':
                    custom_dec = Decimal(str(custom_price))
                    if row.get('save_shop_price', True) and custom_dec != applicable_price:
                        if custom_dec == product.default_selling_price:
                            ShopProductPrice.objects.filter(shop=shop, product=product).delete()
                            price_map.pop(product.id, None)
                            applicable_price = product.default_selling_price
                        else:
                            sp_obj, _ = ShopProductPrice.objects.update_or_create(
                                shop=shop,
                                product=product,
                                defaults={'selling_price': custom_dec, 'updated_by': request.user},
                            )
                            price_map[product.id] = sp_obj
                            applicable_price = custom_dec
                    unit_price = custom_dec
                    is_overridden = custom_dec != applicable_price
                else:
                    unit_price = applicable_price
                    is_overridden = False

                oi = OrderItem(
                    order=order,
                    product=product,
                    unit_type=unit_type,
                    conversion_qty_snapshot=conv,
                    ordered_qty=qty,
                    base_quantity_ordered=base_qty,
                    unit_price=unit_price,
                    default_price_snapshot=product.default_selling_price,
                    is_price_overridden=is_overridden,
                    cost_price_snapshot=product.purchase_price,
                    line_total=unit_price * base_qty,
                    hsn_code=product.hsn_code,
                    gst_rate=product.gst_rate,
                )
                order_items_to_create.append(oi)
                pending_delivery_meta.append((del_qty, del_base_qty, unit_type))
                if pend_qty > 0:
                    pending_summary.append(
                        {
                            'name': product.name,
                            'unit_type': unit_type,
                            'qty': pend_qty,
                            'base_qty': pend_qty * conv,
                            'unit_price': float(unit_price),
                            'line_total': float(unit_price * pend_qty * conv),
                        }
                    )

            created_ois = OrderItem.objects.bulk_create(order_items_to_create)
            delivered_items_to_process = [
                (oi, del_qty, del_base_qty, unit_type)
                for oi, (del_qty, del_base_qty, unit_type) in zip(created_ois, pending_delivery_meta)
                if del_base_qty > 0
            ]

            order.recalculate_totals()
            shop.last_order_date = today

            if delivered_items_to_process:
                try:
                    delivery = Delivery.objects.create(
                        delivery_number=generate_delivery_number(),
                        order=order,
                        delivered_by=request.user,
                        delivery_date=today,
                        notes=notes,
                        created_by=request.user,
                    )
                    del_items_to_create = []
                    ois_to_update = []
                    for oi, del_qty, del_base_qty, unit_type in delivered_items_to_process:
                        deductions = InventoryService.deduct_fefo(
                            product=oi.product,
                            quantity=del_base_qty,
                            transaction_type='DELIVERY_OUT',
                            reference_type='Delivery',
                            reference_id=str(delivery.id),
                            notes=f'{delivery.delivery_number} ({shop.name})',
                            user=request.user,
                        )
                        line_val = Decimal('0.00')
                        for batch, taken_qty in deductions:
                            lt = oi.unit_price * taken_qty
                            del_items_to_create.append(
                                DeliveryItem(
                                    delivery=delivery,
                                    order_item=oi,
                                    batch=batch,
                                    ownership_type=batch.ownership_type,
                                    delivered_base_qty=taken_qty,
                                    unit_price_snapshot=oi.unit_price,
                                    unit_cost_snapshot=batch.unit_cost,
                                    line_total=lt,
                                )
                            )
                            line_val += lt
                        oi.base_quantity_delivered += del_base_qty
                        ois_to_update.append(oi)
                        delivered_total += line_val
                        delivered_summary.append(
                            {
                                'name': oi.product.name,
                                'unit_type': unit_type,
                                'qty': del_qty,
                                'base_qty': del_base_qty,
                                'base_unit': oi.product.base_unit,
                                'unit_price': float(oi.unit_price),
                                'line_total': float(line_val),
                            }
                        )

                    if del_items_to_create:
                        DeliveryItem.objects.bulk_create(del_items_to_create)
                    if ois_to_update:
                        OrderItem.objects.bulk_update(ois_to_update, ['base_quantity_delivered'])

                    delivery.total_delivered_amount = delivered_total
                    delivery.save(update_fields=['total_delivered_amount'])
                    order.refresh_delivery_status()

                    # ONLY delivered items add to shop's balance
                    LedgerEntry.objects.create(
                        shop=shop,
                        entry_type='DELIVERED_SALE',
                        entry_date=today,
                        debit=delivered_total,
                        credit=Decimal('0.00'),
                        description=f'Bill {delivery.delivery_number} ({order.order_number})',
                        reference_type='Delivery',
                        reference_id=str(delivery.id),
                        created_by=request.user,
                    )
                except InsufficientStockError as exc:
                    transaction.set_rollback(True)
                    return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        if amount_received > Decimal('0.00'):
            payment = Payment.objects.create(
                payment_number=generate_number('PAY', Payment, 'payment_number'),
                shop=shop,
                amount=amount_received,
                payment_method=payment_method if payment_method in ('CASH', 'UPI', 'BANK_TRANSFER', 'OTHER') else 'CASH',
                payment_date=today,
                notes=notes,
                created_by=request.user,
            )
            LedgerEntry.objects.create(
                shop=shop,
                entry_type='PAYMENT',
                entry_date=today,
                debit=Decimal('0.00'),
                credit=amount_received,
                description=f'Payment {payment.payment_number} ({payment.payment_method})',
                reference_type='Payment',
                reference_id=str(payment.id),
                created_by=request.user,
            )

        shop.last_visit_date = today
        # Update optional reminder override
        if 'next_visit_date' in request.data:
            shop.next_visit_date = request.data.get('next_visit_date') or None
        elif shop.next_visit_date and shop.next_visit_date <= today:
            shop.next_visit_date = None
        if request.data.get('reminder_days'):
            shop.reminder_days = int(request.data['reminder_days'])
        shop.save(update_fields=['last_visit_date', 'last_order_date', 'next_visit_date', 'reminder_days', 'updated_at'])

        new_balance = shop.get_outstanding_balance()
        log_audit(
            user=request.user,
            action='CREATE',
            entity_type='QuickBill',
            entity_id=order.id if order else (payment.id if payment else shop.id),
            summary=f'Quick bill {shop.name}: Delivered ₹{delivered_total}, Received ₹{amount_received}',
            request=request,
        )
        shop_name_val = shop.name
        shop_id_val = shop.id
        order_no_val = order.order_number if order else ''
        delivered_val = delivered_total
        received_val = amount_received
        pay_method_val = payment.payment_method if payment else ''
        delivered_prod_ids = [oi.product_id for oi, _, _, _ in delivered_items_to_process] if order and valid_items and delivered_total > 0 else []

        def _notify_quick_bill():
            from accounts.push import notify_low_stock_products, send_push_to_roles
            from products.models import Product as ProdModel
            if order_no_val and delivered_val <= 0:
                send_push_to_roles(
                    ['ADMIN', 'DELIVERY'],
                    title=f'New Pending Order: {shop_name_val}',
                    body=f'{order_no_val} waiting for delivery',
                    url=f'/shops/{shop_id_val}',
                    tag=f'order-{order_no_val}',
                )
            elif delivered_val > 0:
                send_push_to_roles(
                    ['ADMIN'],
                    title=f'Delivered: {shop_name_val}',
                    body=f'Bill ₹{delivered_val}' + (f' · Paid ₹{received_val}' if received_val > 0 else ''),
                    url=f'/shops/{shop_id_val}',
                    tag=f'delivery-{order_no_val or shop_id_val}',
                )
                if delivered_prod_ids:
                    notify_low_stock_products(ProdModel.objects.filter(id__in=delivered_prod_ids))
            elif received_val > 0:
                send_push_to_roles(
                    ['ADMIN'],
                    title=f'Payment Received: {shop_name_val}',
                    body=f'₹{received_val} ({pay_method_val})',
                    url=f'/shops/{shop_id_val}',
                    tag=f'payment-{shop_id_val}',
                )

        transaction.on_commit(_notify_quick_bill)
        return Response(
            {
                'shop_id': shop.id,
                'shop_name': shop.name,
                'shop_phone': shop.phone,
                'date': today.isoformat(),
                'order_number': order.order_number if order else None,
                'order_status': order.status if order else None,
                'delivery_number': delivery.delivery_number if delivery else None,
                'payment_number': payment.payment_number if payment else None,
                'old_balance': float(old_balance),
                'delivered_items': delivered_summary,
                'delivered_total': float(delivered_total),
                'pending_items': pending_summary,
                'amount_received': float(amount_received),
                'payment_method': payment_method if payment else None,
                'new_balance': float(new_balance),
            },
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def bill_pdf(self, request, pk=None):
        """Generate a clean MY SYNERGY branded PDF bill using the uploaded invoice header."""
        import io
        from pathlib import Path
        from django.conf import settings
        from django.http import HttpResponse
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
        from reportlab.platypus import Image as RLImage, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

        from html import escape

        shop = self.get_object()
        bill = request.data or {}
        buf = io.BytesIO()
        doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=35, rightMargin=35, topMargin=22, bottomMargin=28)
        styles = getSampleStyleSheet()
        brand_green = colors.HexColor('#0f3d2e')
        gold_accent = colors.HexColor('#b88c2e')
        slate_border = colors.HexColor('#cbd5e1')
        slate_bg = colors.HexColor('#f8fafc')
        amber_header = colors.HexColor('#92400e')
        amber_bg = colors.HexColor('#fffbeb')

        title_style = ParagraphStyle('T', parent=styles['Title'], textColor=brand_green, fontSize=18)
        sub_style = ParagraphStyle('S', parent=styles['Normal'], textColor=colors.HexColor('#475569'), fontSize=9, leading=13)
        cell_style = ParagraphStyle('Cell', parent=styles['Normal'], fontSize=8.5, leading=11, textColor=colors.HexColor('#0f172a'))
        meta_style = ParagraphStyle('Meta', parent=styles['Normal'], fontSize=9, leading=13, textColor=colors.HexColor('#1e293b'))
        meta_right = ParagraphStyle('MetaR', parent=meta_style, alignment=2)

        elements = []
        header_img_path = Path(settings.BASE_DIR) / 'assets' / 'invoice_header.png'
        if header_img_path.exists():
            from PIL import Image as PILImage
            with PILImage.open(header_img_path) as pim:
                w, h = pim.size
            target_w = 270
            target_h = target_w * (h / w)
            img = RLImage(str(header_img_path), width=target_w, height=target_h)
            img.hAlign = 'CENTER'
            elements.append(img)
            elements.append(Spacer(1, 6))
        else:
            elements.append(Paragraph(settings.BUSINESS_NAME or 'MY SYNERGY', title_style))
            gst_suffix = f" | GSTIN {settings.BUSINESS_GSTIN}" if bill.get('include_gstin') and settings.BUSINESS_GSTIN else ''
            elements.append(Paragraph(f"{settings.BUSINESS_ADDRESS}{gst_suffix}", sub_style))
            elements.append(Spacer(1, 8))

        raw_date = str(bill.get('date') or timezone.localdate().isoformat())
        parts = raw_date[:10].split('-')
        display_date = f'{parts[2]}-{parts[1]}-{parts[0]}' if len(parts) == 3 else raw_date
        delivered_items = bill.get('delivered_items') or []
        pending_items = bill.get('pending_items') or []
        delivered_total = float(bill.get('delivered_total') or 0)
        amount_received = float(bill.get('amount_received') or 0)
        old_bal = float(bill.get('old_balance') or 0)
        new_bal = float(bill.get('new_balance') or 0)

        is_receipt = bool(bill.get('is_payment_receipt')) or (
            not delivered_items and not pending_items and amount_received > 0
        )
        is_order_only = (not delivered_items) and bool(pending_items) and amount_received <= 0

        heading = 'PAYMENT RECEIPT' if is_receipt else ('ORDER SUMMARY' if is_order_only else 'TAX INVOICE / BILL')

        # Clean top divider + document title bar
        title_bar = Table([[
            Paragraph(f'<b>{heading}</b>', ParagraphStyle('H', parent=styles['Normal'], fontSize=11.5, textColor=colors.white)),
            Paragraph(f'<b>Date:</b> {escape(display_date)}', ParagraphStyle('HR', parent=styles['Normal'], fontSize=9.5, textColor=colors.white, alignment=2)),
        ]], colWidths=[315, 210])
        title_bar.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), brand_green),
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('LEFTPADDING', (0, 0), (-1, -1), 10),
            ('RIGHTPADDING', (0, 0), (-1, -1), 10),
            ('TOPPADDING', (0, 0), (-1, -1), 6),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
        ]))
        elements.append(title_bar)

        # 2-column metadata card
        left_lines = [f'<b>To:</b> {escape(shop.name)}']
        if shop.place:
            left_lines.append(f'<b>Place:</b> {escape(shop.place)}')
        if shop.phone:
            left_lines.append(f'<b>Phone:</b> {escape(shop.phone)}')
        if bill.get('include_gstin') and settings.BUSINESS_GSTIN and header_img_path.exists():
            left_lines.append(f'<b>GSTIN:</b> {escape(settings.BUSINESS_GSTIN)}')

        right_lines = []
        if is_receipt and bill.get('payment_number'):
            right_lines.append(f'<b>Receipt No:</b> {escape(str(bill.get("payment_number")))}')
        elif bill.get('order_number'):
            right_lines.append(f'<b>Order No:</b> {escape(str(bill.get("order_number")))}')
        if bill.get('delivery_number'):
            right_lines.append(f'<b>Bill No:</b> {escape(str(bill.get("delivery_number")))}')
        if bill.get('payment_notes'):
            right_lines.append(f'<b>Note:</b> {escape(str(bill.get("payment_notes")))}')

        meta_table = Table([[
            Paragraph('<br/>'.join(left_lines), meta_style),
            Paragraph('<br/>'.join(right_lines) if right_lines else '', meta_right),
        ]], colWidths=[305, 220])
        meta_table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, -1), slate_bg),
            ('BOX', (0, 0), (-1, -1), 0.5, slate_border),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('LEFTPADDING', (0, 0), (-1, -1), 10),
            ('RIGHTPADDING', (0, 0), (-1, -1), 10),
            ('TOPPADDING', (0, 0), (-1, -1), 8),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
        ]))
        elements.append(meta_table)
        elements.append(Spacer(1, 12))

        if delivered_items:
            rows = [['#', 'Item', 'Unit', 'Qty', 'Rate (Rs)', 'Total (Rs)']]
            for idx, item in enumerate(delivered_items, start=1):
                unit_lbl = 'box' if item.get('unit_type') == 'BOX' else (item.get('base_unit') or 'pc')
                rows.append([
                    str(idx),
                    Paragraph(escape(str(item.get('name', ''))), cell_style),
                    unit_lbl,
                    str(item.get('qty', 0)),
                    f"{float(item.get('unit_price', 0)):.2f}",
                    f"{float(item.get('line_total', 0)):.2f}",
                ])
            t = Table(rows, colWidths=[28, 242, 55, 45, 70, 85], repeatRows=1)
            t.setStyle(TableStyle([
                ('BACKGROUND', (0, 0), (-1, 0), brand_green),
                ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
                ('FONTSIZE', (0, 0), (-1, -1), 8.5),
                ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, slate_bg]),
                ('GRID', (0, 0), (-1, -1), 0.4, slate_border),
                ('ALIGN', (0, 0), (0, -1), 'CENTER'),
                ('ALIGN', (2, 1), (2, -1), 'CENTER'),
                ('ALIGN', (3, 0), (-1, -1), 'RIGHT'),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('TOPPADDING', (0, 0), (-1, -1), 5),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
            ]))
            elements.append(t)
            elements.append(Spacer(1, 12))

        if pending_items:
            elements.append(Paragraph(
                '<b>Pending Delivery (Not Billed Yet)</b>',
                ParagraphStyle('PendH', parent=styles['Normal'], fontSize=9.5, textColor=amber_header, spaceAfter=4),
            ))
            p_rows = [['#', 'Item', 'Unit', 'Qty', 'Rate (Rs)', 'Amount (Rs)']]
            p_total = 0.0
            for idx, p in enumerate(pending_items, start=1):
                unit_lbl = 'box' if p.get('unit_type') == 'BOX' else (p.get('base_unit') or 'pc')
                lt = float(p.get('line_total') or 0)
                up = float(p.get('unit_price') or (lt / max(1, float(p.get('qty') or 1))))
                p_total += lt
                p_rows.append([
                    str(idx),
                    Paragraph(escape(str(p.get('name', ''))), cell_style),
                    unit_lbl,
                    str(p.get('qty', 0)),
                    f"{up:.2f}" if up > 0 else '-',
                    f"{lt:.2f}" if lt > 0 else '-',
                ])
            if p_total > 0:
                p_rows.append(['', Paragraph('<b>Pending Total</b>', cell_style), '', '', '', f"Rs {p_total:.2f}"])

            pt = Table(p_rows, colWidths=[28, 242, 55, 45, 70, 85], repeatRows=1)
            pt_styles = [
                ('BACKGROUND', (0, 0), (-1, 0), amber_header),
                ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
                ('FONTSIZE', (0, 0), (-1, -1), 8.5),
                ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, amber_bg]),
                ('GRID', (0, 0), (-1, -1), 0.4, colors.HexColor('#fcd34d')),
                ('ALIGN', (0, 0), (0, -1), 'CENTER'),
                ('ALIGN', (2, 1), (2, -1), 'CENTER'),
                ('ALIGN', (3, 0), (-1, -1), 'RIGHT'),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('TOPPADDING', (0, 0), (-1, -1), 5),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
            ]
            if p_total > 0:
                last_p = len(p_rows) - 1
                pt_styles.extend([
                    ('BACKGROUND', (0, last_p), (-1, last_p), colors.HexColor('#fef3c7')),
                    ('FONTNAME', (0, last_p), (-1, last_p), 'Helvetica-Bold'),
                    ('SPAN', (1, last_p), (4, last_p)),
                ])
            pt.setStyle(TableStyle(pt_styles))
            elements.append(pt)
            elements.append(Spacer(1, 12))

        def _fmt_bal(due_label, adv_label, value, include_cleared=False):
            if value < 0:
                return [adv_label, f"Rs {abs(value):.2f}"]
            if value == 0 and include_cleared:
                return [due_label, "Rs 0.00 (Cleared)"]
            return [due_label, f"Rs {value:.2f}"]

        if not (is_order_only and old_bal == 0 and amount_received == 0):
            summary = [_fmt_bal('Previous Balance', 'Previous Advance', old_bal)]
            if delivered_total > 0:
                summary.append(['Bill Total', f"Rs {delivered_total:.2f}"])
            if amount_received > 0:
                method_lbl = {'BANK_TRANSFER': 'Bank'}.get(bill.get('payment_method'), bill.get('payment_method') or 'CASH')
                summary.append([f"Amount Received ({method_lbl})", f"Rs {amount_received:.2f}"])
            summary.append(_fmt_bal('Balance Due', 'Advance Balance', new_bal, include_cleared=True))
            last_idx = len(summary) - 1

            st = Table(summary, colWidths=[385, 140])
            st.setStyle(TableStyle([
                ('BACKGROUND', (0, 0), (-1, -1), slate_bg),
                ('BOX', (0, 0), (-1, -1), 0.5, slate_border),
                ('ALIGN', (1, 0), (1, -1), 'RIGHT'),
                ('FONTSIZE', (0, 0), (-1, -1), 9.5),
                ('FONTNAME', (0, last_idx), (-1, last_idx), 'Helvetica-Bold'),
                ('TEXTCOLOR', (0, last_idx), (-1, last_idx), brand_green),
                ('LINEABOVE', (0, last_idx), (-1, last_idx), 1, gold_accent),
                ('LEFTPADDING', (0, 0), (-1, -1), 10),
                ('RIGHTPADDING', (0, 0), (-1, -1), 10),
                ('TOPPADDING', (0, 0), (-1, -1), 6),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
            ]))
            elements.append(st)

        elements.append(Spacer(1, 16))
        elements.append(Paragraph(
            'Thank you for your business!',
            ParagraphStyle('Foot', parent=sub_style, alignment=1, textColor=colors.HexColor('#64748b')),
        ))

        doc.build(elements)
        buf.seek(0)
        resp = HttpResponse(buf.getvalue(), content_type='application/pdf')
        prefix = 'receipt' if is_receipt else ('order' if is_order_only else 'bill')
        resp['Content-Disposition'] = f'attachment; filename="{prefix}_{shop.id}_{timezone.localdate().isoformat()}.pdf"'
        return resp

    @action(detail=False, methods=['get'], permission_classes=[permissions.IsAuthenticated])
    def sync_snapshot(self, request):
        """Lightweight snapshot for offline IndexedDB caching."""
        shops = _annotate_balances(Shop.objects.filter(is_active=True).select_related('route'))
        return Response(
            [
                {
                    'id': s.id,
                    'name': s.name,
                    'place': s.place,
                    'phone': s.phone,
                    'owner_name': s.owner_name,
                    'route': s.route_id,
                    'route_name': s.route.name if s.route else '',
                    'outstanding_balance': float(_balance_of(s)),
                    'last_visit_date': s.last_visit_date.isoformat() if s.last_visit_date else None,
                    'last_order_date': s.last_order_date.isoformat() if s.last_order_date else None,
                }
                for s in shops
            ]
        )
