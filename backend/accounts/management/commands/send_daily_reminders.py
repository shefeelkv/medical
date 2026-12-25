from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from accounts.push import is_push_configured, send_push_to_roles
from inventory.models import StockBatch
from sales.models import Order
from shops.models import Shop
from shops.views import _compute_due_info


class Command(BaseCommand):
    help = 'Send daily morning push summary (due/overdue shops, pending deliveries, near-expiry batches).'

    def handle(self, *args, **options):
        if not is_push_configured():
            self.stdout.write(self.style.WARNING('VAPID keys are not configured; skipping daily reminders.'))
            return

        today = timezone.localdate()
        due_names = []
        overdue_count = 0
        for shop in Shop.objects.filter(is_active=True).order_by('name'):
            _, days_overdue, is_due = _compute_due_info(shop)
            if is_due and shop.last_visit_date != today:
                due_names.append(shop.name)
            if days_overdue > 0 and shop.last_visit_date != today:
                overdue_count += 1

        due_count = len(due_names)
        pending_orders = Order.objects.filter(
            status__in=['CONFIRMED', 'PENDING_DELIVERY', 'PARTIALLY_DELIVERED']
        ).count()

        expiry_cutoff = today + timedelta(days=60)
        near_expiry = StockBatch.objects.filter(
            quantity_available__gt=0,
            expiry_date__isnull=False,
            expiry_date__lte=expiry_cutoff,
        ).count()

        parts = []
        if due_count > 0:
            preview = ', '.join(due_names[:3])
            if due_count > 3:
                preview += f' +{due_count - 3} more'
            due_str = f'{due_count} shops due' + (f' ({overdue_count} overdue)' if overdue_count else '')
            parts.append(f'{due_str}: {preview}')
        if pending_orders > 0:
            parts.append(f'{pending_orders} pending deliveries')
        if near_expiry > 0:
            parts.append(f'{near_expiry} near-expiry batches')

        if not parts:
            self.stdout.write('No due shops, pending deliveries, or near-expiry batches today.')
            return

        body = ' · '.join(parts)
        sent = send_push_to_roles(
            ['ADMIN', 'SALES', 'DELIVERY'],
            title='MY SYNERGY — Today Visit Reminder',
            body=body,
            url='/',
            tag='daily-reminder',
        )
        self.stdout.write(self.style.SUCCESS(f'Daily reminder sent to {sent} device(s): {body}'))
