import io
from datetime import date, timedelta
from decimal import Decimal

import openpyxl
from openpyxl.styles import Font, PatternFill
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from django.db.models import DecimalField, ExpressionWrapper, F, Sum
from django.db.models.functions import Abs
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import permissions
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.permissions import IsAdminRole
from deliveries.models import Delivery, DeliveryItem
from finance.models import Expense, LedgerEntry, Payment, SalesReturn, SalesReturnItem
from inventory.models import InventoryTransaction, StockBatch
from products.models import Product
from purchases.models import WholesalePurchase
from sales.models import Order
from shops.models import Shop


def _parse_dates(request, default_days=30):
    today = timezone.localdate()
    end_str = request.query_params.get('end_date')
    start_str = request.query_params.get('start_date')
    try:
        end_d = date.fromisoformat(end_str) if end_str else today
    except ValueError:
        end_d = today
    try:
        start_d = date.fromisoformat(start_str) if start_str else (end_d - timedelta(days=default_days))
    except ValueError:
        start_d = end_d - timedelta(days=default_days)
    return start_d, end_d


def _export_excel(title: str, headers: list[str], rows: list[list]):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = title[:31]
    ws.append([title])
    ws['A1'].font = Font(size=14, bold=True, color='14532D')
    ws.append([f'Generated: {timezone.localtime().strftime("%Y-%m-%d %H:%M")}'])
    ws.append([])
    ws.append(headers)
    header_fill = PatternFill(start_color='15803D', end_color='15803D', fill_type='solid')
    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=4, column=col_idx)
        cell.font = Font(bold=True, color='FFFFFF')
        cell.fill = header_fill
    for r in rows:
        ws.append(r)
    for col in ws.columns:
        max_len = max((len(str(c.value or '')) for c in col), default=10)
        ws.column_dimensions[col[0].column_letter].width = min(40, max(12, max_len + 3))
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    resp = HttpResponse(
        buf.getvalue(),
        content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    safe_name = title.lower().replace(' ', '_')
    resp['Content-Disposition'] = f'attachment; filename="{safe_name}.xlsx"'
    return resp


def _export_pdf(title: str, headers: list[str], rows: list[list]):
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=24, rightMargin=24, topMargin=28, bottomMargin=28)
    styles = getSampleStyleSheet()
    elements = [
        Paragraph(f'<b>{title}</b>', styles['Title']),
        Paragraph(f'Generated on {timezone.localtime().strftime("%Y-%m-%d %H:%M")}', styles['Normal']),
        Spacer(1, 12),
    ]
    data = [headers] + [[str(c) for c in r] for r in rows[:500]]
    table = Table(data, repeatRows=1)
    table.setStyle(
        TableStyle(
            [
                ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#15803D')),
                ('TEXTCOLOR', (0, 0), (-1, 0), colors.white),
                ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
                ('FONTSIZE', (0, 0), (-1, -1), 8),
                ('GRID', (0, 0), (-1, -1), 0.3, colors.HexColor('#CBD5E1')),
                ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor('#F8FAFC')]),
                ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                ('TOPPADDING', (0, 0), (-1, -1), 5),
                ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
            ]
        )
    )
    elements.append(table)
    doc.build(elements)
    buf.seek(0)
    resp = HttpResponse(buf.getvalue(), content_type='application/pdf')
    safe_name = title.lower().replace(' ', '_')
    resp['Content-Disposition'] = f'attachment; filename="{safe_name}.pdf"'
    return resp


