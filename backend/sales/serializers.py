from decimal import Decimal
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from products.models import Product, ShopProductPrice
from .models import Order, OrderItem


def generate_order_number():
    today = timezone.localdate().strftime('%Y%m%d')
    last = Order.objects.filter(order_number__startswith=f'ORD-{today}-').order_by('-id').first()
    seq = 1
    if last:
        try:
            seq = int(last.order_number.split('-')[-1]) + 1
        except (ValueError, IndexError):
            seq = Order.objects.count() + 1
    return f'ORD-{today}-{seq:04d}'


class OrderItemSerializer(serializers.ModelSerializer):
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_sku = serializers.CharField(source='product.sku', read_only=True)
    base_unit = serializers.CharField(source='product.base_unit', read_only=True)
    box_conversion_qty = serializers.IntegerField(source='product.box_conversion_qty', read_only=True)
    base_quantity_pending = serializers.IntegerField(read_only=True)

    class Meta:
        model = OrderItem
        fields = [
            'id', 'product', 'product_name', 'product_sku', 'base_unit',
            'box_conversion_qty', 'unit_type', 'conversion_qty_snapshot',
            'ordered_qty', 'base_quantity_ordered', 'base_quantity_delivered',
            'base_quantity_pending', 'unit_price', 'default_price_snapshot',
            'is_price_overridden', 'price_override_reason', 'line_total',
        ]
        read_only_fields = [
            'conversion_qty_snapshot', 'base_quantity_ordered', 'base_quantity_delivered',
            'default_price_snapshot', 'is_price_overridden', 'line_total',
        ]


class OrderItemCreateSerializer(serializers.Serializer):
    product = serializers.PrimaryKeyRelatedField(queryset=Product.objects.all())
    unit_type = serializers.ChoiceField(choices=['PIECE', 'BOX'], default='PIECE')
    ordered_qty = serializers.IntegerField(min_value=1)
    unit_price = serializers.DecimalField(max_digits=12, decimal_places=2, required=False, allow_null=True)
    price_override_reason = serializers.CharField(max_length=200, required=False, allow_blank=True, default='')


class OrderSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source='shop.name', read_only=True)
    shop_place = serializers.CharField(source='shop.place', read_only=True)
    route_name = serializers.CharField(source='route.name', read_only=True, default='')
    created_by_name = serializers.CharField(source='created_by.username', read_only=True, default='')
    items = OrderItemSerializer(many=True, read_only=True)
    total_ordered_base = serializers.SerializerMethodField()
    total_delivered_base = serializers.SerializerMethodField()
    total_pending_base = serializers.SerializerMethodField()

    class Meta:
        model = Order
        fields = [
            'id', 'order_number', 'shop', 'shop_name', 'shop_place', 'route',
            'route_name', 'order_date', 'status', 'subtotal_amount', 'total_amount',
            'gst_enabled', 'invoice_number', 'taxable_amount', 'cgst_amount',
            'sgst_amount', 'igst_amount', 'notes', 'client_offline_id',
            'created_by_name', 'items', 'total_ordered_base', 'total_delivered_base',
            'total_pending_base', 'created_at', 'updated_at',
        ]
        read_only_fields = [
            'order_number', 'subtotal_amount', 'total_amount',
            'taxable_amount', 'cgst_amount', 'sgst_amount', 'igst_amount',
            'created_at', 'updated_at',
        ]

    def get_total_ordered_base(self, obj):
        return sum(i.base_quantity_ordered for i in obj.items.all())

    def get_total_delivered_base(self, obj):
        return sum(i.base_quantity_delivered for i in obj.items.all())

    def get_total_pending_base(self, obj):
        return max(0, self.get_total_ordered_base(obj) - self.get_total_delivered_base(obj))


def add_item_to_order(order: Order, item_data: dict) -> OrderItem:
    product: Product = item_data['product']
    unit_type = item_data.get('unit_type', 'PIECE')
    ordered_qty = int(item_data['ordered_qty'])
    conv = product.box_conversion_qty if unit_type == 'BOX' else 1
    base_qty = ordered_qty * conv

    # Auto-fetch shop-specific price or default price
    special = ShopProductPrice.objects.filter(shop=order.shop, product=product).first()
    applicable_price = special.selling_price if special else product.default_selling_price

    provided_price = item_data.get('unit_price')
    if provided_price is not None and Decimal(str(provided_price)) != applicable_price:
        unit_price = Decimal(str(provided_price))
        is_overridden = True
    else:
        unit_price = applicable_price
        is_overridden = False

    line_total = unit_price * base_qty
    return OrderItem.objects.create(
        order=order,
        product=product,
        unit_type=unit_type,
        conversion_qty_snapshot=conv,
        ordered_qty=ordered_qty,
        base_quantity_ordered=base_qty,
        unit_price=unit_price,
        default_price_snapshot=product.default_selling_price,
        is_price_overridden=is_overridden,
        price_override_reason=item_data.get('price_override_reason', ''),
        cost_price_snapshot=product.purchase_price,
        line_total=line_total,
        hsn_code=product.hsn_code,
        gst_rate=product.gst_rate,
    )
