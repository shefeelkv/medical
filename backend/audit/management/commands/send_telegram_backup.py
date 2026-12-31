import gzip
import io
import json
import os
import urllib.request
import uuid
from datetime import timedelta
from decimal import Decimal

from django.core.management import call_command
from django.core.management.base import BaseCommand
from django.db.models import Sum
from django.utils import timezone

from deliveries.models import Delivery
from finance.models import Expense, LedgerEntry, Payment
from inventory.models import StockBatch
from products.models import Product
from shops.models import Shop


def _tg_post_json(token: str, method: str, payload: dict):
    url = f'https://api.telegram.org/bot{token}/{method}'
    data = json.dumps(payload).encode('utf-8')
    req = urllib.request.Request(url, data=data, headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode('utf-8'))


def _tg_send_document(token: str, chat_id: str, filename: str, file_bytes: bytes, caption: str = ''):
    boundary = f'----SynergyBackup{uuid.uuid4().hex}'
    parts = []

    def _add_field(name: str, value: str):
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode('utf-8')
        )

    _add_field('chat_id', str(chat_id))
    if caption:
        _add_field('caption', caption)

    parts.append(
        (
            f'--{boundary}\r\n'
            f'Content-Disposition: form-data; name="document"; filename="{filename}"\r\n'
            f'Content-Type: application/gzip\r\n\r\n'
        ).encode('utf-8')
    )
    parts.append(file_bytes)
    parts.append(f'\r\n--{boundary}--\r\n'.encode('utf-8'))

    body = b''.join(parts)
    url = f'https://api.telegram.org/bot{token}/sendDocument'
    req = urllib.request.Request(
        url,
        data=body,
        headers={'Content-Type': f'multipart/form-data; boundary={boundary}'},
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode('utf-8'))


def _fmt(val) -> str:
    n = float(val or 0)
    return f'₹{n:,.2f}' if not n.is_integer() else f'₹{int(n):,}'


class Command(BaseCommand):
    help = 'Send daily Day Close summary and compressed JSON database backup to Telegram.'

    def handle(self, *args, **options):
        token = os.getenv('TELEGRAM_BOT_TOKEN', '').strip()
        chat_id = os.getenv('TELEGRAM_CHAT_ID', '').strip()

        if not token or not chat_id:
            self.stdout.write(
                self.style.WARNING('TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID not set; skipping Telegram backup.')
            )
            return

        today = timezone.localdate()

        today_sales = (
            Delivery.objects.filter(delivery_date=today, status='COMPLETED', order__shop__is_active=True)
            .aggregate(t=Sum('total_delivered_amount'))['t']
            or Decimal('0.00')
        )
        pay_map = dict(
            Payment.objects.filter(payment_date=today, is_reversal=False, shop__is_active=True)
            .values_list('payment_method')
            .annotate(t=Sum('amount'))
        )
        cash_amt = pay_map.get('CASH') or Decimal('0.00')
        upi_amt = pay_map.get('UPI') or Decimal('0.00')
        bank_amt = pay_map.get('BANK_TRANSFER') or Decimal('0.00')
        other_amt = pay_map.get('OTHER') or Decimal('0.00')
        total_collected = cash_amt + upi_amt + bank_amt + other_amt

        today_expenses = (
            Expense.objects.filter(expense_date=today).aggregate(t=Sum('amount'))['t']
            or Decimal('0.00')
        )
        ledger_totals = LedgerEntry.objects.filter(shop__is_active=True).aggregate(d=Sum('debit'), c=Sum('credit'))
        credit_pending = (ledger_totals['d'] or Decimal('0.00')) - (ledger_totals['c'] or Decimal('0.00'))

        stock_totals = dict(
            StockBatch.objects.filter(quantity_available__gt=0)
            .values_list('product_id')
            .annotate(t=Sum('quantity_available'))
        )
        active_products = list(Product.objects.filter(is_active=True).only('id', 'min_stock_level'))
        low_stock_count = sum(1 for p in active_products if int(stock_totals.get(p.id, 0) or 0) <= p.min_stock_level)
        expiry_cutoff = today + timedelta(days=60)
        near_expiry_count = StockBatch.objects.filter(
            quantity_available__gt=0, expiry_date__isnull=False, expiry_date__lte=expiry_cutoff
        ).count()
        active_shops = Shop.objects.filter(is_active=True).count()

        summary_text = (
            f"🌿 *MY SYNERGY — Daily Backup & Summary*\n"
            f"📅 Date: *{today.strftime('%d %b %Y')}*\n\n"
            f"📦 Delivered Sales: *{_fmt(today_sales)}*\n"
            f"💰 Total Collected: *{_fmt(total_collected)}*\n"
            f"   • Cash: {_fmt(cash_amt)} | UPI: {_fmt(upi_amt)} | Bank: {_fmt(bank_amt)}\n"
            f"🧾 Today Expenses: *{_fmt(today_expenses)}*\n"
            f"📌 Total Credit Pending: *{_fmt(credit_pending)}*\n\n"
            f"🏪 Active Shops: *{active_shops}* | Products: *{len(active_products)}*\n"
            f"⚠️ Low Stock: *{low_stock_count}* | Near Expiry: *{near_expiry_count}*"
        )

        _tg_post_json(token, 'sendMessage', {
            'chat_id': chat_id,
            'text': summary_text,
            'parse_mode': 'Markdown',
        })

        # Create compressed JSON backup of all business & account data
        json_buf = io.StringIO()
        call_command(
            'dumpdata',
            exclude=['contenttypes', 'auth.permission', 'sessions', 'token_blacklist'],
            indent=2,
            stdout=json_buf,
        )
        gz_buf = io.BytesIO()
        with gzip.GzipFile(fileobj=gz_buf, mode='wb') as gz:
            gz.write(json_buf.getvalue().encode('utf-8'))

        filename = f"mysynergy_backup_{today.isoformat()}.json.gz"
        _tg_send_document(
            token,
            chat_id,
            filename,
            gz_buf.getvalue(),
            caption=f"MY SYNERGY Full DB Backup ({today.isoformat()})",
        )
        self.stdout.write(self.style.SUCCESS(f'Telegram backup sent ({filename}, {len(gz_buf.getvalue())} bytes).'))
