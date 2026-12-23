from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import (
    ConsignmentReceiptViewSet,
    ConsignmentSettlementViewSet,
    SupplierViewSet,
    WholesalePurchaseViewSet,
)

router = DefaultRouter()
router.register('suppliers', SupplierViewSet, basename='suppliers')
router.register('wholesale', WholesalePurchaseViewSet, basename='wholesale-purchases')
router.register('consignments', ConsignmentReceiptViewSet, basename='consignments')
router.register('settlements', ConsignmentSettlementViewSet, basename='consignment-settlements')

urlpatterns = [path('', include(router.urls))]
