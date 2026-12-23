from decimal import Decimal
from django.conf import settings
from django.db import models


class StockBatch(models.Model):
    OWNERSHIP_CHOICES = [
        ('OWNED', 'Owned Inventory'),
        ('CONSIGNMENT', 'Consignment Stock'),
    ]

    product = models.ForeignKey('products.Product', on_delete=models.PROTECT, related_name='stock_batches')
    batch_number = models.CharField(max_length=80, db_index=True)
    expiry_date = models.DateField(null=True, blank=True, db_index=True)
    ownership_type = models.CharField(max_length=15, choices=OWNERSHIP_CHOICES, default='OWNED', db_index=True)
    supplier = models.ForeignKey(
        'purchases.Supplier', on_delete=models.SET_NULL, null=True, blank=True, related_name='stock_batches'
    )
    consignment_item = models.ForeignKey(
        'purchases.ConsignmentReceiptItem',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='stock_batches',
    )
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    # Single base unit per product!
    quantity_available = models.PositiveIntegerField(default=0)
    quantity_reserved = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['expiry_date', 'created_at', 'id']
        indexes = [
            models.Index(fields=['product', 'ownership_type', 'expiry_date']),
            models.Index(fields=['expiry_date']),
        ]

    def __str__(self):
        return f'{self.product.sku} | {self.batch_number} ({self.ownership_type}): {self.quantity_available}'


class InventoryTransaction(models.Model):
    TXN_TYPES = [
        ('OPENING', 'Opening Stock'),
        ('WHOLESALE_IN', 'Wholesale Stock Received'),
        ('CONSIGNMENT_IN', 'Consignment Stock Received'),
        ('SALE_OUT', 'Sales Deduction'),
        ('DELIVERY_OUT', 'Delivery Deduction'),
        ('CUSTOMER_RETURN', 'Customer Return'),
        ('SUPPLIER_RETURN', 'Supplier Return'),
        ('DAMAGED', 'Damaged Stock'),
        ('ADJUSTMENT', 'Stock Adjustment'),
        ('TRANSFER_IN', 'Transfer In'),
        ('TRANSFER_OUT', 'Transfer Out'),
    ]

    OWNERSHIP_CHOICES = [
        ('OWNED', 'Owned Inventory'),
        ('CONSIGNMENT', 'Consignment Stock'),
    ]

    product = models.ForeignKey('products.Product', on_delete=models.PROTECT, related_name='inventory_transactions')
    batch = models.ForeignKey(
        StockBatch, on_delete=models.SET_NULL, null=True, blank=True, related_name='transactions'
    )
    ownership_type = models.CharField(max_length=15, choices=OWNERSHIP_CHOICES, default='OWNED')
    transaction_type = models.CharField(max_length=25, choices=TXN_TYPES, db_index=True)
    quantity_change = models.IntegerField(help_text='Positive for inward, negative for outward (base units)')
    balance_after = models.IntegerField(help_text='Batch available quantity after transaction')
    unit_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    reference_type = models.CharField(max_length=50, blank=True, db_index=True)
    reference_id = models.CharField(max_length=64, blank=True, db_index=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='inventory_transactions',
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at', '-id']
        indexes = [
            models.Index(fields=['product', 'created_at']),
            models.Index(fields=['transaction_type', 'created_at']),
        ]

    def __str__(self):
        sign = '+' if self.quantity_change >= 0 else ''
        return f'{self.transaction_type} {self.product.sku} {sign}{self.quantity_change}'
