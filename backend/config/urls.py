from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path


def health_check(_request):
    return JsonResponse({'status': 'ok', 'service': 'ayurvedic-distribution-erp'})


urlpatterns = [
    path('', health_check, name='root-health-check'),
    path('admin/', admin.site.urls),
    path('api/health/', health_check, name='health-check'),
    path('api/auth/', include('accounts.urls')),
    path('api/audit/', include('audit.urls')),
    path('api/routes/', include('routes.urls')),
    path('api/shops/', include('shops.urls')),
    path('api/products/', include('products.urls')),
    path('api/purchases/', include('purchases.urls')),
    path('api/inventory/', include('inventory.urls')),
    path('api/orders/', include('sales.urls')),
    path('api/deliveries/', include('deliveries.urls')),
    path('api/finance/', include('finance.urls')),
    path('api/reports/', include('reports.urls')),
]
