from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import AuditLogViewSet, BackupViewSet, SystemConfigView

router = DefaultRouter()
router.register('logs', AuditLogViewSet, basename='audit-logs')
router.register('backups', BackupViewSet, basename='backups')

urlpatterns = [
    path('config/', SystemConfigView.as_view(), name='system-config'),
    path('', include(router.urls)),
]
