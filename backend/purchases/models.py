from decimal import Decimal
from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models


class Supplier(models.Model):
    name = models.CharField(max_length=180, db_index=True)
    contact_person = models.CharField(max_length=120, blank=True)
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    address = models.TextField(blank=True)
    gstin = models.CharField(max_length=20, blank=True)
    notes = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['name']

    def __str__(self):
        return self.name


class WholesalePurchase(models.Model):
    PAYMENT_STATUS_CHOICES = [
        ('UNPAID', 'Unpaid'),
        ('PARTIAL', 'Partially Paid'),
        ('PAID', 'Paid'),
    ]

    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name='wholesale_purchases')
    invoice_number = models.CharField(max_length=80, db_index=True)
    purchase_date = models.DateField(db_index=True)
    total_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    paid_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    payment_status = models.CharField(max_length=20, choices=PAYMENT_STATUS_CHOICES, default='UNPAID')
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='wholesale_purchases_created'
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-purchase_date', '-id']
        unique_together = ('supplier', 'invoice_number')

    def __str__(self):
        return f'{self.invoice_number} - {self.supplier.name}'


class WholesalePurchaseItem(models.Model):
    UNIT_CHOICES = [('PIECE', 'Piece'), ('BOX', 'Box')]

    purchase = models.ForeignKey(WholesalePurchase, on_delete=models.CASCADE, related_name='items')
    product = models.ForeignKey('products.Product', on_delete=models.PROTECT, related_name='wholesale_items')
    batch_number = models.CharField(max_length=80)
    expiry_date = models.DateField(null=True, blank=True)
    unit_type = models.CharField(max_length=10, choices=UNIT_CHOICES, default='PIECE')
    quantity = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    conversion_qty_snapshot = models.PositiveIntegerField(default=1)
    base_quantity = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    purchase_price = models.DecimalField(max_digits=12, decimal_places=2, help_text='Price per base unit')
    line_total = models.DecimalField(max_digits=14, decimal_places=2)

    def __str__(self):
        return f'{self.product.name} ({self.base_quantity} base units)'


class ConsignmentReceipt(models.Model):
    STATUS_CHOICES = [
        ('OPEN', 'Open'),
        ('PARTIALLY_SETTLED', 'Partially Settled'),
        ('SETTLED', 'Settled'),
    ]

    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name='consignment_receipts')
    receipt_number = models.CharField(max_length=80, unique=True, db_index=True)
    received_date = models.DateField(db_index=True)
    status = models.CharField(max_length=25, choices=STATUS_CHOICES, default='OPEN')
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='consignments_created'
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-received_date', '-id']

    def __str__(self):
        return f'{self.receipt_number} - {self.supplier.name}'


class ConsignmentReceiptItem(models.Model):
    consignment = models.ForeignKey(ConsignmentReceipt, on_delete=models.CASCADE, related_name='items')
    product = models.ForeignKey('products.Product', on_delete=models.PROTECT, related_name='consignment_items')
    batch_number = models.CharField(max_length=80)
    expiry_date = models.DateField(null=True, blank=True)
    received_qty = models.PositiveIntegerField(validators=[MinValueValidator(1)], help_text='Base units received')
    sold_qty = models.PositiveIntegerField(default=0, help_text='Base units sold/delivered')
    returned_qty = models.PositiveIntegerField(default=0, help_text='Base units returned to supplier')
    settled_qty = models.PositiveIntegerField(default=0, help_text='Base units already settled financially')
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))

    @property
    def unsold_qty(self) -> int:
        return max(0, self.received_qty - self.sold_qty - self.returned_qty)

    @property
    def unsettled_sold_qty(self) -> int:
        return max(0, self.sold_qty - self.settled_qty)

    def __str__(self):
        return f'{self.product.name} batch {self.batch_number} (Unsold: {self.unsold_qty})'


class ConsignmentSettlement(models.Model):
    supplier = models.ForeignKey(Supplier, on_delete=models.PROTECT, related_name='consignment_settlements')
    consignment = models.ForeignKey(
        ConsignmentReceipt, on_delete=models.PROTECT, related_name='settlements', null=True, blank=True
    )
    settlement_date = models.DateField(db_index=True)
    settled_amount = models.DecimalField(max_digits=14, decimal_places=2)
    payment_method = models.CharField(max_length=25, default='BANK_TRANSFER')
    reference_no = models.CharField(max_length=100, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='settlements_created'
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-settlement_date', '-id']

    def __str__(self):
        return f'Settlement {self.supplier.name} - ₹{self.settled_amount}'
