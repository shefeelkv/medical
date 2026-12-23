from datetime import timedelta
from decimal import Decimal
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone

from accounts.models import Role, User
from finance.models import LedgerEntry, Payment
from inventory.services import InventoryService
from products.models import Category, Product, ShopProductPrice
from purchases.models import Supplier
from routes.models import Route, RouteShop
from shops.models import Shop


class Command(BaseCommand):
    help = 'Seed roles, default admin/staff accounts, and optional Kerala Ayurvedic sample data for local dev/testing.'

    @transaction.atomic
    def handle(self, *args, **options):
        # Roles
        admin_role, _ = Role.objects.get_or_create(
            code='ADMIN', defaults={'name': 'Admin', 'description': 'Full administrative access'}
        )
        sales_role, _ = Role.objects.get_or_create(
            code='SALES', defaults={'name': 'Sales Staff', 'description': 'Routes, shops, orders, collections'}
        )
        delivery_role, _ = Role.objects.get_or_create(
            code='DELIVERY', defaults={'name': 'Delivery Staff', 'description': 'Deliveries and route visits'}
        )

        # Users
        admin_user, created = User.objects.get_or_create(
            username='admin',
            defaults={'full_name': 'Shamil (Admin)', 'phone': '9847000001', 'email': 'admin@vaidyaerp.local', 'is_staff': True, 'is_superuser': True},
        )
        if created:
            admin_user.set_password('admin123')
            admin_user.save()
        admin_user.roles.add(admin_role, sales_role, delivery_role)

        sales_user, created = User.objects.get_or_create(
            username='arun',
            defaults={'full_name': 'Arun Kumar (Sales)', 'phone': '9847000002', 'email': 'arun@vaidyaerp.local'},
        )
        if created:
            sales_user.set_password('sales123')
            sales_user.save()
        sales_user.roles.add(sales_role)

        delivery_user, created = User.objects.get_or_create(
            username='rafeeq',
            defaults={'full_name': 'Rafeeq (Delivery)', 'phone': '9847000003', 'email': 'rafeeq@vaidyaerp.local'},
        )
        if created:
            delivery_user.set_password('delivery123')
            delivery_user.save()
        delivery_user.roles.add(delivery_role)

        # Routes
        r1, _ = Route.objects.get_or_create(
            code='RT-EC',
            defaults={'name': 'Edappal → Changaramkulam', 'description': 'Primary morning route', 'assigned_sales_staff': sales_user, 'created_by': admin_user},
        )
        r2, _ = Route.objects.get_or_create(
            code='RT-PT',
            defaults={'name': 'Ponnani → Tirur', 'description': 'Coastal belt route', 'assigned_sales_staff': sales_user, 'created_by': admin_user},
        )

        # Shops
        shop_specs = [
            ('Kottakkal Arya Vaidya Kendra', 'Edappal', 'Radhakrishnan', '9847111001', r1, Decimal('1250.00')),
            ('Sree Dhanwanthari Stores', 'Changaramkulam', 'Murali Nair', '9847111002', r1, Decimal('0.00')),
            ('Malabar Herbals & Oils', 'Edappal', 'Faisal K', '9847111003', r1, Decimal('800.00')),
            ('Ponnani Ayurveda Pharmacy', 'Ponnani', 'Suresh Babu', '9847111004', r2, Decimal('2400.00')),
            ('Green Leaf Ayurvedic Mart', 'Tirur', 'Anitha Menon', '9847111005', r2, Decimal('0.00')),
        ]
        shops = []
        for idx, (name, place, owner, phone, route, opening) in enumerate(shop_specs, start=1):
            shop, s_created = Shop.objects.get_or_create(
                name=name,
                place=place,
                defaults={'owner_name': owner, 'phone': phone, 'route': route, 'opening_balance': opening, 'address': f'Main Road, {place}, Kerala', 'created_by': admin_user},
            )
            if s_created and opening > 0:
                LedgerEntry.objects.create(
                    shop=shop, entry_type='OPENING_BALANCE', entry_date=timezone.localdate(),
                    debit=opening, credit=Decimal('0.00'), description=f'Opening balance ({name})',
                    reference_type='Shop', reference_id=str(shop.id), created_by=admin_user,
                )
            RouteShop.objects.get_or_create(route=route, shop=shop, defaults={'visit_sequence': idx})
            shops.append(shop)

        # Categories & Products
        cat_oils, _ = Category.objects.get_or_create(name='Medicated Oils (Thailam)')
        cat_arishtam, _ = Category.objects.get_or_create(name='Arishtam & Asavam')
        cat_choornam, _ = Category.objects.get_or_create(name='Choornam & Powders')
        cat_lehyam, _ = Category.objects.get_or_create(name='Lehyam & Rasayanam')

        prod_specs = [
            ('Dhanwantharam Thailam 200ml', 'AYU-DT200', cat_oils, Decimal('140.00'), Decimal('98.00'), 'bottle', 12, 20, 120),
            ('Ksheerabala Thailam 200ml', 'AYU-KB200', cat_oils, Decimal('165.00'), Decimal('118.00'), 'bottle', 12, 15, 85),
            ('Dashamoolarishtam 450ml', 'AYU-DA450', cat_arishtam, Decimal('130.00'), Decimal('90.00'), 'bottle', 10, 25, 140),
            ('Ashwagandharishtam 450ml', 'AYU-AA450', cat_arishtam, Decimal('145.00'), Decimal('102.00'), 'bottle', 10, 20, 18),
            ('Triphala Choornam 100g', 'AYU-TC100', cat_choornam, Decimal('65.00'), Decimal('42.00'), 'packet', 20, 30, 160),
            ('Chyawanprash 500g', 'AYU-CP500', cat_lehyam, Decimal('240.00'), Decimal('175.00'), 'jar', 6, 15, 48),
        ]
        supplier, _ = Supplier.objects.get_or_create(
            name='Kerala Herbal Formulations Pvt Ltd',
            defaults={'contact_person': 'Vishnu Nambiar', 'phone': '04842345678', 'address': 'Thrissur, Kerala'},
        )
        today = timezone.localdate()
        products = []
        for idx, (name, sku, cat, sp, pp, unit, box_qty, min_lvl, stock_qty) in enumerate(prod_specs):
            p, p_created = Product.objects.get_or_create(
                sku=sku,
                defaults={
                    'name': name, 'category': cat, 'default_selling_price': sp,
                    'purchase_price': pp, 'base_unit': unit, 'box_conversion_qty': box_qty,
                    'min_stock_level': min_lvl, 'created_by': admin_user,
                },
            )
            if p_created:
                exp = today + timedelta(days=45 if idx == 3 else 240)
                InventoryService.add_stock(
                    product=p, batch_number=f'B2026-{idx+1:02d}', expiry_date=exp,
                    ownership_type='OWNED' if idx < 5 else 'CONSIGNMENT',
                    quantity=stock_qty, unit_cost=pp, transaction_type='OPENING',
                    supplier=supplier, notes='Initial seed batch', user=admin_user,
                )
            products.append(p)

        # Shop-specific special prices
        if shops and products:
            ShopProductPrice.objects.get_or_create(
                shop=shops[0], product=products[0],
                defaults={'selling_price': Decimal('132.00'), 'notes': 'Regular wholesale partner discount', 'updated_by': admin_user},
            )
            ShopProductPrice.objects.get_or_create(
                shop=shops[1], product=products[0],
                defaults={'selling_price': Decimal('135.00'), 'notes': 'Preferred shop rate', 'updated_by': admin_user},
            )

        self.stdout.write(self.style.SUCCESS('Seeded roles, users (admin/admin123, arun/sales123, rafeeq/delivery123), and sample Kerala data.'))
