import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import { Badge, PageHeader } from '../components/UI';

export default function InventoryPage() {
  const [tab, setTab] = useState('batches');
  const [batches, setBatches] = useState([]);
  const [txns, setTxns] = useState([]);
  const [ownership, setOwnership] = useState('');
  const [summary, setSummary] = useState(null);

  useEffect(() => {
    const params = new URLSearchParams({ page_size: '100', in_stock: '1' });
    if (ownership) params.set('ownership_type', ownership);
    Promise.all([
      api.get(`/inventory/batches/?${params.toString()}`),
      api.get('/inventory/transactions/?page_size=50'),
      api.get('/inventory/batches/summary/'),
    ]).then(([b, t, s]) => {
      setBatches(b.data.results || b.data);
      setTxns(t.data.results || t.data);
      setSummary(s.data);
    });
  }, [ownership]);

  return (
    <div className="space-y-5">
      <PageHeader title="Inventory & Batches" subtitle="FEFO batch tracking with separate Owned vs Consignment stock balances" />

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="card p-4">
          <p className="text-xs text-slate-500">Owned Stock Units</p>
          <p className="mt-1 text-2xl font-bold text-brand-700">{summary?.total_owned_units ?? 0}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-slate-500">Consignment Units</p>
          <p className="mt-1 text-2xl font-bold text-purple-700">{summary?.total_consignment_units ?? 0}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-slate-500">Low Stock Products</p>
          <p className="mt-1 text-2xl font-bold text-amber-600">{summary?.low_stock_count ?? 0}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-slate-500">Near Expiry (60d)</p>
          <p className="mt-1 text-2xl font-bold text-rose-600">{summary?.near_expiry_count ?? 0}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
        <div className="flex gap-2">
          {['batches', 'transactions'].map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium capitalize ${
                tab === t ? 'bg-brand-50 text-brand-800' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {t === 'batches' ? 'Stock Batches (FEFO)' : 'Stock Movements'}
            </button>
          ))}
        </div>
        {tab === 'batches' && (
          <select className="input w-48 py-1.5 text-xs" value={ownership} onChange={(e) => setOwnership(e.target.value)}>
            <option value="">All Ownership</option>
            <option value="OWNED">Owned Inventory</option>
            <option value="CONSIGNMENT">Consignment Stock</option>
          </select>
        )}
      </div>

      {tab === 'batches' ? (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Batch</th>
                  <th className="px-4 py-3">Ownership</th>
                  <th className="px-4 py-3">Expiry</th>
                  <th className="px-4 py-3 text-right">Available Qty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td className="px-4 py-3">
                      <p className="font-semibold text-slate-900">{b.product_name}</p>
                      <p className="text-xs text-slate-500">{b.product_sku}</p>
                    </td>
                    <td className="px-4 py-3 text-xs font-medium">{b.batch_number}</td>
                    <td className="px-4 py-3"><Badge label={b.ownership_type} /></td>
                    <td className={`px-4 py-3 text-xs font-medium ${b.days_to_expiry !== null && b.days_to_expiry <= 60 ? 'text-rose-600' : 'text-slate-600'}`}>
                      {formatDate(b.expiry_date)} {b.days_to_expiry !== null ? `(${b.days_to_expiry}d)` : ''}
                    </td>
                    <td className="px-4 py-3 text-right font-bold">{b.quantity_available} {b.base_unit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Product</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Batch</th>
                  <th className="px-4 py-3 text-right">Change</th>
                  <th className="px-4 py-3 text-right">Bal After</th>
                  <th className="px-4 py-3">User</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {txns.map((t) => (
                  <tr key={t.id}>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-500">{formatDate(t.created_at)}</td>
                    <td className="px-4 py-3 font-medium">{t.product_name}</td>
                    <td className="px-4 py-3"><Badge label={t.transaction_type} /></td>
                    <td className="px-4 py-3 text-xs">{t.batch_number}</td>
                    <td className={`px-4 py-3 text-right font-bold ${t.quantity_change >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>
                      {t.quantity_change > 0 ? `+${t.quantity_change}` : t.quantity_change}
                    </td>
                    <td className="px-4 py-3 text-right font-medium">{t.balance_after}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{t.created_by_name}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
