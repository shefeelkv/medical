from decimal import Decimal
from django.db.models import Sum
from django.db.models.functions import Coalesce
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from accounts.permissions import IsAdminOrReadOnly
from audit.utils import log_audit
from .models import Category, Product, ShopProductPrice


class CategorySerializer(serializers.ModelSerializer):
    product_count = serializers.SerializerMethodField()

    class Meta:
        model = Category
        fields = ['id', 'name', 'description', 'is_active', 'product_count', 'created_at']

    def get_product_count(self, obj):
        return obj.products.count()


class ProductSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source='category.name', read_only=True, default='')
    available_stock = serializers.SerializerMethodField()
    owned_stock = serializers.SerializerMethodField()
    consignment_stock = serializers.SerializerMethodField()
    is_low_stock = serializers.SerializerMethodField()

    class Meta:
        model = Product
        fields = [
            'id', 'name', 'sku', 'category', 'category_name', 'description',
            'default_selling_price', 'purchase_price', 'base_unit',
            'box_conversion_qty', 'min_stock_level', 'batch_tracking',
            'expiry_tracking', 'hsn_code', 'gst_rate',
            'show_in_catalog', 'catalog_description', 'catalog_image_url',
            'is_active',
            'available_stock', 'owned_stock', 'consignment_stock', 'is_low_stock',
            'created_at', 'updated_at',
        ]

    def _stock_totals(self, obj):
        cache = getattr(obj, '_prefetched_stock_totals', None)
        if cache is None:
            owned = 0
            cons = 0
            for b in obj.stock_batches.all():
                qty = b.quantity_available or 0
                if b.ownership_type == 'OWNED':
                    owned += qty
                elif b.ownership_type == 'CONSIGNMENT':
                    cons += qty
            cache = (owned + cons, owned, cons)
            obj._prefetched_stock_totals = cache
        return cache

    def get_available_stock(self, obj):
        return self._stock_totals(obj)[0]

    def get_owned_stock(self, obj):
        return self._stock_totals(obj)[1]

    def get_consignment_stock(self, obj):
        return self._stock_totals(obj)[2]

    def get_is_low_stock(self, obj):
        return self._stock_totals(obj)[0] <= obj.min_stock_level


class ShopProductPriceSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source='shop.name', read_only=True)
    product_name = serializers.CharField(source='product.name', read_only=True)
    product_sku = serializers.CharField(source='product.sku', read_only=True)
    default_price = serializers.DecimalField(
        source='product.default_selling_price', max_digits=12, decimal_places=2, read_only=True
    )

    class Meta:
        model = ShopProductPrice
        fields = [
            'id', 'shop', 'shop_name', 'product', 'product_name', 'product_sku',
            'default_price', 'selling_price', 'notes', 'updated_at',
        ]


class CategoryViewSet(viewsets.ModelViewSet):
    queryset = Category.objects.all()
    serializer_class = CategorySerializer
    permission_classes = [IsAdminOrReadOnly]
    search_fields = ['name']
    pagination_class = None


