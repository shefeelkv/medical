from django.contrib.auth.models import AbstractUser
from django.db import models


class Role(models.Model):
    ADMIN = 'ADMIN'
    SALES = 'SALES'
    DELIVERY = 'DELIVERY'

    ROLE_CHOICES = [
        (ADMIN, 'Admin'),
        (SALES, 'Sales Staff'),
        (DELIVERY, 'Delivery Staff'),
    ]

    code = models.CharField(max_length=20, unique=True, choices=ROLE_CHOICES)
    name = models.CharField(max_length=50)
    description = models.TextField(blank=True)

    class Meta:
        ordering = ['code']

    def __str__(self):
        return self.name


class User(AbstractUser):
    full_name = models.CharField(max_length=150, blank=True)
    phone = models.CharField(max_length=20, blank=True)
    roles = models.ManyToManyField(Role, related_name='users', blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['username']

    def __str__(self):
        return self.full_name or self.username

    @property
    def role_codes(self):
        return list(self.roles.values_list('code', flat=True))

    def has_role(self, role_code: str) -> bool:
        if self.is_superuser:
            return True
        return self.roles.filter(code=role_code).exists()

    def has_any_role(self, *role_codes: str) -> bool:
        if self.is_superuser:
            return True
        return self.roles.filter(code__in=role_codes).exists()


class PushSubscription(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='push_subscriptions')
    endpoint = models.URLField(max_length=500, unique=True)
    p256dh = models.CharField(max_length=255)
    auth = models.CharField(max_length=255)
    user_agent = models.CharField(max_length=255, blank=True)
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-updated_at']

    def __str__(self):
        return f'{self.user.username} ({self.endpoint[:40]})'


class Notification(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='notifications')
    title = models.CharField(max_length=160)
    body = models.CharField(max_length=400, blank=True)
    url = models.CharField(max_length=255, default='/')
    tag = models.CharField(max_length=80, blank=True)
    is_read = models.BooleanField(default=False, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.user.username}: {self.title}'
