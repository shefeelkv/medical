from datetime import date, timedelta
from decimal import Decimal
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Role, User
from inventory.models import StockBatch
from inventory.services import InventoryService
from products.models import Product, ShopProductPrice
from purchases.models import ConsignmentReceipt, ConsignmentReceiptItem, Supplier
from routes.models import Route
from sales.models import Order
from shops.models import Shop


class CoreWorkflowTests(TestCase):
    def setUp(self):
        self.admin_role = Role.objects.create(code='ADMIN', name='Admin')
        self.sales_role = Role.objects.create(code='SALES', name='Sales')
        self.delivery_role = Role.objects.create(code='DELIVERY', name='Delivery')
        self.user = User.objects.create_user(username='tester', password='password123', full_name='Test Admin')
        self.user.roles.add(self.admin_role, self.sales_role, self.delivery_role)

        self.client = APIClient()
        res = self.client.post('/api/auth/login/', {'username': 'tester', 'password': 'password123'}, format='json')
        self.assertEqual(res.status_code, 200)
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {res.data['access']}")

        self.route = Route.objects.create(name='Edappal -> Changaramkulam', code='RT-1')
        self.shop = Shop.objects.create(
            name='Test Ayurveda Shop', place='Edappal', phone='9847000111', route=self.route
        )
        self.product = Product.objects.create(
            name='Dhanwantharam Thailam',
            sku='DT-001',
            default_selling_price=Decimal('100.00'),
            purchase_price=Decimal('70.00'),
            base_unit='bottle',
            box_conversion_qty=12,
            min_stock_level=10,
        )
        # Set shop-specific price = 95
        ShopProductPrice.objects.create(shop=self.shop, product=self.product, selling_price=Decimal('95.00'))

        self.supplier = Supplier.objects.create(name='Herbal Supplier')
        today = timezone.localdate()
        # Batch A expires sooner (FEFO should pick this first)
        InventoryService.add_stock(
            product=self.product, batch_number='BATCH-EARLY', expiry_date=today + timedelta(days=30),
            ownership_type='OWNED', quantity=10, unit_cost=Decimal('68.00'), transaction_type='WHOLESALE_IN',
            supplier=self.supplier, user=self.user,
        )
        # Batch B expires later (consignment)
        c = ConsignmentReceipt.objects.create(supplier=self.supplier, receipt_number='CG-01', received_date=today)
        self.ci = ConsignmentReceiptItem.objects.create(
            consignment=c, product=self.product, batch_number='BATCH-LATE',
            expiry_date=today + timedelta(days=180), received_qty=20, unit_cost=Decimal('72.00'),
        )
        InventoryService.add_stock(
            product=self.product, batch_number='BATCH-LATE', expiry_date=today + timedelta(days=180),
            ownership_type='CONSIGNMENT', quantity=20, unit_cost=Decimal('72.00'), transaction_type='CONSIGNMENT_IN',
            supplier=self.supplier, consignment_item=self.ci, user=self.user,
        )

    def test_box_conversion_shop_price_partial_delivery_fefo_and_ledger(self):
        # 1. Create order: 2 boxes (24) + 5 pieces = 29 base units at shop special price 95
        order_res = self.client.post(
            '/api/orders/',
            {
                'shop': self.shop.id,
                'route': self.route.id,
                'items': [
                    {'product': self.product.id, 'unit_type': 'BOX', 'ordered_qty': 2},
                    {'product': self.product.id, 'unit_type': 'PIECE', 'ordered_qty': 5},
                ],
            },
            format='json',
        )
        self.assertEqual(order_res.status_code, 201)
        order_data = order_res.data
        self.assertEqual(order_data['total_ordered_base'], 29)
        self.assertEqual(Decimal(str(order_data['total_amount'])), Decimal('2755.00'))  # 29 * 95

        # Update default price — historical order must NOT change
        self.product.default_selling_price = Decimal('150.00')
        self.product.save()
        order = Order.objects.get(pk=order_data['id'])
        self.assertEqual(order.items.first().unit_price, Decimal('95.00'))

        # Undelivered order must NOT increase shop credit balance
        self.assertEqual(self.shop.get_outstanding_balance(), Decimal('0.00'))

        # 2. Deliver 15 base units (partial): FEFO must drain BATCH-EARLY (10) + 5 from BATCH-LATE (consignment)
        oi_box = order.items.filter(unit_type='BOX').first()
        del_res = self.client.post(
            '/api/deliveries/',
            {'order': order.id, 'items': [{'order_item': oi_box.id, 'delivered_base_qty': 15}]},
            format='json',
        )
        self.assertEqual(del_res.status_code, 201)
        order.refresh_from_db()
        self.assertEqual(order.status, 'PARTIALLY_DELIVERED')

        early = StockBatch.objects.get(batch_number='BATCH-EARLY')
        late = StockBatch.objects.get(batch_number='BATCH-LATE')
        self.assertEqual(early.quantity_available, 0)
        self.assertEqual(late.quantity_available, 15)

        self.ci.refresh_from_db()
        self.assertEqual(self.ci.sold_qty, 5)
        self.assertEqual(self.ci.unsold_qty, 15)

        # Ledger debit must equal ONLY 15 * 95 = 1425.00
        self.assertEqual(self.shop.get_outstanding_balance(), Decimal('1425.00'))

        # 3. Record payment of 1000 -> balance = 425.00
        pay_res = self.client.post(
            '/api/finance/payments/',
            {'shop': self.shop.id, 'amount': '1000.00', 'payment_method': 'UPI', 'payment_date': str(date.today())},
            format='json',
        )
        self.assertEqual(pay_res.status_code, 201)
        self.assertEqual(self.shop.get_outstanding_balance(), Decimal('425.00'))

        # Deleting historical payment must be blocked
        del_pay = self.client.delete(f"/api/finance/payments/{pay_res.data['id']}/")
        self.assertEqual(del_pay.status_code, 405)

        # Reversing payment restores balance to 1425.00
        rev_res = self.client.post(
            f"/api/finance/payments/{pay_res.data['id']}/reverse/",
            {'reason': 'Wrong shop entered'},
            format='json',
        )
        self.assertEqual(rev_res.status_code, 201)
        self.assertEqual(self.shop.get_outstanding_balance(), Decimal('1425.00'))

    def test_negative_stock_prevented(self):
        # Total stock is 30; ordering 40 and delivering 40 must fail
        order_res = self.client.post(
            '/api/orders/',
            {
                'shop': self.shop.id,
                'items': [{'product': self.product.id, 'unit_type': 'PIECE', 'ordered_qty': 40}],
            },
            format='json',
        )
        oi_id = order_res.data['items'][0]['id']
        del_res = self.client.post(
            '/api/deliveries/',
            {'order': order_res.data['id'], 'items': [{'order_item': oi_id, 'delivered_base_qty': 40}]},
            format='json',
        )
        self.assertEqual(del_res.status_code, 400)
        self.assertIn('Insufficient stock', del_res.data['detail'])

    def test_offline_order_sync_idempotency(self):
        payload = {
            'orders': [
                {
                    'client_offline_id': 'off-unique-123',
                    'shop': self.shop.id,
                    'items': [{'product': self.product.id, 'unit_type': 'PIECE', 'ordered_qty': 2}],
                }
            ]
        }
        r1 = self.client.post('/api/orders/sync_offline/', payload, format='json')
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.data['results'][0]['status'], 'synced')

        r2 = self.client.post('/api/orders/sync_offline/', payload, format='json')
        self.assertEqual(r2.data['results'][0]['status'], 'duplicate')
        self.assertEqual(Order.objects.filter(client_offline_id='off-unique-123').count(), 1)

    def test_dashboard_and_reports(self):
        dash = self.client.get('/api/reports/dashboard/')
        self.assertEqual(dash.status_code, 200)
        self.assertIn('total_outstanding', dash.data)

        rep = self.client.get('/api/reports/stock/')
        self.assertEqual(rep.status_code, 200)
        self.assertEqual(rep.data['row_count'], 1)

    def test_quick_bill_full_order_flow_and_due_today(self):
        # 1. Shop has never been visited -> appears in Today due list
        due = self.client.get('/api/shops/due_today/')
        self.assertEqual(due.status_code, 200)
        self.assertTrue(any(s['id'] == self.shop.id for s in due.data))

        # 2. Quick add 1 box (12 bottles) to stock (total stock becomes 30 + 12 = 42)
        qa = self.client.post(
            '/api/inventory/batches/quick_add/',
            {'product': self.product.id, 'unit_type': 'BOX', 'quantity': 1},
            format='json',
        )
        self.assertEqual(qa.status_code, 201)
        self.assertEqual(qa.data['added_base_qty'], 12)
        self.assertEqual(qa.data['new_stock'], 42)

        # 3. Single-screen quick bill:
        #    - 1 box (12) DELIVERED -> 12 * 95 = 1140.00
        #    - 5 pieces NOT delivered -> MUST NOT add to balance!
        #    - Payment received: 500.00
        #    -> New balance MUST be 0 + 1140 - 500 = 640.00
        bill_res = self.client.post(
            f'/api/shops/{self.shop.id}/quick_bill/',
            {
                'items': [
                    {'product': self.product.id, 'unit_type': 'BOX', 'ordered_qty': 1, 'deliver_now': True},
                    {'product': self.product.id, 'unit_type': 'PIECE', 'ordered_qty': 5, 'deliver_now': False},
                ],
                'amount_received': 500,
                'payment_method': 'UPI',
            },
            format='json',
        )
        self.assertEqual(bill_res.status_code, 201)
        bill = bill_res.data
        self.assertEqual(bill['old_balance'], 0.0)
        self.assertEqual(bill['delivered_total'], 1140.0)
        self.assertEqual(len(bill['delivered_items']), 1)
        self.assertEqual(len(bill['pending_items']), 1)
        self.assertEqual(bill['amount_received'], 500.0)
        self.assertEqual(bill['new_balance'], 640.0)

        # Confirm ledger balance matches
        self.shop.refresh_from_db()
        self.assertEqual(self.shop.get_outstanding_balance(), Decimal('640.00'))

        # After today's visit, shop is no longer due today
        due_after = self.client.get('/api/shops/due_today/')
        self.assertFalse(any(s['id'] == self.shop.id for s in due_after.data))

        # Summary format for Today screen (route order + visited progress)
        summary = self.client.get('/api/shops/due_today/?view=summary')
        self.assertEqual(summary.status_code, 200)
        self.assertEqual(summary.data['visited_today'], 1)
        self.assertEqual(summary.data['total_shops'], 1)

        # PDF bill generation works
        pdf = self.client.post(f'/api/shops/{self.shop.id}/bill_pdf/', bill, format='json')
        self.assertEqual(pdf.status_code, 200)
        self.assertEqual(pdf['Content-Type'], 'application/pdf')

    def test_create_edit_cancel_order_reverses_stock_balance_and_profit(self):
        # Record baseline values (early=10@68, late=20@72 -> total=30)
        base_stock = InventoryService.get_available_qty(self.product)
        self.assertEqual(base_stock, 30)
        base_bal = self.shop.get_outstanding_balance()
        self.assertEqual(base_bal, Decimal('0.00'))
        base_pnl = self.client.get('/api/reports/profit-loss/?period=today').data
        self.assertEqual(base_pnl['net_profit'], 0.0)

        # 1. CREATE order & deliver 10 units (at shop special price 95, cost 68 from early batch)
        bill_res = self.client.post(
            f'/api/shops/{self.shop.id}/quick_bill/',
            {
                'items': [{'product': self.product.id, 'unit_type': 'PIECE', 'ordered_qty': 10, 'delivered_qty': 10}],
                'amount_received': 0,
            },
            format='json',
        )
        self.assertEqual(bill_res.status_code, 201)
        order = Order.objects.get(order_number=bill_res.data['order_number'])
        self.assertEqual(InventoryService.get_available_qty(self.product), 20)
        self.assertEqual(self.shop.get_outstanding_balance(), Decimal('950.00'))
        pnl_after_create = self.client.get('/api/reports/profit-loss/?period=today').data
        self.assertEqual(pnl_after_create['delivered_sales'], 950.0)
        self.assertEqual(pnl_after_create['cost_of_goods'], 680.0)
        self.assertEqual(pnl_after_create['net_profit'], 270.0)

        # 2. EDIT order to 5 units delivered (reverses 10, applies 5 -> balance=475, stock=25, profit=135)
        edit_res = self.client.post(
            f'/api/orders/{order.id}/edit_order/',
            {
                'reason': 'Shop changed qty to 5',
                'items': [{'product': self.product.id, 'unit_type': 'PIECE', 'ordered_qty': 5, 'delivered_qty': 5}],
            },
            format='json',
        )
        self.assertEqual(edit_res.status_code, 200)
        self.assertEqual(InventoryService.get_available_qty(self.product), 25)
        self.assertEqual(self.shop.get_outstanding_balance(), Decimal('475.00'))
        pnl_after_edit = self.client.get('/api/reports/profit-loss/?period=today').data
        self.assertEqual(pnl_after_edit['delivered_sales'], 475.0)
        self.assertEqual(pnl_after_edit['cost_of_goods'], 340.0)
        self.assertEqual(pnl_after_edit['net_profit'], 135.0)

        # 3. CANCEL order (reverses remaining 5 -> stock=30, balance=0, profit=0)
        cancel_res = self.client.post(
            f'/api/orders/{order.id}/cancel/',
            {'reason': 'Customer cancelled'},
            format='json',
        )
        self.assertEqual(cancel_res.status_code, 200)
        self.assertEqual(InventoryService.get_available_qty(self.product), base_stock)
        self.assertEqual(self.shop.get_outstanding_balance(), base_bal)
        pnl_after_cancel = self.client.get('/api/reports/profit-loss/?period=today').data
        self.assertEqual(pnl_after_cancel['delivered_sales'], 0.0)
        self.assertEqual(pnl_after_cancel['cost_of_goods'], 0.0)
        self.assertEqual(pnl_after_cancel['net_profit'], 0.0)

        # Order number is preserved and marked CANCELLED (never reused)
        order.refresh_from_db()
        self.assertEqual(order.status, 'CANCELLED')

        # 4. Also verify stock date_summary & day_close endpoints respond 200
        ds = self.client.get('/api/inventory/batches/date_summary/')
        self.assertEqual(ds.status_code, 200)
        dc = self.client.get('/api/reports/day-close/')
        self.assertEqual(dc.status_code, 200)