def _build_report_data(report_type: str, start_d: date, end_d: date):
    if report_type in ('daily_sales', 'weekly_sales', 'monthly_sales', 'custom_sales'):
        qs = (
            Delivery.objects.filter(delivery_date__range=[start_d, end_d], status='COMPLETED')
            .values('delivery_date')
            .annotate(total_sales=Sum('total_delivered_amount'))
            .order_by('delivery_date')
        )
        headers = ['Date', 'Delivered Sales (₹)']
        rows = [[r['delivery_date'].isoformat(), float(r['total_sales'] or 0)] for r in qs]
        return f'Sales Report ({start_d} to {end_d})', headers, rows

    if report_type == 'shop_sales':
        qs = (
            Delivery.objects.filter(delivery_date__range=[start_d, end_d], status='COMPLETED')
            .values('order__shop__name', 'order__shop__place')
            .annotate(total_sales=Sum('total_delivered_amount'))
            .order_by('-total_sales')
        )
        headers = ['Shop', 'Place', 'Delivered Sales (₹)']
        rows = [[r['order__shop__name'], r['order__shop__place'], float(r['total_sales'] or 0)] for r in qs]
        return 'Shop-wise Sales Report', headers, rows

    if report_type == 'product_sales':
        qs = (
            DeliveryItem.objects.filter(delivery__delivery_date__range=[start_d, end_d], delivery__status='COMPLETED')
            .values('order_item__product__name', 'order_item__product__sku', 'order_item__product__base_unit')
            .annotate(total_qty=Sum('delivered_base_qty'), total_amount=Sum('line_total'))
            .order_by('-total_amount')
        )
        headers = ['Product', 'SKU', 'Unit', 'Qty Delivered', 'Sales Amount (₹)']
        rows = [
            [
                r['order_item__product__name'],
                r['order_item__product__sku'],
                r['order_item__product__base_unit'],
                int(r['total_qty'] or 0),
                float(r['total_amount'] or 0),
            ]
            for r in qs
        ]
        return 'Product-wise Sales Report', headers, rows

    if report_type == 'route_sales':
        qs = (
            Delivery.objects.filter(delivery_date__range=[start_d, end_d], status='COMPLETED')
            .values('order__route__name')
            .annotate(total_sales=Sum('total_delivered_amount'))
            .order_by('-total_sales')
        )
        headers = ['Route', 'Delivered Sales (₹)']
        rows = [[r['order__route__name'] or 'Unassigned', float(r['total_sales'] or 0)] for r in qs]
        return 'Route-wise Sales Report', headers, rows

    if report_type == 'staff_sales':
        qs = (
            Delivery.objects.filter(delivery_date__range=[start_d, end_d], status='COMPLETED')
            .values('order__created_by__username', 'order__created_by__full_name')
            .annotate(total_sales=Sum('total_delivered_amount'))
            .order_by('-total_sales')
        )
        headers = ['Staff', 'Username', 'Delivered Sales (₹)']
        rows = [
            [r['order__created_by__full_name'] or r['order__created_by__username'] or 'System',
             r['order__created_by__username'] or '-', float(r['total_sales'] or 0)]
            for r in qs
        ]
        return 'Staff-wise Sales Report', headers, rows

    if report_type == 'outstanding_credit':
        shops = Shop.objects.filter(is_active=True).select_related('route')
        headers = ['Shop', 'Place', 'Route', 'Phone', 'Outstanding Balance (₹)']
        rows = []
        for s in shops:
            bal = s.get_outstanding_balance()
            if bal != 0:
                rows.append([s.name, s.place, s.route.name if s.route else '-', s.phone, float(bal)])
        rows.sort(key=lambda r: r[4], reverse=True)
        return 'Outstanding Credit Report', headers, rows

    if report_type == 'payment_collection':
        qs = (
            Payment.objects.filter(payment_date__range=[start_d, end_d], is_reversal=False)
            .select_related('shop', 'created_by')
            .order_by('-payment_date')
        )
        headers = ['Payment #', 'Date', 'Shop', 'Method', 'Amount (₹)', 'Collected By']
        rows = [
            [p.payment_number, p.payment_date.isoformat(), p.shop.name, p.payment_method,
             float(p.amount), p.created_by.username if p.created_by else 'System']
            for p in qs
        ]
        return 'Payment Collection Report', headers, rows

    if report_type == 'stock':
        products = Product.objects.filter(is_active=True).select_related('category')
        stock_rows = (
            StockBatch.objects.filter(quantity_available__gt=0)
            .values('product_id', 'ownership_type')
            .annotate(t=Sum('quantity_available'))
        )
        stock_map = {}
        for sr in stock_rows:
            pid = sr['product_id']
            if pid not in stock_map:
                stock_map[pid] = {'OWNED': 0, 'CONSIGNMENT': 0}
            stock_map[pid][sr['ownership_type']] = int(sr['t'] or 0)
        headers = ['SKU', 'Product', 'Category', 'Base Unit', 'Owned Stock', 'Consignment Stock', 'Total Stock', 'Min Level']
        rows = []
        for p in products:
            counts = stock_map.get(p.id, {})
            owned = counts.get('OWNED', 0)
            cons = counts.get('CONSIGNMENT', 0)
            rows.append([p.sku, p.name, p.category.name if p.category else '-', p.base_unit, owned, cons, owned + cons, p.min_stock_level])
        return 'Stock Report', headers, rows

    if report_type == 'purchase':
        qs = WholesalePurchase.objects.filter(purchase_date__range=[start_d, end_d]).select_related('supplier')
        headers = ['Invoice #', 'Date', 'Supplier', 'Total (₹)', 'Paid (₹)', 'Status']
        rows = [
            [p.invoice_number, p.purchase_date.isoformat(), p.supplier.name, float(p.total_amount), float(p.paid_amount), p.payment_status]
            for p in qs
        ]
        return 'Purchase Report', headers, rows

    if report_type == 'expiry':
        cutoff = timezone.localdate() + timedelta(days=90)
        qs = (
            StockBatch.objects.filter(quantity_available__gt=0, expiry_date__isnull=False, expiry_date__lte=cutoff)
            .select_related('product')
            .order_by('expiry_date')
        )
        headers = ['Product', 'SKU', 'Batch', 'Ownership', 'Expiry Date', 'Qty Available']
        rows = [
            [b.product.name, b.product.sku, b.batch_number, b.ownership_type, b.expiry_date.isoformat(), b.quantity_available]
            for b in qs
        ]
        return 'Near-Expiry Report (Next 90 Days)', headers, rows

    if report_type == 'profit':
        qs = (
            DeliveryItem.objects.filter(delivery__delivery_date__range=[start_d, end_d], delivery__status='COMPLETED')
            .select_related('order_item__product')
        )
        by_product = {}
        for di in qs:
            p = di.order_item.product
            key = p.id
            if key not in by_product:
                by_product[key] = {'name': p.name, 'sku': p.sku, 'qty': 0, 'revenue': Decimal('0.00'), 'cost': Decimal('0.00')}
            by_product[key]['qty'] += di.delivered_base_qty
            by_product[key]['revenue'] += di.line_total
            by_product[key]['cost'] += di.unit_cost_snapshot * di.delivered_base_qty

        ret_qs = SalesReturnItem.objects.filter(
            sales_return__return_date__range=[start_d, end_d]
        ).select_related('product', 'batch')
        for r in ret_qs:
            p = r.product
            key = p.id
            if key not in by_product:
                by_product[key] = {'name': p.name, 'sku': p.sku, 'qty': 0, 'revenue': Decimal('0.00'), 'cost': Decimal('0.00')}
            by_product[key]['qty'] -= r.base_quantity
            by_product[key]['revenue'] -= r.line_total
            if r.restock:
                unit_cost = (
                    r.batch.unit_cost
                    if (r.batch_id and r.batch and r.batch.unit_cost is not None)
                    else p.purchase_price
                )
                by_product[key]['cost'] -= unit_cost * r.base_quantity

        headers = ['Product', 'SKU', 'Net Qty', 'Net Revenue (₹)', 'Net Cost (₹)', 'Net Profit (₹)']
        rows = [
            [v['name'], v['sku'], v['qty'], float(v['revenue']), float(v['cost']), float(v['revenue'] - v['cost'])]
            for v in sorted(by_product.values(), key=lambda x: x['revenue'] - x['cost'], reverse=True)
        ]
        return 'Profit Report (Net of Returns)', headers, rows

    return 'Sales Report', ['Message'], [['Unknown report type']]


