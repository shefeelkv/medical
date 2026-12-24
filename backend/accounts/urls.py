from django.urls import include, path
from rest_framework.routers import DefaultRouter
from rest_framework_simplejwt.views import TokenRefreshView

from .views import (
    ChangePasswordView,
    LoginView,
    LogoutView,
    MeView,
    NotificationClearView,
    NotificationDeleteView,
    NotificationListView,
    NotificationMarkReadView,
    PushSubscribeView,
    PushTestView,
    PushUnsubscribeView,
    PushVapidKeyView,
    RoleViewSet,
    UserViewSet,
)

router = DefaultRouter()
router.register('users', UserViewSet, basename='users')
router.register('roles', RoleViewSet, basename='roles')

urlpatterns = [
    path('login/', LoginView.as_view(), name='auth-login'),
    path('refresh/', TokenRefreshView.as_view(), name='auth-refresh'),
    path('logout/', LogoutView.as_view(), name='auth-logout'),
    path('me/', MeView.as_view(), name='auth-me'),
    path('change-password/', ChangePasswordView.as_view(), name='auth-change-password'),
    path('push/vapid-key/', PushVapidKeyView.as_view(), name='push-vapid-key'),
    path('push/subscribe/', PushSubscribeView.as_view(), name='push-subscribe'),
    path('push/unsubscribe/', PushUnsubscribeView.as_view(), name='push-unsubscribe'),
    path('push/test/', PushTestView.as_view(), name='push-test'),
    path('notifications/', NotificationListView.as_view(), name='notifications-list'),
    path('notifications/mark-read/', NotificationMarkReadView.as_view(), name='notifications-mark-read'),
    path('notifications/clear/', NotificationClearView.as_view(), name='notifications-clear'),
    path('notifications/<int:pk>/', NotificationDeleteView.as_view(), name='notifications-delete'),
    path('', include(router.urls)),
]
