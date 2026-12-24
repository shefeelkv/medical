from django.db import transaction
from django.utils import timezone
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from accounts.permissions import IsAdminOrReadOnly
from audit.utils import log_audit
from shops.models import Shop
from .models import Route, RouteShop, RouteVisit


class RouteShopSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source='shop.name', read_only=True)
    shop_place = serializers.CharField(source='shop.place', read_only=True)
    shop_phone = serializers.CharField(source='shop.phone', read_only=True)
    outstanding_balance = serializers.SerializerMethodField()
    last_visit_date = serializers.DateField(source='shop.last_visit_date', read_only=True)
    visit_status = serializers.SerializerMethodField()

    class Meta:
        model = RouteShop
        fields = [
            'id', 'shop', 'shop_name', 'shop_place', 'shop_phone',
            'visit_sequence', 'outstanding_balance', 'last_visit_date', 'visit_status',
        ]

    def get_outstanding_balance(self, obj):
        return float(obj.shop.get_outstanding_balance())

    def get_visit_status(self, obj):
        visit_date = self.context.get('visit_date')
        if not visit_date:
            return None
        v = RouteVisit.objects.filter(route=obj.route, shop=obj.shop, visit_date=visit_date).first()
        return v.status if v else 'NOT_VISITED'


class RouteSerializer(serializers.ModelSerializer):
    assigned_sales_staff_name = serializers.SerializerMethodField()
    shop_count = serializers.SerializerMethodField()
    route_shops = serializers.SerializerMethodField()

    class Meta:
        model = Route
        fields = [
            'id', 'name', 'code', 'description', 'assigned_sales_staff',
            'assigned_sales_staff_name', 'is_active', 'shop_count',
            'route_shops', 'created_at', 'updated_at',
        ]

    def get_assigned_sales_staff_name(self, obj):
        if not obj.assigned_sales_staff:
            return ''
        return obj.assigned_sales_staff.full_name or obj.assigned_sales_staff.username

    def get_shop_count(self, obj):
        return obj.route_shops.count()

    def get_route_shops(self, obj):
        if not self.context.get('include_shops'):
            return []
        qs = obj.route_shops.select_related('shop').all().order_by('visit_sequence', 'id')
        return RouteShopSerializer(qs, many=True, context=self.context).data


class RouteVisitSerializer(serializers.ModelSerializer):
    shop_name = serializers.CharField(source='shop.name', read_only=True)
    route_name = serializers.CharField(source='route.name', read_only=True)
    visited_by_name = serializers.SerializerMethodField()

    class Meta:
        model = RouteVisit
        fields = [
            'id', 'visit_date', 'route', 'route_name', 'shop', 'shop_name',
            'status', 'visited_by', 'visited_by_name', 'visited_at', 'notes',
        ]

    def get_visited_by_name(self, obj):
        if not obj.visited_by:
            return ''
        return obj.visited_by.full_name or obj.visited_by.username


