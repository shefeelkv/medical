from decimal import Decimal
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Role, User
from deliveries.models import Delivery, DeliveryItem
from finance.models import Expense, SalesReturn, SalesReturnItem
from inventory.models import InventoryTransaction, StockBatch
from products.models import Product
from sales.models import Order, OrderItem
from shops.models import Shop


class ProfitLossViewTests(TestCase):
    def setUp(self):
        self.admin_role = Role.objects.create(code=Role.ADMIN, name='Admin')
        self.admin = User.objects.create_user(username='admin_pnl', password='Password@123', is_staff=True, is_superuser=True)
        self.admin.roles.add(self.admin_role)
        self.client = APIClient()
        self.client.force_authenticate(user=self.admin)

        self.shop = Shop.objects.create(name='Test Shop', place='Edappal')
        self.product = Product.objects.create(
            name='Neelamari', sku='NL-1', default_selling_price=Decimal('80.00'), purchase_price=Decimal('50.00')
        )
        self.batch = StockBatch.objects.create(
            product=self.product, batch_number='B1', unit_cost=Decimal('50.00'), quantity_available=100
        )
        self.today = timezone.localdate()

    def _create_delivery(self, qty=1, unit_price=Decimal('80.00'), unit_cost=Decimal('50.00')):
        order = Order.objects.create(
            order_number=f'ORD-{Order.objects.count() + 1}',
            shop=self.shop,
            order_date=self.today,
            status='DELIVERED',
        )
        oi = OrderItem.objects.create(
            order=order, product=self.product, ordered_qty=qty, unit_type='PIECE',
            base_quantity_ordered=qty, base_quantity_delivered=qty,
            unit_price=unit_price, line_total=unit_price * qty,
        )
        delivery = Delivery.objects.create(
            delivery_number=f'DEL-{Delivery.objects.count() + 1}',
            order=order, delivery_date=self.today, status='COMPLETED',
            total_delivered_amount=unit_price * qty,
        )
        DeliveryItem.objects.create(
            delivery=delivery, order_item=oi, batch=self.batch,
            delivered_base_qty=qty, unit_price_snapshot=unit_price,
            unit_cost_snapshot=unit_cost, line_total=unit_price * qty,
        )
        return order

    def test_normal_sale_and_expense(self):
        self._create_delivery(qty=2, unit_price=Decimal('80.00'), unit_cost=Decimal('50.00'))
        Expense.objects.create(category='FUEL', amount=Decimal('15.00'), expense_date=self.today)
        res = self.client.get('/api/reports/profit-loss/?period=today')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['delivered_sales'], 160.0)
        self.assertEqual(res.data['cost_of_goods'], 100.0)
        self.assertEqual(res.data['net_profit'], 45.0)

    def test_restocked_return_credits_cogs(self):
        order = self._create_delivery(qty=1, unit_price=Decimal('80.00'), unit_cost=Decimal('50.00'))
        sr = SalesReturn.objects.create(return_number='SRN-1', shop=self.shop, order=order, return_date=self.today, total_amount=Decimal('80.00'))
        SalesReturnItem.objects.create(
            sales_return=sr, product=self.product, batch=self.batch,
            base_quantity=1, unit_price=Decimal('80.00'), line_total=Decimal('80.00'), restock=True,
        )
        res = self.client.get('/api/reports/profit-loss/?period=today')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['delivered_sales'], 80.0)
        self.assertEqual(res.data['returns_total'], 80.0)
        self.assertEqual(res.data['cost_of_goods'], 0.0)
        self.assertEqual(res.data['damaged_stock'], 0.0)
        self.assertEqual(res.data['net_profit'], 0.0)

    def test_damaged_return_does_not_double_count_cost(self):
        order = self._create_delivery(qty=1, unit_price=Decimal('80.00'), unit_cost=Decimal('50.00'))
        sr = SalesReturn.objects.create(return_number='SRN-2', shop=self.shop, order=order, return_date=self.today, total_amount=Decimal('80.00'))
        SalesReturnItem.objects.create(
            sales_return=sr, product=self.product, batch=self.batch,
            base_quantity=1, unit_price=Decimal('80.00'), line_total=Decimal('80.00'), restock=False,
        )
        res = self.client.get('/api/reports/profit-loss/?period=today')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['cost_of_goods'], 0.0)
        self.assertEqual(res.data['damaged_stock'], 50.0)
        self.assertEqual(res.data['net_profit'], -50.0)

    def test_warehouse_damaged_stock_included(self):
        InventoryTransaction.objects.create(
            product=self.product, batch=self.batch, transaction_type='DAMAGED',
            quantity_change=-3, balance_after=97, unit_cost=Decimal('50.00'),
        )
        res = self.client.get('/api/reports/profit-loss/?period=today')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data['damaged_stock'], 150.0)
        self.assertEqual(res.data['net_profit'], -150.0)
