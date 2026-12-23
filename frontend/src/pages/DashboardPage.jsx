import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  TrendingUp,
  Wallet,
  CreditCard,
  ClipboardList,
  Truck,
  Store,
  Package,
  AlertTriangle,
  Clock,
  ArrowRight,
  Plus,
} from 'lucide-react';
import { api } from '../lib/api';
import { formatCurrency, formatDate } from '../lib/format';
import { Badge, PageHeader, SkeletonRows } from '../components/UI';

function KpiCard({ title, value, sub, icon: Icon, tone = 'brand', to }) {
  const tones = {
    brand: 'bg-brand-50 text-brand-700',
    amber: 'bg-amber-50 text-amber-700',
    rose: 'bg-rose-50 text-rose-700',
    blue: 'bg-blue-50 text-blue-700',
    slate: 'bg-slate-100 text-slate-700',
  };
  const inner = (
    <div className="card p-4 transition hover:shadow-card-hover sm:p-5">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-medium text-slate-500">{title}</p>
          <p className="mt-1.5 text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">{value}</p>
          {sub && <p className="mt-1 text-xs text-slate-500">{sub}</p>}
        </div>
        <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${tones[tone]}`}>
          <Icon className="h-5 w-5" />
        </div>
      </div>
    </div>
  );
  return to ? <Link to={to}>{inner}</Link> : inner;
}

export default function DashboardPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api
      .get('/reports/dashboard/')
      .then((res) => setData(res.data))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="space-y-4">
        <PageHeader title="Dashboard" subtitle="Loading live business metrics..." />
        <SkeletonRows rows={6} />
      </div>
    );
  }

  const maxBar = Math.max(1, ...(data?.daily_series || []).map((d) => Math.max(d.sales, d.collections)));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Dashboard"
        subtitle="Live overview from centralized database records"
        actions={
          <>
            <Link to="/orders/new" className="btn-primary">
              <Plus className="h-4 w-4" /> New Order
            </Link>
            <Link to="/finance" className="btn-secondary">
              Record Payment
            </Link>
          </>
        }
      />

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiCard
          title="Today's Delivered Sales"
          value={formatCurrency(data?.today_sales)}
          sub={`This month: ${formatCurrency(data?.month_sales)}`}
          icon={TrendingUp}
          tone="brand"
          to="/reports"
        />
        <KpiCard
          title="Today's Collections"
          value={formatCurrency(data?.today_payments)}
          sub={`This month: ${formatCurrency(data?.month_payments)}`}
          icon={Wallet}
          tone="blue"
          to="/finance"
        />
        <KpiCard
          title="Outstanding Credit"
          value={formatCurrency(data?.total_outstanding)}
          sub="Calculated from ledger"
          icon={CreditCard}
          tone="rose"
          to="/finance"
        />
        <KpiCard
          title="Pending Deliveries"
          value={data?.pending_deliveries ?? 0}
          sub={`${data?.pending_orders ?? 0} pending orders`}
          icon={Truck}
          tone="amber"
          to="/deliveries"
        />
      </div>

      {/* Secondary Counts */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiCard title="Active Shops" value={data?.total_shops ?? 0} icon={Store} tone="slate" to="/shops" />
        <KpiCard title="Active Products" value={data?.total_products ?? 0} icon={Package} tone="slate" to="/products" />
        <KpiCard
          title="Low Stock Alerts"
          value={data?.low_stock_count ?? 0}
          icon={AlertTriangle}
          tone={data?.low_stock_count > 0 ? 'amber' : 'brand'}
          to="/inventory"
        />
        <KpiCard
          title="Near-Expiry Batches"
          value={data?.near_expiry_count ?? 0}
          sub="Expiring within 60 days"
          icon={Clock}
          tone={data?.near_expiry_count > 0 ? 'rose' : 'brand'}
          to="/inventory"
        />
      </div>

      {/* 7-Day Trend + Alerts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="card p-5 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Last 7 Days: Sales vs Collections</h3>
              <p className="text-xs text-slate-500">Delivered sales revenue and payments received</p>
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-500">
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-brand-600" />Sales</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-blue-500" />Collections</span>
            </div>
          </div>
          <div className="flex h-44 items-end gap-2 sm:gap-4">
            {(data?.daily_series || []).map((day) => (
              <div key={day.date} className="flex flex-1 flex-col items-center gap-1.5">
                <div className="flex h-36 w-full items-end justify-center gap-1">
                  <div
                    className="w-3 rounded-t bg-brand-600 transition-all sm:w-5"
                    style={{ height: `${Math.max(4, (day.sales / maxBar) * 100)}%` }}
                    title={`Sales: ${formatCurrency(day.sales)}`}
                  />
                  <div
                    className="w-3 rounded-t bg-blue-500 transition-all sm:w-5"
                    style={{ height: `${Math.max(4, (day.collections / maxBar) * 100)}%` }}
                    title={`Collections: ${formatCurrency(day.collections)}`}
                  />
                </div>
                <span className="text-[11px] font-medium text-slate-500">{day.date}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Stock & Expiry Alerts</h3>
            <Link to="/inventory" className="text-xs font-medium text-brand-700 hover:underline">View all</Link>
          </div>
          <div className="space-y-2.5">
            {(data?.low_stock_items || []).slice(0, 4).map((item) => (
              <div key={`ls-${item.id}`} className="flex items-center justify-between rounded-lg bg-amber-50/70 px-3 py-2 text-xs">
                <div className="min-w-0 pr-2">
                  <p className="truncate font-medium text-slate-900">{item.name}</p>
                  <p className="text-amber-700">Low stock: {item.available} {item.base_unit} left</p>
                </div>
                <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800">
                  Min {item.min_stock_level}
                </span>
              </div>
            ))}
            {(data?.near_expiry_items || []).slice(0, 4).map((b) => (
              <div key={`ex-${b.id}`} className="flex items-center justify-between rounded-lg bg-rose-50/70 px-3 py-2 text-xs">
                <div className="min-w-0 pr-2">
                  <p className="truncate font-medium text-slate-900">{b.product_name}</p>
                  <p className="text-rose-700">Batch {b.batch_number} · {b.quantity_available} units</p>
                </div>
                <span className="shrink-0 rounded bg-rose-100 px-1.5 py-0.5 font-medium text-rose-800">
                  {b.days_left}d
                </span>
              </div>
            ))}
            {(!data?.low_stock_items?.length && !data?.near_expiry_items?.length) && (
              <p className="py-6 text-center text-xs text-slate-400">All stock levels & expiry dates look healthy.</p>
            )}
          </div>
        </div>
      </div>

      {/* Recent Transactions */}
      <div className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <h3 className="text-sm font-semibold text-slate-900">Recent Ledger Transactions</h3>
          <Link to="/finance" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
            View ledger <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-5 py-3">Date</th>
                <th className="px-5 py-3">Shop</th>
                <th className="px-5 py-3">Type</th>
                <th className="px-5 py-3">Description</th>
                <th className="px-5 py-3 text-right">Debit</th>
                <th className="px-5 py-3 text-right">Credit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.recent_transactions || []).map((t) => (
                <tr key={t.id} className="hover:bg-slate-50/60">
                  <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-600">{formatDate(t.date)}</td>
                  <td className="whitespace-nowrap px-5 py-3 font-medium text-slate-900">{t.shop_name}</td>
                  <td className="px-5 py-3"><Badge label={t.entry_type} /></td>
                  <td className="max-w-xs truncate px-5 py-3 text-xs text-slate-600">{t.description}</td>
                  <td className="whitespace-nowrap px-5 py-3 text-right font-medium text-slate-900">
                    {t.debit > 0 ? formatCurrency(t.debit) : '—'}
                  </td>
                  <td className="whitespace-nowrap px-5 py-3 text-right font-medium text-emerald-700">
                    {t.credit > 0 ? formatCurrency(t.credit) : '—'}
                  </td>
                </tr>
              ))}
              {!data?.recent_transactions?.length && (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-400">
                    No transactions recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
