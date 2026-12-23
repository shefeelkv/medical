from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import InventoryTransactionViewSet, StockBatchViewSet

router = DefaultRouter()
router.register('batches', StockBatchViewSet, basename='stock-batches')
router.register('transactions', InventoryTransactionViewSet, basename='inventory-transactions')

urlpatterns = [path('', include(router.urls))]
