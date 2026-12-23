import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { readCache, writeCache } from '../lib/swrCache';
import { formatCurrency } from '../lib/format';
import { SkeletonRows } from '../components/UI';

export default function SimpleShopsPage() {
  const [shops, setShops] = useState(() => readCache('shops_list') || []);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(() => !readCache('shops_list'));

  useEffect(() => {
    let active = true;
    const fetchShops = async () => {
      try {
        const q = search ? `&search=${encodeURIComponent(search)}` : '';
        const { data } = await api.get(`/shops/?page_size=200&is_active=true${q}`);
        if (!active) return;
        const list = data.results || data;
        setShops(list);
        if (!search) writeCache('shops_list', list);
      } finally {
        if (active) setLoading(false);
      }
    };
    if (!search) {
      fetchShops();
      return () => {
        active = false;
      };
    }
    const t = setTimeout(fetchShops, 180);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [search]);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold text-slate-900">Shops</h1>

      <div className="relative">
        <Search className="absolute left-3.5 top-3.5 h-5 w-5 text-slate-400" />
        <input
          className="input py-3 pl-11 text-base"
          placeholder="Search shop..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {loading ? (
        <SkeletonRows rows={5} />
      ) : (
        <div className="space-y-2.5">
          {shops.map((s) => (
            <Link
              key={s.id}
              to={`/shops/${s.id}`}
              className="card flex items-center justify-between gap-3 p-4 transition active:scale-[0.99] hover:border-brand-400"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-base font-bold text-slate-900">{s.name}</p>
                <p className="text-sm text-slate-500">{s.place}</p>
              </div>
              <div className="flex items-center gap-2 text-right">
                <div>
                  <p className={`text-base font-bold ${s.outstanding_balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                    {formatCurrency(s.outstanding_balance)}
                  </p>
                  {s.is_due && (
                    <span className="text-[11px] font-semibold text-amber-700">
                      {s.days_overdue > 0 ? `${s.days_overdue}d late` : 'Due'}
                    </span>
                  )}
                </div>
                <ChevronRight className="h-5 w-5 text-slate-400" />
              </div>
            </Link>
          ))}
          {!shops.length && (
            <div className="card p-8 text-center">
              <p className="text-base font-bold text-slate-800">Shops ഒന്നുമില്ല</p>
              <p className="mt-1 text-sm text-slate-500">ആദ്യം ഒരു shop ചേർക്കുക.</p>
              <Link to="/more" className="btn-primary mt-4 inline-flex px-6 py-3">
                Shop ചേർക്കുക
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

