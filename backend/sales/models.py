from decimal import Decimal
from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models


class Order(models.Model):
    STATUS_CHOICES = [
        ('DRAFT', 'Draft'),
        ('CONFIRMED', 'Confirmed'),
        ('PARTIALLY_DELIVERED', 'Partially Delivered'),
        ('PENDING_DELIVERY', 'Pending Delivery'),
        ('DELIVERED', 'Delivered'),
        ('CANCELLED', 'Cancelled'),
    ]

    order_number = models.CharField(max_length=40, unique=True, db_index=True)
    shop = models.ForeignKey('shops.Shop', on_delete=models.PROTECT, related_name='orders')
    route = models.ForeignKey(
        'routes.Route', on_delete=models.SET_NULL, null=True, blank=True, related_name='orders'
    )
    order_date = models.DateField(db_index=True)
    status = models.CharField(max_length=25, choices=STATUS_CHOICES, default='CONFIRMED', db_index=True)
    subtotal_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    total_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    # GST-ready fields (inactive until GST_ENABLED=True)
    gst_enabled = models.BooleanField(default=False)
    invoice_number = models.CharField(max_length=60, blank=True)
    taxable_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    cgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    sgst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    igst_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    notes = models.TextField(blank=True)
    # Idempotency key for offline order sync queue
    client_offline_id = models.CharField(max_length=100, null=True, blank=True, unique=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='orders_created'
    )
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='orders_updated'
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-order_date', '-id']
        indexes = [
            models.Index(fields=['shop', 'status']),
            models.Index(fields=['order_date', 'status']),
            models.Index(fields=['route', 'order_date']),
        ]

    def __str__(self):
        return f'{self.order_number} - {self.shop.name} ({self.status})'

    def recalculate_totals(self):
        total = sum((item.line_total for item in self.items.all()), Decimal('0.00'))
        self.subtotal_amount = total
        self.taxable_amount = total
        self.total_amount = total + self.cgst_amount + self.sgst_amount + self.igst_amount
        self.save(update_fields=['subtotal_amount', 'taxable_amount', 'total_amount', 'updated_at'])

    def refresh_delivery_status(self):
        if self.status in ('CANCELLED', 'DRAFT'):
            return
        items = list(self.items.all())
        if not items:
            return
        total_ordered = sum(i.base_quantity_ordered for i in items)
        total_delivered = sum(i.base_quantity_delivered for i in items)
        if total_delivered == 0:
            new_status = 'PENDING_DELIVERY' if self.status == 'PENDING_DELIVERY' else 'CONFIRMED'
        elif total_delivered < total_ordered:
            new_status = 'PARTIALLY_DELIVERED'
        else:
            new_status = 'DELIVERED'
        if new_status != self.status:
            self.status = new_status
            self.save(update_fields=['status', 'updated_at'])


class OrderItem(models.Model):
    UNIT_CHOICES = [('PIECE', 'Piece'), ('BOX', 'Box')]

    order = models.ForeignKey(Order, on_delete=models.CASCADE, related_name='items')
    product = models.ForeignKey('products.Product', on_delete=models.PROTECT, related_name='order_items')
    unit_type = models.CharField(max_length=10, choices=UNIT_CHOICES, default='PIECE')
    conversion_qty_snapshot = models.PositiveIntegerField(default=1)
    ordered_qty = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    base_quantity_ordered = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    base_quantity_delivered = models.PositiveIntegerField(default=0)
    # Price captured per BASE unit at order time (never changes retroactively)
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    default_price_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    is_price_overridden = models.BooleanField(default=False)
    price_override_reason = models.CharField(max_length=200, blank=True)
    cost_price_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    line_total = models.DecimalField(max_digits=14, decimal_places=2)
    # GST-ready snapshots
    hsn_code = models.CharField(max_length=20, blank=True)
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal('0.00'))
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))

    class Meta:
        ordering = ['id']

    @property
    def base_quantity_pending(self) -> int:
        return max(0, self.base_quantity_ordered - self.base_quantity_delivered)

    def __str__(self):
        return f'{self.order.order_number} - {self.product.name} ({self.base_quantity_ordered} base)'
