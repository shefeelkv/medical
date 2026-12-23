import os

from django.core.management.base import BaseCommand
from django.db import transaction

from accounts.models import Role, User


class Command(BaseCommand):
    help = (
        'Idempotently create default roles and an admin superuser from '
        'ADMIN_USERNAME and ADMIN_PASSWORD environment variables.'
    )

    @transaction.atomic
    def handle(self, *args, **options):
        admin_role, _ = Role.objects.get_or_create(
            code=Role.ADMIN,
            defaults={'name': 'Admin', 'description': 'Full administrative access'},
        )
        sales_role, _ = Role.objects.get_or_create(
            code=Role.SALES,
            defaults={'name': 'Sales Staff', 'description': 'Routes, shops, orders, collections'},
        )
        delivery_role, _ = Role.objects.get_or_create(
            code=Role.DELIVERY,
            defaults={'name': 'Delivery Staff', 'description': 'Deliveries and route visits'},
        )

        username = os.getenv('ADMIN_USERNAME', '').strip()
        password = os.getenv('ADMIN_PASSWORD', '')
        email = os.getenv('ADMIN_EMAIL', '').strip()
        full_name = os.getenv('ADMIN_FULL_NAME', '').strip() or 'Admin'

        if not username or not password:
            self.stdout.write(
                self.style.WARNING(
                    'Roles ensured. Skipping admin user creation because '
                    'ADMIN_USERNAME or ADMIN_PASSWORD is not set.'
                )
            )
            return

        user, created = User.objects.get_or_create(
            username=username,
            defaults={
                'email': email,
                'full_name': full_name,
                'is_staff': True,
                'is_superuser': True,
                'is_active': True,
            },
        )
        if created:
            user.set_password(password)
            user.save()
            self.stdout.write(self.style.SUCCESS(f'Created admin user "{username}".'))
        else:
            changed = False
            if not user.is_staff:
                user.is_staff = True
                changed = True
            if not user.is_superuser:
                user.is_superuser = True
                changed = True
            if not user.is_active:
                user.is_active = True
                changed = True
            if changed:
                user.save(update_fields=['is_staff', 'is_superuser', 'is_active'])
            self.stdout.write(
                self.style.NOTICE(
                    f'User "{username}" already exists; keeping existing password unchanged.'
                )
            )

        user.roles.add(admin_role, sales_role, delivery_role)
        self.stdout.write(self.style.SUCCESS('Roles and admin access ensured.'))
