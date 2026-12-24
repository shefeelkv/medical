from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.serializers import TokenObtainPairSerializer
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenObtainPairView

from audit.utils import log_audit
from .models import Role, User
from .permissions import IsAdminRole
from .serializers import ProfileSerializer, RoleSerializer, UserSerializer


class CustomTokenObtainPairSerializer(TokenObtainPairSerializer):
    @classmethod
    def get_token(cls, user):
        token = super().get_token(user)
        codes = user.role_codes
        if user.is_superuser and 'ADMIN' not in codes:
            codes.append('ADMIN')
        token['username'] = user.username
        token['full_name'] = user.full_name or user.username
        token['roles'] = codes
        return token

    def validate(self, attrs):
        data = super().validate(attrs)
        data['user'] = ProfileSerializer(self.user).data
        return data


class LoginView(TokenObtainPairView):
    serializer_class = CustomTokenObtainPairSerializer
    throttle_scope = 'auth'

    def post(self, request, *args, **kwargs):
        response = super().post(request, *args, **kwargs)
        if response.status_code == 200:
            username = request.data.get('username', '')
            user = User.objects.filter(username=username).first()
            log_audit(
                user=user,
                action='LOGIN',
                entity_type='User',
                entity_id=user.id if user else username,
                summary=f'User {username} logged in',
                request=request,
            )
        return response


class LogoutView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        refresh_token = request.data.get('refresh')
        if refresh_token:
            try:
                token = RefreshToken(refresh_token)
                token.blacklist()
            except Exception:
                pass
        return Response({'detail': 'Logged out successfully.'}, status=status.HTTP_200_OK)


class MeView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        return Response(ProfileSerializer(request.user).data)

    def patch(self, request):
        serializer = ProfileSerializer(request.user, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)


class ChangePasswordView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        old_password = request.data.get('old_password', '')
        new_password = request.data.get('new_password', '')
        if not request.user.check_password(old_password):
            return Response({'detail': 'Current password is incorrect.'}, status=status.HTTP_400_BAD_REQUEST)
        if len(new_password) < 6:
            return Response({'detail': 'New password must be at least 6 characters.'}, status=status.HTTP_400_BAD_REQUEST)
        request.user.set_password(new_password)
        request.user.save(update_fields=['password'])
        log_audit(
            user=request.user,
            action='UPDATE',
            entity_type='User',
            entity_id=request.user.id,
            summary=f'User {request.user.username} changed password',
            request=request,
        )
        return Response({'detail': 'Password updated successfully.'})


class RoleViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = Role.objects.all()
    serializer_class = RoleSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None


class UserViewSet(viewsets.ModelViewSet):
    queryset = User.objects.prefetch_related('roles').all()
    serializer_class = UserSerializer
    permission_classes = [IsAdminRole]
    search_fields = ['username', 'full_name', 'phone', 'email']
    filterset_fields = ['is_active']

    def get_permissions(self):
        # Allow authenticated staff to list users for route/delivery dropdowns
        if self.action in ('list', 'staff_options'):
            return [permissions.IsAuthenticated()]
        return [IsAdminRole()]

    def perform_create(self, serializer):
        user = serializer.save()
        log_audit(
            user=self.request.user,
            action='CREATE',
            entity_type='User',
            entity_id=user.id,
            summary=f'Created user {user.username}',
            new_data={'username': user.username, 'roles': user.role_codes},
            request=self.request,
        )

    def perform_update(self, serializer):
        user = serializer.save()
        log_audit(
            user=self.request.user,
            action='UPDATE',
            entity_type='User',
            entity_id=user.id,
            summary=f'Updated user {user.username}',
            new_data={'username': user.username, 'roles': user.role_codes, 'is_active': user.is_active},
            request=self.request,
        )

    @action(detail=False, methods=['get'])
    def staff_options(self, request):
        role = request.query_params.get('role')
        qs = User.objects.filter(is_active=True).prefetch_related('roles')
        if role:
            qs = qs.filter(roles__code=role).distinct()
        return Response(
            [
                {'id': u.id, 'username': u.username, 'full_name': u.full_name or u.username, 'roles': u.role_codes}
                for u in qs
            ]
        )


class PushVapidKeyView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        from django.conf import settings
        from .push import is_push_configured
        return Response({
            'configured': is_push_configured(),
            'public_key': settings.VAPID_PUBLIC_KEY if is_push_configured() else '',
        })


class PushSubscribeView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        from .models import PushSubscription
        endpoint = (request.data.get('endpoint') or '').strip()
        keys = request.data.get('keys') or {}
        p256dh = (keys.get('p256dh') or request.data.get('p256dh') or '').strip()
        auth = (keys.get('auth') or request.data.get('auth') or '').strip()
        if not endpoint or not p256dh or not auth:
            return Response(
                {'detail': 'endpoint, p256dh, and auth are required.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        user_agent = (request.META.get('HTTP_USER_AGENT') or '')[:255]
        sub, _ = PushSubscription.objects.update_or_create(
            endpoint=endpoint,
            defaults={
                'user': request.user,
                'p256dh': p256dh,
                'auth': auth,
                'user_agent': user_agent,
                'is_active': True,
            },
        )
        return Response({'id': sub.id, 'subscribed': True}, status=status.HTTP_201_CREATED)


class PushUnsubscribeView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        from .models import PushSubscription
        endpoint = (request.data.get('endpoint') or '').strip()
        if endpoint:
            PushSubscription.objects.filter(user=request.user, endpoint=endpoint).update(is_active=False)
        else:
            PushSubscription.objects.filter(user=request.user).update(is_active=False)
        return Response({'subscribed': False})


class PushTestView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        from .push import is_push_configured, send_push_to_user
        if not is_push_configured():
            return Response(
                {'detail': 'Push notifications are not configured on the server yet (missing VAPID keys).'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        sent = send_push_to_user(
            request.user,
            title='MY SYNERGY',
            body='Test notification working! Alerts will appear here.',
            url='/more',
            tag='test-notification',
        )
        if sent == 0:
            return Response(
                {'detail': 'No active notification subscription found for this device. Enable notifications first.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({'sent': sent, 'detail': 'Test notification sent!'})


class NotificationListView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        from .models import Notification
        qs = Notification.objects.filter(user=request.user)
        unread_count = qs.filter(is_read=False).count()
        items = [
            {
                'id': n.id,
                'title': n.title,
                'body': n.body,
                'url': n.url,
                'tag': n.tag,
                'is_read': n.is_read,
                'created_at': n.created_at.isoformat(),
            }
            for n in qs[:50]
        ]
        return Response({'unread_count': unread_count, 'results': items})


class NotificationMarkReadView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        from .models import Notification
        notif_id = request.data.get('id')
        qs = Notification.objects.filter(user=request.user, is_read=False)
        if notif_id:
            qs = qs.filter(pk=notif_id)
        updated = qs.update(is_read=True)
        return Response({'updated': updated})


class NotificationDeleteView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def delete(self, request, pk):
        from .models import Notification
        deleted, _ = Notification.objects.filter(user=request.user, pk=pk).delete()
        return Response({'deleted': bool(deleted)})


class NotificationClearView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def delete(self, request):
        from .models import Notification
        deleted, _ = Notification.objects.filter(user=request.user).delete()
        return Response({'cleared': deleted})
