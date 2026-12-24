import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Truck, CheckCircle2 } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { readCache, writeCache } from '../lib/swrCache';
import { useToast } from '../context/ToastContext';
import { formatCurrency, formatDate, todayISO } from '../lib/format';
import { Badge, EmptyState, Modal, PageHeader } from '../components/UI';

export default function DeliveriesPage() {
  const [searchParams] = useSearchParams();
  const { notify } = useToast();
  const [pendingOrders, setPendingOrders] = useState(() => readCache('deliveries_pending') || []);
  const [deliveries, setDeliveries] = useState(() => readCache('deliveries_recent') || []);
  const [activeOrder, setActiveOrder] = useState(null);
  const [qtyMap, setQtyMap] = useState({});
  const [deliveryDate, setDeliveryDate] = useState(todayISO());
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = async () => {
    const [oRes, dRes] = await Promise.all([
      api.get('/orders/?pending=1&page_size=100'),
      api.get('/deliveries/?page_size=50'),
    ]);
    const orders = (oRes.data.results || oRes.data).filter(
      (o) =>
        ['CONFIRMED', 'PENDING_DELIVERY', 'PARTIALLY_DELIVERED'].includes(o.status) &&
        (o.total_pending_base || 0) > 0
    );
    const delList = dRes.data.results || dRes.data;
    setPendingOrders(orders);
    setDeliveries(delList);
    writeCache('deliveries_pending', orders);
    writeCache('deliveries_recent', delList);

    const paramOrder = searchParams.get('order');
    if (paramOrder) {
      const found = orders.find((x) => String(x.id) === String(paramOrder));
      if (found) openDeliverModal(found);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const openDeliverModal = (order) => {
    setActiveOrder(order);
    const initial = {};
    for (const item of order.items || []) {
      initial[item.id] = item.base_quantity_pending;
    }
    setQtyMap(initial);
    setNotes('');
  };

  const handleDeliver = async (e) => {
    e.preventDefault();
    if (!activeOrder) return;
    setSubmitting(true);
    try {
      const items = Object.entries(qtyMap)
        .filter(([, q]) => Number(q) > 0)
        .map(([oiId, q]) => ({ order_item: Number(oiId), delivered_base_qty: Number(q) }));
      const { data } = await api.post('/deliveries/', {
        order: activeOrder.id,
        delivery_date: deliveryDate,
        notes,
        items,
      });
      notify(`Delivery ${data.delivery_number} recorded (${formatCurrency(data.total_delivered_amount)})`);
      setActiveOrder(null);
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Deliveries"
        subtitle="Full & partial delivery with automatic FEFO stock deduction — only delivered qty hits shop ledger"
      />

      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-slate-900">Pending Deliveries ({pendingOrders.length})</h3>
        {!pendingOrders.length ? (
          <EmptyState icon={CheckCircle2} title="All caught up!" description="No pending or partial deliveries right now." />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {pendingOrders.map((o) => (
              <div key={o.id} className="card flex flex-col justify-between p-4">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-slate-900">{o.shop_name}</p>
                      <p className="text-xs text-slate-500">{o.order_number} · {formatDate(o.order_date)}</p>
                    </div>
                    <Badge label={o.status} />
                  </div>
                  <div className="mt-3 space-y-1 text-xs text-slate-600">
                    {(o.items || []).map((i) => (
                      <div key={i.id} className="flex justify-between">
                        <span className="truncate pr-2">{i.product_name}</span>
                        <span className="shrink-0 font-medium text-slate-800">
                          {i.base_quantity_pending} {i.base_unit} pending
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                  <span className="text-sm font-bold text-slate-900">{formatCurrency(o.total_amount)}</span>
                  <button onClick={() => openDeliverModal(o)} className="btn-primary px-3 py-1.5 text-xs">
                    <Truck className="h-3.5 w-3.5" /> Record Delivery
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card overflow-hidden">
        <div className="border-b border-slate-100 px-5 py-4">
          <h3 className="text-sm font-semibold text-slate-900">Recent Delivery Records</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Delivery #</th>
                <th className="px-4 py-3">Order #</th>
                <th className="px-4 py-3">Shop</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Delivered By</th>
                <th className="px-4 py-3 text-right">Delivered Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {deliveries.map((d) => (
                <tr key={d.id}>
                  <td className="px-4 py-3 font-semibold text-brand-700">{d.delivery_number}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{d.order_number}</td>
                  <td className="px-4 py-3 font-medium text-slate-900">{d.shop_name}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{formatDate(d.delivery_date)}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">{d.delivered_by_name || '—'}</td>
                  <td className="px-4 py-3 text-right font-semibold text-emerald-700">{formatCurrency(d.total_delivered_amount)}</td>
                </tr>
              ))}
              {!deliveries.length && (
                <tr><td colSpan={6} className="py-8 text-center text-xs text-slate-400">No deliveries recorded yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={Boolean(activeOrder)}
        onClose={() => setActiveOrder(null)}
        title={`Deliver ${activeOrder?.order_number || ''}`}
        subtitle={`Shop: ${activeOrder?.shop_name || ''} · Enter partial or full quantities in base units`}
        wide
      >
        <form onSubmit={handleDeliver} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="label">Delivery Date</label>
              <input type="date" className="input" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
            </div>
            <div>
              <label className="label">Delivery Notes</label>
              <input className="input" placeholder="Optional note..." value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>

          <div className="space-y-2.5">
            {(activeOrder?.items || []).filter((i) => i.base_quantity_pending > 0).map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">{item.product_name}</p>
                  <p className="text-xs text-slate-500">
                    Pending: {item.base_quantity_pending} {item.base_unit} · Rate: {formatCurrency(item.unit_price)}
                  </p>
                </div>
                <div className="w-32">
                  <label className="label">Deliver Qty</label>
                  <input
                    type="number"
                    min="0"
                    max={item.base_quantity_pending}
                    className="input"
                    value={qtyMap[item.id] ?? 0}
                    onChange={(e) => setQtyMap({ ...qtyMap, [item.id]: e.target.value })}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setActiveOrder(null)} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={submitting} className="btn-primary">
              {submitting ? 'Processing FEFO...' : 'Confirm Delivery'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
