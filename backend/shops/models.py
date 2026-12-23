from decimal import Decimal
from django.conf import settings
from django.db import models
from django.db.models import Sum


class Shop(models.Model):
    name = models.CharField(max_length=180, db_index=True)
    place = models.CharField(max_length=120, db_index=True)
    owner_name = models.CharField(max_length=150, blank=True)
    phone = models.CharField(max_length=20, db_index=True)
    alt_phone = models.CharField(max_length=20, blank=True)
    address = models.TextField(blank=True)
    route = models.ForeignKey(
        'routes.Route',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='shops',
    )
    notes = models.TextField(blank=True)
    # Initial migration balance only. Never overwrite calculated balances.
    opening_balance = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    gstin = models.CharField(max_length=20, blank=True, help_text='Optional GSTIN for future GST support')
    last_visit_date = models.DateField(null=True, blank=True)
    last_order_date = models.DateField(null=True, blank=True)
    reminder_days = models.PositiveIntegerField(
        default=26,
        help_text='Days between visits/reminders for this shop',
    )
    next_visit_date = models.DateField(
        null=True,
        blank=True,
        help_text='Optional custom next visit reminder date (overrides reminder_days)',
    )
    is_active = models.BooleanField(default=True, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='shops_created',
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='shops_updated',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['name']
        indexes = [
            models.Index(fields=['name', 'place']),
            models.Index(fields=['phone']),
            models.Index(fields=['route', 'is_active']),
        ]

    def __str__(self):
        return f'{self.name} ({self.place})'

    def get_outstanding_balance(self) -> Decimal:
        """Always calculate balance from immutable ledger transactions."""
        totals = self.ledger_entries.aggregate(
            total_debit=Sum('debit'),
            total_credit=Sum('credit'),
        )
        debit = totals['total_debit'] or Decimal('0.00')
        credit = totals['total_credit'] or Decimal('0.00')
        return debit - credit
