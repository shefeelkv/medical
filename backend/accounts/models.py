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