class DashboardView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        today = timezone.localdate()
        month_start = today.replace(day=1)

        today_sales = (
            Delivery.objects.filter(delivery_date=today, status='COMPLETED', order__shop__is_active=True).aggregate(t=Sum('total_delivered_amount'))['t']
            or Decimal('0.00')
        )
        month_sales = (
            Delivery.objects.filter(delivery_date__gte=month_start, status='COMPLETED', order__shop__is_active=True).aggregate(t=Sum('total_delivered_amount'))['t']
            or Decimal('0.00')
        )
        today_payments = (
            Payment.objects.filter(payment_date=today, is_reversal=False, shop__is_active=True).aggregate(t=Sum('amount'))['t']
            or Decimal('0.00')
        )
        month_payments = (
            Payment.objects.filter(payment_date__gte=month_start, is_reversal=False, shop__is_active=True).aggregate(t=Sum('amount'))['t']
            or Decimal('0.00')
        )

        # Total outstanding credit across active shops
        ledger_totals = LedgerEntry.objects.filter(shop__is_active=True).aggregate(d=Sum('debit'), c=Sum('credit'))
        total_outstanding = (ledger_totals['d'] or Decimal('0.00')) - (ledger_totals['c'] or Decimal('0.00'))

        pending_orders = Order.objects.filter(status__in=['CONFIRMED', 'PENDING_DELIVERY'], shop__is_active=True).count()
        pending_deliveries = Order.objects.filter(status__in=['CONFIRMED', 'PENDING_DELIVERY', 'PARTIALLY_DELIVERED'], shop__is_active=True).count()
        total_shops = Shop.objects.filter(is_active=True).count()
        total_products = Product.objects.filter(is_active=True).count()

        # Low stock count (single SQL aggregate across active products)
        stock_totals = dict(
            StockBatch.objects.filter(quantity_available__gt=0)
            .values_list('product_id')
            .annotate(t=Sum('quantity_available'))
        )
        products = Product.objects.filter(is_active=True).only('id', 'name', 'sku', 'min_stock_level', 'base_unit')
        low_stock_items = []
        for p in products:
            avail = int(stock_totals.get(p.id, 0) or 0)
            if avail <= p.min_stock_level:
                low_stock_items.append(
                    {'id': p.id, 'name': p.name, 'sku': p.sku, 'available': avail, 'min_stock_level': p.min_stock_level, 'base_unit': p.base_unit}
                )

        # Near expiry (next 60 days)
        expiry_cutoff = today + timedelta(days=60)
        near_expiry_qs = (
            StockBatch.objects.filter(quantity_available__gt=0, expiry_date__isnull=False, expiry_date__lte=expiry_cutoff)
            .select_related('product')
            .order_by('expiry_date')
        )
        near_expiry_items = [
            {
                'id': b.id,
                'product_name': b.product.name,
                'batch_number': b.batch_number,
                'expiry_date': b.expiry_date.isoformat(),
                'quantity_available': b.quantity_available,
                'ownership_type': b.ownership_type,
                'days_left': (b.expiry_date - today).days,
            }
            for b in near_expiry_qs[:10]
        ]

        # Last 7 days daily sales series (2 grouped queries instead of 14)
        week_start = today - timedelta(days=6)
        sales_by_day = dict(
            Delivery.objects.filter(delivery_date__range=[week_start, today], status='COMPLETED')
            .values_list('delivery_date')
            .annotate(t=Sum('total_delivered_amount'))
        )
        payments_by_day = dict(
            Payment.objects.filter(payment_date__range=[week_start, today], is_reversal=False)
            .values_list('payment_date')
            .annotate(t=Sum('amount'))
        )
        daily_series = []
        for offset in range(6, -1, -1):
            d = today - timedelta(days=offset)
            s = sales_by_day.get(d) or Decimal('0.00')
            p = payments_by_day.get(d) or Decimal('0.00')
            daily_series.append({'date': d.strftime('%d %b'), 'sales': float(s), 'collections': float(p)})

        # Recent ledger transactions
        recent_txns = [
            {
                'id': e.id,
                'date': e.entry_date.isoformat(),
                'shop_name': e.shop.name,
                'entry_type': e.entry_type,
                'description': e.description,
                'debit': float(e.debit),
                'credit': float(e.credit),
            }
            for e in LedgerEntry.objects.select_related('shop').order_by('-created_at')[:10]
        ]

        return Response(
            {
                'today_sales': float(today_sales),
                'month_sales': float(month_sales),
                'today_payments': float(today_payments),
                'month_payments': float(month_payments),
                'total_outstanding': float(total_outstanding),
                'pending_orders': pending_orders,
                'pending_deliveries': pending_deliveries,
                'total_shops': total_shops,
                'total_products': total_products,
                'low_stock_count': len(low_stock_items),
                'low_stock_items': low_stock_items[:8],
                'near_expiry_count': near_expiry_qs.count(),
                'near_expiry_items': near_expiry_items,
                'daily_series': daily_series,
                'recent_transactions': recent_txns,
            }
        )


