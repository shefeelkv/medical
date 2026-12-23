from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from accounts.models import Role, User
from audit.models import AuditLog, BackupRecord
from deliveries.models import Delivery, DeliveryItem
from finance.models import Expense, LedgerEntry, Payment, SalesReturn, SalesReturnItem
from inventory.models import InventoryTransaction, StockBatch
from products.models import Category, Product, ShopProductPrice
from purchases.models import (
    ConsignmentReceipt,
    ConsignmentReceiptItem,
    ConsignmentSettlement,
    Supplier,
    WholesalePurchase,
    WholesalePurchaseItem,
)
from routes.models import Route, RouteShop, RouteVisit
from sales.models import Order, OrderItem
from shops.models import Shop


DELETE_ORDER = [
    DeliveryItem,
    Delivery,
    SalesReturnItem,
    SalesReturn,
    Payment,
    LedgerEntry,
    Expense,
    OrderItem,
    Order,
    InventoryTransaction,
    ConsignmentSettlement,
    ConsignmentReceiptItem,
    ConsignmentReceipt,
    WholesalePurchaseItem,
    WholesalePurchase,
    StockBatch,
    ShopProductPrice,
    Product,
    Category,
    Supplier,
    RouteVisit,
    RouteShop,
    Shop,
    Route,
    AuditLog,
    BackupRecord,
]


class Command(BaseCommand):
    help = 'Clear all business/test data while preserving User and Role accounts.'

    def add_arguments(self, parser):
        parser.add_argument(
            '--confirm',
            action='store_true',
            help='Required flag to actually delete business/test data.',
        )
        parser.add_argument(
            '--dry-run',
            action='store_true',
            help='Only print current row counts without deleting anything.',
        )

    def _print_counts(self, title):
        self.stdout.write(f'--- {title} ---')
        for model in DELETE_ORDER:
            count = model.objects.count()
            if count > 0 or title.startswith('Before'):
                self.stdout.write(f'  {model._meta.label}: {count}')
        self.stdout.write(f'  accounts.User (preserved): {User.objects.count()}')
        self.stdout.write(f'  accounts.Role (preserved): {Role.objects.count()}')

    def handle(self, *args, **options):
        if options['dry_run']:
            self._print_counts('Current counts (dry-run)')
            return

        if not options['confirm']:
            raise CommandError('Refusing to delete data without --confirm.')

        self._print_counts('Before reset')

        with transaction.atomic():
            # Break self-referencing PROTECT links on payment reversals first.
            Payment.objects.filter(reverses_payment__isnull=False).delete()
            for model in DELETE_ORDER:
                if model is Payment:
                    Payment.objects.all().delete()
                else:
                    model.objects.all().delete()

        self._print_counts('After reset')
        self.stdout.write(
            self.style.SUCCESS('All test/business data cleared. Users and roles preserved.')
        )
