import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { api } from '../lib/api';
import { todayISO } from '../lib/format';
import { SkeletonRows } from '../components/UI';

function money(val) {
  const n = Number(val || 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: Number.isInteger(n) ? 0 : 2,
  }).format(n);
}

export default function DayClosePage() {
  const [date, setDate] = useState(todayISO());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    api
      .get(`/reports/day-close/?date=${date}`)
      .then((res) => setData(res.data))
      .finally(() => setLoading(false));
  }, [date]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link to="/more" className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-900">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <h1 className="text-xl font-bold text-brand-900">Day Close</h1>
        </div>
        <input type="date" className="input w-auto py-2 text-xs" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>

      {loading ? (
        <SkeletonRows rows={4} />
      ) : data && (
        <>
          <div className="rounded-2xl bg-brand-800 p-5 text-white shadow-card">
            <p className="text-xs font-semibold uppercase tracking-wider text-gold-300">Total Collected</p>
            <p className="mt-1 text-3xl font-bold text-gold-200">{money(data.totals?.total)}</p>
            <div className="mt-3 grid grid-cols-3 gap-2 text-xs text-brand-100">
              <div>Cash: <strong className="text-white">{money(data.totals?.cash)}</strong></div>
              <div>UPI: <strong className="text-white">{money(data.totals?.upi)}</strong></div>
              <div>Bank: <strong className="text-white">{money(data.totals?.bank)}</strong></div>
            </div>
          </div>

          <div className="space-y-2.5">
            {(data.by_user || []).map((u) => (
              <div key={u.user_id} className="card p-4">
                <div className="flex items-center justify-between">
                  <p className="text-base font-bold text-slate-900">{u.name}</p>
                  <p className="text-lg font-bold text-brand-800">{money(u.total)}</p>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 text-xs text-slate-600">
                  <span>Cash: <strong>{money(u.cash)}</strong></span>
                  <span>UPI: <strong>{money(u.upi)}</strong></span>
                  <span>Bank: <strong>{money(u.bank)}</strong></span>
                </div>
              </div>
            ))}
            {!data.by_user?.length && (
              <div className="card p-8 text-center text-sm text-slate-400">No payments collected on this date.</div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
