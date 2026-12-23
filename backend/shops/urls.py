from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import ShopViewSet

router = DefaultRouter()
router.register('', ShopViewSet, basename='shops')

urlpatterns = [path('', include(router.urls))]
