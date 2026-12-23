import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, TrendingUp, Lock } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { formatCurrency, todayISO } from '../lib/format';
import { SkeletonRows } from '../components/UI';

export default function ProfitLossPage() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');

  const [period, setPeriod] = useState('month'); // today | month | custom
  const [startDate, setStartDate] = useState(todayISO());
  const [endDate, setEndDate] = useState(todayISO());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!isAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const url =
      period === 'custom'
        ? `/reports/profit-loss/?start_date=${startDate}&end_date=${endDate}`
        : `/reports/profit-loss/?period=${period}`;
    api
      .get(url)
      .then((res) => setData(res.data))
      .finally(() => setLoading(false));
  }, [period, startDate, endDate, isAdmin]);

  if (!isAdmin) {
    return (
      <div className="card flex flex-col items-center p-10 text-center">
        <Lock className="mb-2 h-10 w-10 text-slate-400" />
        <p className="text-base font-bold text-slate-900">Admin Only</p>
        <p className="mt-1 text-xs text-slate-500">Profit & Loss is visible only to Admin accounts.</p>
        <Link to="/more" className="btn-primary mt-4">Back</Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Link to="/more" className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-900">
          <ArrowLeft className="h-5 w-5" />
        </Link>
        <div>
          <h1 className="text-2xl font-bold text-brand-900">Profit & Loss</h1>
          <p className="text-xs text-slate-500">Admin only</p>
        </div>
      </div>

      {/* Period Toggle */}
      <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-white p-1.5 shadow-card">
        {[
          { id: 'today', label: 'Today' },
          { id: 'month', label: 'This Month' },
          { id: 'custom', label: 'Custom' },
        ].map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setPeriod(p.id)}
            className={`rounded-xl py-2.5 text-sm font-bold ${
              period === p.id ? 'bg-brand-800 text-white' : 'text-slate-600'
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {period === 'custom' && (
        <div className="card grid grid-cols-2 gap-3 p-4">
          <div>
            <label className="label">From</label>
            <input type="date" className="input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div>
            <label className="label">To</label>
            <input type="date" className="input" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
        </div>
      )}

      {loading ? (
        <SkeletonRows rows={5} />
      ) : data && (
        <>
          {/* Net Profit Hero */}
          <div className="rounded-2xl bg-brand-800 p-5 text-white shadow-card">
            <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-gold-300">
              <TrendingUp className="h-4 w-4" /> Net Profit
            </p>
            <p className={`mt-1 text-4xl font-bold ${data.net_profit >= 0 ? 'text-gold-200' : 'text-rose-200'}`}>
              {formatCurrency(data.net_profit)}
            </p>
            <p className="mt-1 text-xs text-brand-200">
              {data.start_date} to {data.end_date}
            </p>
          </div>

          {/* Cash vs Credit separately */}
          <div className="grid grid-cols-2 gap-3">
            <div className="card p-4">
              <p className="text-xs font-semibold text-slate-500">Cash Collected</p>
              <p className="mt-1 text-xl font-bold text-emerald-700">{formatCurrency(data.cash_collected)}</p>
            </div>
            <div className="card p-4">
              <p className="text-xs font-semibold text-slate-500">Credit Pending</p>
              <p className="mt-1 text-xl font-bold text-rose-600">{formatCurrency(data.credit_pending)}</p>
            </div>
          </div>

          {/* Formula Breakdown */}
          <div className="card divide-y divide-slate-100 p-4 text-sm">
            <div className="flex justify-between py-2.5">
              <span className="font-semibold text-slate-800">Delivered Sales</span>
              <span className="font-bold text-brand-800">{formatCurrency(data.delivered_sales)}</span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-600">− Returns</span>
              <span className="font-semibold text-rose-600">{formatCurrency(data.returns_total)}</span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-600">− Cost of Goods Sold</span>
              <span className="font-semibold text-rose-600">{formatCurrency(data.cost_of_goods)}</span>
            </div>
            <div className="flex justify-between py-2.5">
              <span className="text-slate-600">− Damaged Stock</span>
              <span className="font-semibold text-rose-600">{formatCurrency(data.damaged_stock)}</span>
            </div>
            <div className="space-y-1 py-2.5">
              <div className="flex justify-between">
                <span className="text-slate-600">− Expenses</span>
                <span className="font-semibold text-rose-600">{formatCurrency(data.expenses?.total)}</span>
              </div>
              <div className="flex justify-between pl-4 text-xs text-slate-500">
                <span>Fuel / Salary / Other</span>
                <span>
                  {formatCurrency(data.expenses?.fuel)} / {formatCurrency(data.expenses?.salary)} / {formatCurrency(data.expenses?.other)}
                </span>
              </div>
            </div>
            <div className="flex justify-between pt-3 text-base font-bold">
              <span className="text-brand-900">Net Profit</span>
              <span className={data.net_profit >= 0 ? 'text-brand-800' : 'text-rose-600'}>
                {formatCurrency(data.net_profit)}
              </span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
