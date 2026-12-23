from decimal import Decimal
from django.core.management.base import BaseCommand
from django.db import transaction

from products.models import Category, Product

# Exact MALABAR HERBALS catalog — NO dummy stock added (initial stock = 0).
# Selling prices are default rates and can be overridden per shop.
MALABAR_PRODUCTS = [
    (1, 'NEELAMARI 40gm', 'MH-01', Decimal('50.00'), 'packet', 'Herbal Powders'),
    (2, 'HENNA POWDER 40gm', 'MH-02', Decimal('40.00'), 'packet', 'Herbal Powders'),
    (3, 'PACHAMANJAL 50gm', 'MH-03', Decimal('50.00'), 'packet', 'Herbal Powders'),
    (4, 'KASTHURIMANJAL 50gm', 'MH-04', Decimal('40.00'), 'packet', 'Herbal Powders'),
    (5, 'MULTANI MITTI 40gm', 'MH-05', Decimal('30.00'), 'packet', 'Herbal Powders'),
    (6, 'CHEMBARATHI THALI POWDER 50gm', 'MH-06', Decimal('40.00'), 'packet', 'Herbal Powders'),
    (7, 'NELLIKA POWDER 50gm', 'MH-07', Decimal('30.00'), 'packet', 'Herbal Powders'),
    (8, 'CHERUPAYAR POWDER 50gm', 'MH-08', Decimal('30.00'), 'packet', 'Herbal Powders'),
    (9, 'ALOE VERA POWDER 50gm', 'MH-09', Decimal('40.00'), 'packet', 'Herbal Powders'),
    (10, 'NAALPAMARAM 50gm', 'MH-10', Decimal('30.00'), 'packet', 'Herbal Powders'),
    (11, 'MANJHATTI POWDER 50gm', 'MH-11', Decimal('40.00'), 'packet', 'Herbal Powders'),
    (12, 'LICORICE (ERATTI MADHURAM) 40gm', 'MH-12', Decimal('50.00'), 'packet', 'Herbal Powders'),
    (13, 'ROSEMARY LEAVES 25gm', 'MH-13', Decimal('50.00'), 'packet', 'Herbs & Seeds'),
    (14, 'CHIA SEED 180gm', 'MH-14', Decimal('120.00'), 'packet', 'Herbs & Seeds'),
    (15, 'RED SANDAL POWDER 25gm', 'MH-15', Decimal('50.00'), 'packet', 'Herbal Powders'),
    (16, 'BARLEY 75gm', 'MH-16', Decimal('60.00'), 'packet', 'Grains & Flours'),
    (17, 'ROSE WATER 200ml', 'MH-17', Decimal('60.00'), 'bottle', 'Hydrosols & Waters'),
    (18, 'ROSE WATER 100ml', 'MH-18', Decimal('40.00'), 'bottle', 'Hydrosols & Waters'),
    (19, 'RAGI POWDER 450gm', 'MH-19', Decimal('100.00'), 'packet', 'Grains & Flours'),
    (20, 'ROSEMARY WATER 100ml', 'MH-20', Decimal('180.00'), 'bottle', 'Hydrosols & Waters'),
    (21, 'ENDUPP 1kg', 'MH-21', Decimal('140.00'), 'packet', 'Salt & Essentials'),
    (22, 'ENDUPP 100gm', 'MH-22', Decimal('30.00'), 'packet', 'Salt & Essentials'),
    (23, 'CHUKK POWDER 40gm', 'MH-23', Decimal('50.00'), 'packet', 'Herbal Powders'),
    (24, 'KANJHUNNI POWDER 40gm', 'MH-24', Decimal('40.00'), 'packet', 'Herbal Powders'),
    (25, 'DRY INDIGO LEAF 50gm', 'MH-25', Decimal('50.00'), 'packet', 'Herbs & Seeds'),
    (26, 'BEETROOT POWDER 25gm', 'MH-26', Decimal('50.00'), 'packet', 'Herbal Powders'),
    (27, 'NEEM POWDER (ARYAVEPU) 50gm', 'MH-27', Decimal('30.00'), 'packet', 'Herbal Powders'),
    (28, 'ROSE PETALS POWDER 25gm', 'MH-28', Decimal('50.00'), 'packet', 'Herbal Powders'),
    (29, 'CHERUPAYAR POWDER 100gm', 'MH-29', Decimal('50.00'), 'packet', 'Herbal Powders'),
    (30, 'ALOE VERA GEL 60gm', 'MH-30', Decimal('120.00'), 'jar', 'Gels & Squash'),
    (31, 'PASSION FRUIT SQUASH 1250gm', 'MH-31', Decimal('300.00'), 'bottle', 'Gels & Squash'),
    (32, 'PASSION FRUIT SQUASH 620gm', 'MH-32', Decimal('170.00'), 'bottle', 'Gels & Squash'),
    (33, 'NAVARA 400gm', 'MH-33', Decimal('70.00'), 'packet', 'Grains & Flours'),
    (34, 'NAVARA 1kg', 'MH-34', Decimal('160.00'), 'packet', 'Grains & Flours'),
]


class Command(BaseCommand):
    help = 'Load the 34 real MALABAR HERBALS products with 0 stock (no dummy stock) and deactivate old demo SKUs.'

    @transaction.atomic
    def handle(self, *args, **options):
        # Hide/deactivate old demo AYU-* products without deleting history
        deactivated = Product.objects.filter(sku__startswith='AYU-', is_active=True).update(is_active=False)

        created_count = 0
        updated_count = 0
        for _no, name, sku, rate, base_unit, cat_name in MALABAR_PRODUCTS:
            cat, _ = Category.objects.get_or_create(name=cat_name)
            obj, created = Product.objects.update_or_create(
                sku=sku,
                defaults={
                    'name': name,
                    'category': cat,
                    'default_selling_price': rate,
                    'base_unit': base_unit,
                    'box_conversion_qty': 1,
                    'min_stock_level': 10,
                    'is_active': True,
                },
            )
            if created:
                created_count += 1
            else:
                updated_count += 1

        self.stdout.write(
            self.style.SUCCESS(
                f'MALABAR HERBALS loaded: {created_count} created, {updated_count} updated, '
                f'{deactivated} demo products hidden. Stock left at 0 (no dummy stock added).'
            )
        )