class ProfitLossView(APIView):
    """Admin-only Profit & Loss statement."""
    permission_classes = [IsAdminRole]

    def get(self, request):
        today = timezone.localdate()
        period = request.query_params.get('period', '')
        if period == 'today':
            start_d = end_d = today
        elif period == 'month':
            start_d = today.replace(day=1)
            end_d = today
        else:
            start_d, end_d = _parse_dates(request, default_days=30)

        delivered_sales = (
            Delivery.objects.filter(
                delivery_date__range=[start_d, end_d],
                status='COMPLETED',
                order__shop__is_active=True,
            )
            .aggregate(t=Sum('total_delivered_amount'))['t']
            or Decimal('0.00')
        )
        returns_total = (
            SalesReturn.objects.filter(
                return_date__range=[start_d, end_d],
                shop__is_active=True,
            )
            .aggregate(t=Sum('total_amount'))['t']
            or Decimal('0.00')
        )

        # Cost of delivered goods minus cost of returned goods (SQL SUM instead of Python row loop)
        cost_expr = ExpressionWrapper(
            F('unit_cost_snapshot') * F('delivered_base_qty'),
            output_field=DecimalField(max_digits=16, decimal_places=2),
        )
        delivered_cogs = (
            DeliveryItem.objects.filter(
                delivery__delivery_date__range=[start_d, end_d],
                delivery__status='COMPLETED',
                delivery__order__shop__is_active=True,
            ).aggregate(t=Sum(cost_expr))['t']
            or Decimal('0.00')
        )

        return_items_qs = SalesReturnItem.objects.filter(
            sales_return__return_date__range=[start_d, end_d],
            sales_return__shop__is_active=True,
        ).select_related('product', 'batch')

        returned_cogs = Decimal('0.00')
        non_restocked_cost = Decimal('0.00')
        for r in return_items_qs:
            unit_cost = (
                r.batch.unit_cost
                if (r.batch_id and r.batch and r.batch.unit_cost is not None)
                else r.product.purchase_price
            )
            item_cost = r.base_quantity * unit_cost
            returned_cogs += item_cost
            if not r.restock:
                non_restocked_cost += item_cost

        cogs = delivered_cogs - returned_cogs

        # Damaged stock: warehouse DAMAGED transactions (in local IST range) + non-restocked returns
        from datetime import datetime, time as dt_time
        tz = timezone.get_current_timezone()
        start_dt = timezone.make_aware(datetime.combine(start_d, dt_time.min), tz)
        end_dt = timezone.make_aware(datetime.combine(end_d + timedelta(days=1), dt_time.min), tz)
        dmg_expr = ExpressionWrapper(
            Abs(F('quantity_change')) * F('unit_cost'),
            output_field=DecimalField(max_digits=16, decimal_places=2),
        )
        damaged_cost = (
            InventoryTransaction.objects.filter(
                transaction_type='DAMAGED',
                created_at__gte=start_dt,
                created_at__lt=end_dt,
            ).aggregate(t=Sum(dmg_expr))['t']
            or Decimal('0.00')
        )
        damaged_cost += non_restocked_cost

        # Expenses breakdown (single GROUP BY query instead of 3 separate queries)
        exp_map = dict(
            Expense.objects.filter(expense_date__range=[start_d, end_d])
            .values_list('category')
            .annotate(t=Sum('amount'))
        )
        exp_fuel = exp_map.get('FUEL') or Decimal('0.00')
        exp_salary = exp_map.get('SALARY') or Decimal('0.00')
        exp_other = exp_map.get('OTHER') or Decimal('0.00')
        total_expenses = exp_fuel + exp_salary + exp_other

        net_profit = delivered_sales - returns_total - cogs - damaged_cost - total_expenses

        # Cash collected & credit pending shown separately (active shops)
        pay_qs = Payment.objects.filter(payment_date__range=[start_d, end_d], is_reversal=False, shop__is_active=True)
        cash_collected = pay_qs.aggregate(t=Sum('amount'))['t'] or Decimal('0.00')
        ledger_totals = LedgerEntry.objects.filter(shop__is_active=True).aggregate(d=Sum('debit'), c=Sum('credit'))
        credit_pending = (ledger_totals['d'] or Decimal('0.00')) - (ledger_totals['c'] or Decimal('0.00'))

        return Response(
            {
                'start_date': start_d.isoformat(),
                'end_date': end_d.isoformat(),
                'delivered_sales': float(delivered_sales),
                'returns_total': float(returns_total),
                'cost_of_goods': float(cogs),
                'damaged_stock': float(damaged_cost),
                'expenses': {
                    'fuel': float(exp_fuel),
                    'salary': float(exp_salary),
                    'other': float(exp_other),
                    'total': float(total_expenses),
                },
                'net_profit': float(net_profit),
                'cash_collected': float(cash_collected),
                'credit_pending': float(credit_pending),
            }
        )


