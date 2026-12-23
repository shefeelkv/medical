from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import RouteViewSet

router = DefaultRouter()
router.register('', RouteViewSet, basename='routes')

urlpatterns = [path('', include(router.urls))]
