from decimal import Decimal
from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models


class Category(models.Model):
    name = models.CharField(max_length=120, unique=True)
    description = models.TextField(blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name_plural = 'Categories'
        ordering = ['name']

    def __str__(self):
        return self.name


class Product(models.Model):
    name = models.CharField(max_length=180, db_index=True)
    sku = models.CharField(max_length=50, unique=True, db_index=True)
    category = models.ForeignKey(
        Category,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='products',
    )
    description = models.TextField(blank=True)
    default_selling_price = models.DecimalField(
        max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal('0.00'))]
    )
    purchase_price = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal('0.00'), validators=[MinValueValidator(Decimal('0.00'))]
    )
    # Single base unit per product (e.g. 'piece', 'bottle', 'jar', 'packet')
    base_unit = models.CharField(max_length=30, default='piece')
    # Configurable conversion: 1 Box = box_conversion_qty base units
    box_conversion_qty = models.PositiveIntegerField(
        default=1,
        validators=[MinValueValidator(1)],
        help_text='Number of base units in 1 box',
    )
    min_stock_level = models.PositiveIntegerField(default=10, help_text='Low stock threshold in base units')
    batch_tracking = models.BooleanField(default=True)
    expiry_tracking = models.BooleanField(default=True)
    # GST-ready fields (inactive until GST_ENABLED=True)
    hsn_code = models.CharField(max_length=20, blank=True)
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal('0.00'))
    # Future public catalog website hooks
    show_in_catalog = models.BooleanField(default=True, db_index=True)
    catalog_description = models.TextField(blank=True)
    catalog_image_url = models.URLField(max_length=500, blank=True)
    is_active = models.BooleanField(default=True, db_index=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='products_created',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['name']
        indexes = [
            models.Index(fields=['name', 'sku']),
            models.Index(fields=['category', 'is_active']),
        ]

    def __str__(self):
        return f'{self.name} ({self.sku})'


class ShopProductPrice(models.Model):
    shop = models.ForeignKey('shops.Shop', on_delete=models.CASCADE, related_name='special_prices')
    product = models.ForeignKey(Product, on_delete=models.CASCADE, related_name='shop_prices')
    selling_price = models.DecimalField(
        max_digits=12, decimal_places=2, validators=[MinValueValidator(Decimal('0.00'))]
    )
    notes = models.CharField(max_length=200, blank=True)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='shop_prices_updated',
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = ('shop', 'product')
        ordering = ['shop__name', 'product__name']

    def __str__(self):
        return f'{self.shop.name} - {self.product.name}: ₹{self.selling_price}'
