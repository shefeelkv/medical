from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import CategoryViewSet, ProductViewSet, ShopProductPriceViewSet

router = DefaultRouter()
router.register('categories', CategoryViewSet, basename='categories')
router.register('shop-prices', ShopProductPriceViewSet, basename='shop-prices')
router.register('', ProductViewSet, basename='products')

urlpatterns = [path('', include(router.urls))]