class DayCloseView(APIView):
    """Day close: Cash / UPI / Bank collected per user."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        target_str = request.query_params.get('date')
        target_d = date.fromisoformat(target_str) if target_str else timezone.localdate()
        payments = (
            Payment.objects.filter(payment_date=target_d, is_reversal=False)
            .select_related('created_by')
        )
        by_user = {}
        totals = {'CASH': Decimal('0.00'), 'UPI': Decimal('0.00'), 'BANK_TRANSFER': Decimal('0.00'), 'OTHER': Decimal('0.00')}
        for p in payments:
            uid = p.created_by_id or 0
            uname = (p.created_by.full_name or p.created_by.username) if p.created_by else 'System'
            if uid not in by_user:
                by_user[uid] = {'user_id': uid, 'name': uname, 'CASH': Decimal('0.00'), 'UPI': Decimal('0.00'), 'BANK_TRANSFER': Decimal('0.00'), 'OTHER': Decimal('0.00'), 'total': Decimal('0.00')}
            method = p.payment_method if p.payment_method in totals else 'OTHER'
            by_user[uid][method] += p.amount
            by_user[uid]['total'] += p.amount
            totals[method] += p.amount

        rows = [
            {
                'user_id': u['user_id'],
                'name': u['name'],
                'cash': float(u['CASH']),
                'upi': float(u['UPI']),
                'bank': float(u['BANK_TRANSFER']),
                'other': float(u['OTHER']),
                'total': float(u['total']),
            }
            for u in by_user.values()
        ]
        grand_total = sum(totals.values(), Decimal('0.00'))
        return Response(
            {
                'date': target_d.isoformat(),
                'by_user': rows,
                'totals': {
                    'cash': float(totals['CASH']),
                    'upi': float(totals['UPI']),
                    'bank': float(totals['BANK_TRANSFER']),
                    'other': float(totals['OTHER']),
                    'total': float(grand_total),
                },
            }
        )


class ReportView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request, report_type: str):
        start_d, end_d = _parse_dates(request)
        title, headers, rows = _build_report_data(report_type, start_d, end_d)
        export_fmt = request.query_params.get('export', '').lower()
        if export_fmt == 'excel':
            return _export_excel(title, headers, rows)
        if export_fmt == 'pdf':
            return _export_pdf(title, headers, rows)
        return Response(
            {
                'report_type': report_type,
                'title': title,
                'start_date': start_d.isoformat(),
                'end_date': end_d.isoformat(),
                'headers': headers,
                'rows': rows,
                'row_count': len(rows),
            }
        )
