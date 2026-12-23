from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import ExpenseViewSet, LedgerEntryViewSet, PaymentViewSet, SalesReturnViewSet

router = DefaultRouter()
router.register('payments', PaymentViewSet, basename='payments')
router.register('ledger', LedgerEntryViewSet, basename='ledger')
router.register('returns', SalesReturnViewSet, basename='sales-returns')
router.register('expenses', ExpenseViewSet, basename='expenses')

urlpatterns = [path('', include(router.urls))]
