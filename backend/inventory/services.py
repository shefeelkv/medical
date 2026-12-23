from decimal import Decimal
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import F, Sum

from .models import InventoryTransaction, StockBatch


class InsufficientStockError(ValidationError):
    pass


class InventoryService:
    """Atomic, transaction-safe inventory service with FEFO allocation."""

    @staticmethod
    @transaction.atomic
    def add_stock(
        *,
        product,
        batch_number: str,
        expiry_date=None,
        ownership_type: str = 'OWNED',
        quantity: int,
        unit_cost: Decimal = Decimal('0.00'),
        transaction_type: str = 'WHOLESALE_IN',
        supplier=None,
        consignment_item=None,
        reference_type: str = '',
        reference_id: str = '',
        notes: str = '',
        user=None,
    ) -> StockBatch:
        if quantity <= 0:
            raise ValidationError('Quantity must be greater than zero.')

        batch = (
            StockBatch.objects.select_for_update()
            .filter(
                product=product,
                batch_number=batch_number,
                expiry_date=expiry_date,
                ownership_type=ownership_type,
                supplier=supplier,
                consignment_item=consignment_item,
            )
            .first()
        )
        if batch:
            batch.quantity_available = batch.quantity_available + quantity
            if unit_cost and unit_cost > 0:
                batch.unit_cost = unit_cost
            batch.save(update_fields=['quantity_available', 'unit_cost', 'updated_at'])
        else:
            batch = StockBatch.objects.create(
                product=product,
                batch_number=batch_number,
                expiry_date=expiry_date,
                ownership_type=ownership_type,
                supplier=supplier,
                consignment_item=consignment_item,
                unit_cost=unit_cost or product.purchase_price,
                quantity_available=quantity,
            )

        InventoryTransaction.objects.create(
            product=product,
            batch=batch,
            ownership_type=ownership_type,
            transaction_type=transaction_type,
            quantity_change=quantity,
            balance_after=batch.quantity_available,
            unit_cost=batch.unit_cost,
            reference_type=reference_type,
            reference_id=str(reference_id),
            notes=notes,
            created_by=user,
        )
        return batch

    @staticmethod
    def get_available_qty(product, ownership_type: str | None = None) -> int:
        qs = StockBatch.objects.filter(product=product, quantity_available__gt=0)
        if ownership_type:
            qs = qs.filter(ownership_type=ownership_type)
        return qs.aggregate(total=Sum('quantity_available'))['total'] or 0

    @staticmethod
    def preview_fefo_allocation(product, required_qty: int, ownership_preference: str = 'ANY'):
        """Preview FEFO batches without modifying stock."""
        qs = StockBatch.objects.filter(product=product, quantity_available__gt=0)
        if ownership_preference in ('OWNED', 'CONSIGNMENT'):
            qs = qs.filter(ownership_type=ownership_preference)
        # Earliest expiry first; nulls last.
        batches = list(
            qs.order_by(F('expiry_date').asc(nulls_last=True), 'created_at', 'id')
        )
        allocations = []
        remaining = required_qty
        for b in batches:
            if remaining <= 0:
                break
            take = min(b.quantity_available, remaining)
            allocations.append(
                {
                    'batch_id': b.id,
                    'batch_number': b.batch_number,
                    'expiry_date': b.expiry_date.isoformat() if b.expiry_date else None,
                    'ownership_type': b.ownership_type,
                    'available': b.quantity_available,
                    'allocate': take,
                    'unit_cost': float(b.unit_cost),
                }
            )
            remaining -= take
        return {
            'allocations': allocations,
            'shortfall': max(0, remaining),
            'total_available': sum(b.quantity_available for b in batches),
        }

    @staticmethod
    @transaction.atomic
    def deduct_fefo(
        *,
        product,
        quantity: int,
        transaction_type: str = 'DELIVERY_OUT',
        reference_type: str = '',
        reference_id: str = '',
        notes: str = '',
        user=None,
        preferred_batch_id: int | None = None,
    ) -> list[tuple[StockBatch, int]]:
        """Atomically deduct stock using FEFO (First Expiry, First Out). Prevents negative stock."""
        if quantity <= 0:
            raise ValidationError('Quantity to deduct must be positive.')

        if preferred_batch_id:
            batches = list(
                StockBatch.objects.select_for_update()
                .filter(id=preferred_batch_id, product=product, quantity_available__gt=0)
            )
        else:
            batches = list(
                StockBatch.objects.select_for_update()
                .filter(product=product, quantity_available__gt=0)
                .order_by(F('expiry_date').asc(nulls_last=True), 'created_at', 'id')
            )

        total_available = sum(b.quantity_available for b in batches)
        if total_available < quantity:
            raise InsufficientStockError(
                f'Insufficient stock for {product.name}. Requested: {quantity} {product.base_unit}, '
                f'Available: {total_available} {product.base_unit}.'
            )

        deductions: list[tuple[StockBatch, int]] = []
        remaining = quantity
        for batch in batches:
            if remaining <= 0:
                break
            take = min(batch.quantity_available, remaining)
            batch.quantity_available -= take
            batch.save(update_fields=['quantity_available', 'updated_at'])

            InventoryTransaction.objects.create(
                product=product,
                batch=batch,
                ownership_type=batch.ownership_type,
                transaction_type=transaction_type,
                quantity_change=-take,
                balance_after=batch.quantity_available,
                unit_cost=batch.unit_cost,
                reference_type=reference_type,
                reference_id=str(reference_id),
                notes=notes,
                created_by=user,
            )

            # Update consignment sold quantity when consignment stock is delivered/sold
            if (
                batch.ownership_type == 'CONSIGNMENT'
                and batch.consignment_item_id
                and transaction_type in ('DELIVERY_OUT', 'SALE_OUT')
            ):
                ci = batch.consignment_item
                ci.sold_qty = ci.sold_qty + take
                ci.save(update_fields=['sold_qty'])

            deductions.append((batch, take))
            remaining -= take

        return deductions

    @staticmethod
    @transaction.atomic
    def adjust_batch(
        *,
        batch: StockBatch,
        quantity_change: int,
        transaction_type: str,
        notes: str = '',
        reference_type: str = 'ADJUSTMENT',
        reference_id: str = '',
        user=None,
    ) -> StockBatch:
        if quantity_change == 0:
            raise ValidationError('Adjustment quantity cannot be zero.')

        locked = StockBatch.objects.select_for_update().get(pk=batch.pk)
        new_qty = locked.quantity_available + quantity_change
        if new_qty < 0:
            raise InsufficientStockError(
                f'Adjustment would make stock negative ({new_qty}) for {locked.product.name} batch {locked.batch_number}.'
            )
        locked.quantity_available = new_qty
        locked.save(update_fields=['quantity_available', 'updated_at'])

        InventoryTransaction.objects.create(
            product=locked.product,
            batch=locked,
            ownership_type=locked.ownership_type,
            transaction_type=transaction_type,
            quantity_change=quantity_change,
            balance_after=new_qty,
            unit_cost=locked.unit_cost,
            reference_type=reference_type,
            reference_id=str(reference_id),
            notes=notes,
            created_by=user,
        )

        if locked.ownership_type == 'CONSIGNMENT' and locked.consignment_item_id and transaction_type == 'SUPPLIER_RETURN':
            ci = locked.consignment_item
            ci.returned_qty = ci.returned_qty + abs(quantity_change)
            ci.save(update_fields=['returned_qty'])

        return locked
