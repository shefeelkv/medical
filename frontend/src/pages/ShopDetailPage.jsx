import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ClipboardList, Phone, MapPin } from 'lucide-react';
import { api } from '../lib/api';
import { formatCurrency, formatDate } from '../lib/format';
import { Badge, PageHeader, SkeletonRows } from '../components/UI';

export default function ShopDetailPage() {
  const { id } = useParams();
  const [shop, setShop] = useState(null);
  const [orders, setOrders] = useState([]);
  const [ledger, setLedger] = useState({ entries: [], balance: 0 });
  const [payments, setPayments] = useState([]);
  const [tab, setTab] = useState('ledger');

  useEffect(() => {
    Promise.all([
      api.get(`/shops/${id}/`),
      api.get(`/shops/${id}/orders/`),
      api.get(`/shops/${id}/ledger/`),
      api.get(`/shops/${id}/payments/`),
    ]).then(([s, o, l, p]) => {
      setShop(s.data);
      setOrders(o.data);
      setLedger(l.data);
      setPayments(p.data);
    });
  }, [id]);

  if (!shop) return <SkeletonRows rows={6} />;

  return (
    <div className="space-y-5">
      <Link to="/shops" className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-brand-700">
        <ArrowLeft className="h-3.5 w-3.5" /> Back to Shops
      </Link>

      <PageHeader
        title={shop.name}
        subtitle={`${shop.place}${shop.route_name ? ` · ${shop.route_name}` : ''}`}
        actions={
          <Link to={`/orders/new?shop=${shop.id}&route=${shop.route || ''}`} className="btn-primary">
            <ClipboardList className="h-4 w-4" /> New Order
          </Link>
        }
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <div className="card p-4">
          <p className="text-xs text-slate-500">Outstanding Balance</p>
          <p className={`mt-1 text-2xl font-bold ${shop.outstanding_balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
            {formatCurrency(shop.outstanding_balance)}
          </p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-slate-500">Contact</p>
          <p className="mt-1 flex items-center gap-1 text-sm font-semibold"><Phone className="h-3.5 w-3.5 text-brand-700" /> {shop.phone}</p>
          <p className="text-xs text-slate-500">{shop.owner_name || '—'}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-slate-500">Last Visit</p>
          <p className="mt-1 text-sm font-semibold">{formatDate(shop.last_visit_date)}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-slate-500">Last Order</p>
          <p className="mt-1 text-sm font-semibold">{formatDate(shop.last_order_date)}</p>
        </div>
      </div>

      <div className="flex gap-2 border-b border-slate-200">
        {['ledger', 'orders', 'payments'].map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`border-b-2 px-4 py-2 text-sm font-medium capitalize transition ${
              tab === t ? 'border-brand-700 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === 'ledger' && (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Description</th>
                  <th className="px-4 py-3 text-right">Debit</th>
                  <th className="px-4 py-3 text-right">Credit</th>
                  <th className="px-4 py-3 text-right">Running Bal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ledger.entries.map((e) => (
                  <tr key={e.id}>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{formatDate(e.entry_date)}</td>
                    <td className="px-4 py-3"><Badge label={e.entry_type} /></td>
                    <td className="px-4 py-3 text-xs text-slate-700">{e.description}</td>
                    <td className="px-4 py-3 text-right">{e.debit > 0 ? formatCurrency(e.debit) : '—'}</td>
                    <td className="px-4 py-3 text-right text-emerald-700">{e.credit > 0 ? formatCurrency(e.credit) : '—'}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatCurrency(e.running_balance)}</td>
                  </tr>
                ))}
                {!ledger.entries.length && (
                  <tr><td colSpan={6} className="py-8 text-center text-xs text-slate-400">No ledger entries.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'orders' && (
        <div className="card overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Order #</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="px-4 py-3 font-medium text-brand-700">{o.order_number}</td>
                  <td className="px-4 py-3 text-xs">{formatDate(o.order_date)}</td>
                  <td className="px-4 py-3"><Badge label={o.status} /></td>
                  <td className="px-4 py-3 text-right font-semibold">{formatCurrency(o.total_amount)}</td>
                </tr>
              ))}
              {!orders.length && (
                <tr><td colSpan={4} className="py-8 text-center text-xs text-slate-400">No previous orders.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'payments' && (
        <div className="card overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Payment #</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Method</th>
                <th className="px-4 py-3 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map((p) => (
                <tr key={p.id}>
                  <td className="px-4 py-3 font-medium">{p.payment_number} {p.is_reversal && <Badge label="REVERSAL" variant="CANCELLED" />}</td>
                  <td className="px-4 py-3 text-xs">{formatDate(p.payment_date)}</td>
                  <td className="px-4 py-3 text-xs">{p.payment_method}</td>
                  <td className={`px-4 py-3 text-right font-semibold ${p.is_reversal ? 'text-rose-600' : 'text-emerald-700'}`}>
                    {formatCurrency(p.amount)}
                  </td>
                </tr>
              ))}
              {!payments.length && (
                <tr><td colSpan={4} className="py-8 text-center text-xs text-slate-400">No payments yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
