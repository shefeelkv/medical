from decimal import Decimal
from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models


class Payment(models.Model):
    METHOD_CHOICES = [
        ('CASH', 'Cash'),
        ('BANK_TRANSFER', 'Bank Transfer'),
        ('UPI', 'UPI'),
        ('OTHER', 'Other'),
    ]

    payment_number = models.CharField(max_length=40, unique=True, db_index=True)
    shop = models.ForeignKey('shops.Shop', on_delete=models.PROTECT, related_name='payments')
    amount = models.DecimalField(max_digits=14, decimal_places=2, validators=[MinValueValidator(Decimal('0.01'))])
    payment_method = models.CharField(max_length=20, choices=METHOD_CHOICES, default='CASH')
    payment_date = models.DateField(db_index=True)
    reference_no = models.CharField(max_length=100, blank=True)
    notes = models.TextField(blank=True)
    is_advance = models.BooleanField(default=False)
    is_reversal = models.BooleanField(default=False)
    reverses_payment = models.ForeignKey(
        'self', on_delete=models.PROTECT, null=True, blank=True, related_name='reversals'
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='payments_created'
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-payment_date', '-id']
        indexes = [
            models.Index(fields=['shop', 'payment_date']),
            models.Index(fields=['payment_method', 'payment_date']),
        ]

    def __str__(self):
        tag = ' [REVERSAL]' if self.is_reversal else ''
        return f'{self.payment_number}{tag} - {self.shop.name} ₹{self.amount}'


class LedgerEntry(models.Model):
    ENTRY_TYPES = [
        ('OPENING_BALANCE', 'Opening Balance'),
        ('DELIVERED_SALE', 'Delivered Sale'),
        ('PAYMENT', 'Payment Received'),
        ('PAYMENT_REVERSAL', 'Payment Reversal'),
        ('SALES_RETURN', 'Sales Return'),
        ('ADJUSTMENT', 'Adjustment'),
    ]

    shop = models.ForeignKey('shops.Shop', on_delete=models.PROTECT, related_name='ledger_entries')
    entry_type = models.CharField(max_length=25, choices=ENTRY_TYPES, db_index=True)
    entry_date = models.DateField(db_index=True)
    debit = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    credit = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    description = models.CharField(max_length=255)
    reference_type = models.CharField(max_length=50, blank=True, db_index=True)
    reference_id = models.CharField(max_length=64, blank=True, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='ledger_entries_created'
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name_plural = 'Ledger Entries'
        ordering = ['entry_date', 'id']
        indexes = [
            models.Index(fields=['shop', 'entry_date']),
            models.Index(fields=['reference_type', 'reference_id']),
        ]

    def __str__(self):
        return f'{self.shop.name} | {self.entry_type} | D:{self.debit} C:{self.credit}'


class SalesReturn(models.Model):
    return_number = models.CharField(max_length=40, unique=True, db_index=True)
    shop = models.ForeignKey('shops.Shop', on_delete=models.PROTECT, related_name='sales_returns')
    order = models.ForeignKey(
        'sales.Order', on_delete=models.SET_NULL, null=True, blank=True, related_name='sales_returns'
    )
    return_date = models.DateField(db_index=True)
    total_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    reason = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='returns_created'
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-return_date', '-id']

    def __str__(self):
        return f'{self.return_number} - {self.shop.name} ₹{self.total_amount}'


class SalesReturnItem(models.Model):
    sales_return = models.ForeignKey(SalesReturn, on_delete=models.CASCADE, related_name='items')
    product = models.ForeignKey('products.Product', on_delete=models.PROTECT)
    batch = models.ForeignKey('inventory.StockBatch', on_delete=models.SET_NULL, null=True, blank=True)
    base_quantity = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    line_total = models.DecimalField(max_digits=14, decimal_places=2)
    restock = models.BooleanField(default=True, help_text='If False, record as damaged stock')


class Expense(models.Model):
    CATEGORY_CHOICES = [
        ('FUEL', 'Fuel'),
        ('SALARY', 'Salary'),
        ('OTHER', 'Other'),
    ]

    category = models.CharField(max_length=20, choices=CATEGORY_CHOICES, db_index=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal('0.01'))])
    expense_date = models.DateField(db_index=True)
    notes = models.CharField(max_length=255, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='expenses_created',
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-expense_date', '-id']

    def __str__(self):
        return f'{self.category} ₹{self.amount} ({self.expense_date})'
