from decimal import Decimal
from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models


class Delivery(models.Model):
    STATUS_CHOICES = [
        ('COMPLETED', 'Completed'),
        ('CANCELLED', 'Cancelled'),
    ]

    delivery_number = models.CharField(max_length=40, unique=True, db_index=True)
    order = models.ForeignKey('sales.Order', on_delete=models.PROTECT, related_name='deliveries')
    delivered_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='deliveries_assigned'
    )
    delivery_date = models.DateField(db_index=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='COMPLETED')
    total_delivered_amount = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='deliveries_created'
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name_plural = 'Deliveries'
        ordering = ['-delivery_date', '-id']

    def __str__(self):
        return f'{self.delivery_number} ({self.order.order_number}) - ₹{self.total_delivered_amount}'


class DeliveryItem(models.Model):
    delivery = models.ForeignKey(Delivery, on_delete=models.CASCADE, related_name='items')
    order_item = models.ForeignKey('sales.OrderItem', on_delete=models.PROTECT, related_name='delivery_items')
    batch = models.ForeignKey(
        'inventory.StockBatch', on_delete=models.SET_NULL, null=True, blank=True, related_name='delivery_items'
    )
    ownership_type = models.CharField(max_length=15, default='OWNED')
    delivered_base_qty = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    unit_price_snapshot = models.DecimalField(max_digits=12, decimal_places=2)
    unit_cost_snapshot = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    line_total = models.DecimalField(max_digits=14, decimal_places=2)

    def __str__(self):
        return f'{self.order_item.product.name} x {self.delivered_base_qty}'