class ProductViewSet(viewsets.ModelViewSet):
    queryset = Product.objects.select_related('category').prefetch_related('stock_batches').all()
    serializer_class = ProductSerializer
    permission_classes = [IsAdminOrReadOnly]
    search_fields = ['name', 'sku', 'description']
    filterset_fields = ['category', 'is_active', 'batch_tracking', 'expiry_tracking']

    def perform_create(self, serializer):
        product = serializer.save(created_by=self.request.user)
        log_audit(
            user=self.request.user, action='CREATE', entity_type='Product',
            entity_id=product.id, summary=f'Created product {product.name} ({product.sku})',
            new_data={'sku': product.sku, 'default_selling_price': str(product.default_selling_price)},
            request=self.request,
        )

    def perform_update(self, serializer):
        old_price = serializer.instance.default_selling_price
        product = serializer.save()
        log_audit(
            user=self.request.user, action='UPDATE', entity_type='Product',
            entity_id=product.id, summary=f'Updated product {product.name}',
            old_data={'default_selling_price': str(old_price)},
            new_data={'default_selling_price': str(product.default_selling_price)},
            request=self.request,
        )

    def destroy(self, request, *args, **kwargs):
        """Delete fully if never used; otherwise deactivate to keep history."""
        product = self.get_object()
        is_used = (
            product.stock_batches.exists()
            or product.order_items.exists()
            or product.wholesale_items.exists()
            or product.consignment_items.exists()
            or product.inventory_transactions.exists()
        )
        if is_used:
            product.is_active = False
            product.save(update_fields=['is_active', 'updated_at'])
            log_audit(
                user=request.user, action='UPDATE', entity_type='Product',
                entity_id=product.id, summary=f'Deactivated used product {product.name} (history kept)',
                request=request,
            )
            return Response({'action': 'deactivated', 'detail': f'{product.name} deactivated (history kept).'})
        name = product.name
        pid = product.id
        product.delete()
        log_audit(
            user=request.user, action='DELETE', entity_type='Product',
            entity_id=pid, summary=f'Deleted unused product {name}',
            request=request,
        )
        return Response({'action': 'deleted', 'detail': f'{name} deleted.'})

    @action(detail=False, methods=['get'], permission_classes=[permissions.IsAuthenticated])
    def price_for_shop(self, request):
        shop_id = request.query_params.get('shop_id')
        product_id = request.query_params.get('product_id')
        if not product_id:
            return Response({'detail': 'product_id is required.'}, status=status.HTTP_400_BAD_REQUEST)
        product = Product.objects.filter(pk=product_id).first()
        if not product:
            return Response({'detail': 'Product not found.'}, status=status.HTTP_404_NOT_FOUND)
        special = None
        if shop_id:
            special = ShopProductPrice.objects.filter(shop_id=shop_id, product=product).first()
        price = special.selling_price if special else product.default_selling_price
        return Response(
            {
                'product_id': product.id,
                'shop_id': int(shop_id) if shop_id else None,
                'default_price': float(product.default_selling_price),
                'applicable_price': float(price),
                'is_special_price': bool(special),
                'box_conversion_qty': product.box_conversion_qty,
                'base_unit': product.base_unit,
            }
        )

    @action(detail=False, methods=['get'], permission_classes=[permissions.IsAuthenticated])
    def sync_snapshot(self, request):
        products = (
            Product.objects.filter(is_active=True)
            .select_related('category')
            .annotate(avail=Coalesce(Sum('stock_batches__quantity_available'), 0))
        )
        special_prices = ShopProductPrice.objects.values('shop_id', 'product_id', 'selling_price')
        price_map = {}
        for sp in special_prices:
            price_map.setdefault(sp['shop_id'], {})[sp['product_id']] = float(sp['selling_price'])
        return Response(
            {
                'products': [
                    {
                        'id': p.id,
                        'name': p.name,
                        'sku': p.sku,
                        'category_name': p.category.name if p.category else '',
                        'default_selling_price': float(p.default_selling_price),
                        'base_unit': p.base_unit,
                        'box_conversion_qty': p.box_conversion_qty,
                        'available_stock': int(p.avail or 0),
                    }
                    for p in products
                ],
                'shop_prices': price_map,
            }
        )

    @action(detail=False, methods=['get'], permission_classes=[permissions.AllowAny], url_path='public-catalog')
    def public_catalog(self, request):
        """Read-only public catalog hook for future website integration (no cost/shop/ledger data)."""
        qs = (
            Product.objects.filter(is_active=True, show_in_catalog=True)
            .select_related('category')
            .annotate(avail=Coalesce(Sum('stock_batches__quantity_available'), 0))
            .order_by('name')
        )
        categories = list(
            Category.objects.filter(is_active=True).values('id', 'name').order_by('name')
        )
        items = [
            {
                'id': p.id,
                'name': p.name,
                'sku': p.sku,
                'category_id': p.category_id,
                'category_name': p.category.name if p.category else '',
                'description': p.catalog_description or p.description,
                'image_url': p.catalog_image_url,
                'selling_price': float(p.default_selling_price),
                'base_unit': p.base_unit,
                'box_conversion_qty': p.box_conversion_qty,
                'in_stock': int(p.avail or 0) > 0,
            }
            for p in qs
        ]
        return Response({'categories': categories, 'products': items})


class ShopProductPriceViewSet(viewsets.ModelViewSet):
    queryset = ShopProductPrice.objects.select_related('shop', 'product').all()
    serializer_class = ShopProductPriceSerializer
    permission_classes = [IsAdminOrReadOnly]
    filterset_fields = ['shop', 'product']
    search_fields = ['shop__name', 'product__name', 'product__sku']

    def create(self, request, *args, **kwargs):
        shop_id = request.data.get('shop')
        product_id = request.data.get('product')
        selling_price = request.data.get('selling_price')
        notes = request.data.get('notes', '')
        obj, created = ShopProductPrice.objects.update_or_create(
            shop_id=shop_id,
            product_id=product_id,
            defaults={'selling_price': Decimal(str(selling_price)), 'notes': notes, 'updated_by': request.user},
        )
        log_audit(
            user=request.user,
            action='CREATE' if created else 'UPDATE',
            entity_type='ShopProductPrice',
            entity_id=obj.id,
            summary=f'Set special price ₹{obj.selling_price} for shop#{shop_id} product#{product_id}',
            request=request,
        )
        return Response(
            ShopProductPriceSerializer(obj).data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )
