from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

from accounts.models import Notification, Role, User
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
    Notification,
    AuditLog,
    BackupRecord,
]

PRODUCT_MODELS = {Product, Category}


class Command(BaseCommand):
    help = 'Clear all business/test data while preserving User and Role accounts (and optionally Product/Category).'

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
        parser.add_argument(
            '--keep-products',
            action='store_true',
            help='Preserve Product and Category catalog while clearing all stock, shops, orders, and financial data.',
        )

    def _target_models(self, keep_products: bool):
        if not keep_products:
            return DELETE_ORDER
        return [m for m in DELETE_ORDER if m not in PRODUCT_MODELS]

    def _print_counts(self, title, keep_products: bool = False):
        self.stdout.write(f'--- {title} ---')
        for model in self._target_models(keep_products):
            count = model.objects.count()
            if count > 0 or title.startswith('Before'):
                self.stdout.write(f'  {model._meta.label}: {count}')
        if keep_products:
            self.stdout.write(f'  products.Product (preserved): {Product.objects.count()}')
            self.stdout.write(f'  products.Category (preserved): {Category.objects.count()}')
        self.stdout.write(f'  accounts.User (preserved): {User.objects.count()}')
        self.stdout.write(f'  accounts.Role (preserved): {Role.objects.count()}')

    def handle(self, *args, **options):
        keep_products = bool(options.get('keep_products'))

        if options['dry_run']:
            self._print_counts('Current counts (dry-run)', keep_products=keep_products)
            return

        if not options['confirm']:
            raise CommandError('Refusing to delete data without --confirm.')

        self._print_counts('Before reset', keep_products=keep_products)

        with transaction.atomic():
            # Break self-referencing PROTECT links on payment reversals first.
            Payment.objects.filter(reverses_payment__isnull=False).delete()
            for model in self._target_models(keep_products):
                if model is Payment:
                    Payment.objects.all().delete()
                else:
                    model.objects.all().delete()

        self._print_counts('After reset', keep_products=keep_products)
        msg = 'All test/business data cleared. '
        if keep_products:
            msg += 'Products, categories, users, and roles preserved (stock & P&L reset to 0).'
        else:
            msg += 'Users and roles preserved.'
        self.stdout.write(self.style.SUCCESS(msg))
