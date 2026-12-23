from django.conf import settings
from django.db import models


class Route(models.Model):
    name = models.CharField(max_length=150, unique=True)
    code = models.CharField(max_length=30, unique=True)
    description = models.TextField(blank=True)
    assigned_sales_staff = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='assigned_routes',
    )
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='routes_created',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['name']

    def __str__(self):
        return self.name


class RouteShop(models.Model):
    route = models.ForeignKey(Route, on_delete=models.CASCADE, related_name='route_shops')
    shop = models.ForeignKey('shops.Shop', on_delete=models.CASCADE, related_name='route_assignments')
    visit_sequence = models.PositiveIntegerField(default=1)

    class Meta:
        ordering = ['visit_sequence', 'id']
        unique_together = ('route', 'shop')
        indexes = [
            models.Index(fields=['route', 'visit_sequence']),
        ]

    def __str__(self):
        return f'{self.route.name} #{self.visit_sequence} - {self.shop.name}'


class RouteVisit(models.Model):
    STATUS_CHOICES = [
        ('VISITED', 'Visited'),
        ('NOT_VISITED', 'Not Visited'),
    ]

    visit_date = models.DateField(db_index=True)
    route = models.ForeignKey(Route, on_delete=models.CASCADE, related_name='visits')
    shop = models.ForeignKey('shops.Shop', on_delete=models.CASCADE, related_name='route_visits')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='NOT_VISITED')
    visited_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='route_visits',
    )
    visited_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-visit_date', 'route', 'shop']
        unique_together = ('visit_date', 'route', 'shop')

    def __str__(self):
        return f'{self.visit_date} - {self.route.name} - {self.shop.name}: {self.status}'