class RouteViewSet(viewsets.ModelViewSet):
    queryset = Route.objects.select_related('assigned_sales_staff').all()
    serializer_class = RouteSerializer
    permission_classes = [IsAdminOrReadOnly]
    search_fields = ['name', 'code', 'description']
    filterset_fields = ['is_active', 'assigned_sales_staff']

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx['include_shops'] = self.action in ('retrieve', 'list') and self.request.query_params.get('include_shops') == '1' or self.action == 'retrieve'
        visit_date = self.request.query_params.get('visit_date')
        ctx['visit_date'] = visit_date or timezone.localdate().isoformat()
        return ctx

    def perform_create(self, serializer):
        route = serializer.save(created_by=self.request.user)
        log_audit(
            user=self.request.user, action='CREATE', entity_type='Route',
            entity_id=route.id, summary=f'Created route {route.name}', request=self.request,
        )

    def perform_update(self, serializer):
        route = serializer.save()
        log_audit(
            user=self.request.user, action='UPDATE', entity_type='Route',
            entity_id=route.id, summary=f'Updated route {route.name}', request=self.request,
        )

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def add_shop(self, request, pk=None):
        if not request.user.has_any_role('ADMIN', 'SALES'):
            return Response({'detail': 'Permission denied.'}, status=status.HTTP_403_FORBIDDEN)
        route = self.get_object()
        shop_id = request.data.get('shop_id')
        shop = Shop.objects.filter(pk=shop_id).first()
        if not shop:
            return Response({'detail': 'Shop not found.'}, status=status.HTTP_404_NOT_FOUND)
        max_seq = route.route_shops.count()
        rs, created = RouteShop.objects.get_or_create(
            route=route, shop=shop, defaults={'visit_sequence': max_seq + 1}
        )
        if not shop.route_id:
            shop.route = route
            shop.save(update_fields=['route'])
        return Response(RouteShopSerializer(rs).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def remove_shop(self, request, pk=None):
        if not request.user.has_any_role('ADMIN', 'SALES'):
            return Response({'detail': 'Permission denied.'}, status=status.HTTP_403_FORBIDDEN)
        route = self.get_object()
        shop_id = request.data.get('shop_id')
        RouteShop.objects.filter(route=route, shop_id=shop_id).delete()
        # Resequence remaining shops
        for idx, rs in enumerate(route.route_shops.order_by('visit_sequence', 'id'), start=1):
            if rs.visit_sequence != idx:
                rs.visit_sequence = idx
                rs.save(update_fields=['visit_sequence'])
        return Response({'detail': 'Shop removed from route.'})

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def reorder_shops(self, request, pk=None):
        if not request.user.has_any_role('ADMIN', 'SALES'):
            return Response({'detail': 'Permission denied.'}, status=status.HTTP_403_FORBIDDEN)
        route = self.get_object()
        shop_ids = request.data.get('shop_ids', [])
        if not isinstance(shop_ids, list):
            return Response({'detail': 'shop_ids must be a list.'}, status=status.HTTP_400_BAD_REQUEST)
        with transaction.atomic():
            for idx, sid in enumerate(shop_ids, start=1):
                RouteShop.objects.filter(route=route, shop_id=sid).update(visit_sequence=idx)
        qs = route.route_shops.select_related('shop').order_by('visit_sequence', 'id')
        return Response(RouteShopSerializer(qs, many=True).data)

    @action(detail=True, methods=['post'], permission_classes=[permissions.IsAuthenticated])
    def mark_visit(self, request, pk=None):
        route = self.get_object()
        shop_id = request.data.get('shop_id')
        visit_date = request.data.get('visit_date') or timezone.localdate().isoformat()
        new_status = request.data.get('status', 'VISITED')
        notes = request.data.get('notes', '')
        shop = Shop.objects.filter(pk=shop_id).first()
        if not shop:
            return Response({'detail': 'Shop not found.'}, status=status.HTTP_404_NOT_FOUND)
        visit, _ = RouteVisit.objects.update_or_create(
            visit_date=visit_date,
            route=route,
            shop=shop,
            defaults={
                'status': new_status,
                'visited_by': request.user,
                'visited_at': timezone.now() if new_status == 'VISITED' else None,
                'notes': notes,
            },
        )
        if new_status == 'VISITED':
            from datetime import date as _date
            v_date = visit_date if isinstance(visit_date, _date) else _date.fromisoformat(str(visit_date))
            update_fields = ['last_visit_date', 'updated_at']
            if not shop.last_visit_date or v_date >= shop.last_visit_date:
                shop.last_visit_date = v_date
            if shop.next_visit_date and shop.next_visit_date <= v_date:
                shop.next_visit_date = None
                update_fields.append('next_visit_date')
            shop.save(update_fields=update_fields)
        return Response(RouteVisitSerializer(visit).data)
