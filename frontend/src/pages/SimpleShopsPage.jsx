import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { getCache } from '../lib/offlineDb';
import { readCache, writeCache } from '../lib/swrCache';
import { useAuth } from '../context/AuthContext';
import { formatCurrency } from '../lib/format';
import { SkeletonRows } from '../components/UI';

function readInitialShops() {
  const direct = readCache('shops_list');
  if (Array.isArray(direct) && direct.length) return direct;
  const synced = readCache('sync_shops');
  if (Array.isArray(synced) && synced.length) return synced;
  const today = readCache('today_summary');
  if (Array.isArray(today?.shops) && today.shops.length) return today.shops;
  if (Array.isArray(direct)) return direct;
  return null;
}

export default function SimpleShopsPage() {
  const { hasRole } = useAuth();
  const canSell = hasRole('ADMIN', 'SALES');
  const initialShops = useMemo(() => readInitialShops(), []);
  const [shops, setShops] = useState(() => initialShops || []);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(() => initialShops === null);

  useEffect(() => {
    let active = true;
    const hydrateAndRefresh = async () => {
      if (readInitialShops() === null) {
        const offlineShops = await getCache('shops').catch(() => null);
        if (active && Array.isArray(offlineShops) && offlineShops.length) {
          setShops(offlineShops);
          setLoading(false);
        }
      }
      try {
        const { data } = await api.get('/shops/?page_size=200&is_active=true');
        if (!active) return;
        const list = data.results || data;
        setShops(list);
        writeCache('shops_list', list);
        writeCache('sync_shops', list);
      } catch {
        // Keep cached shops visible if refresh fails
      } finally {
        if (active) setLoading(false);
      }
    };
    hydrateAndRefresh();
    return () => {
      active = false;
    };
  }, []);

  const visibleShops = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return shops;
    return shops.filter(
      (s) =>
        (s.name || '').toLowerCase().includes(q) ||
        (s.place || '').toLowerCase().includes(q) ||
        (s.phone || '').toLowerCase().includes(q)
    );
  }, [shops, search]);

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
          {visibleShops.map((s) => (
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
                    {formatCurrency(Math.abs(Number(s.outstanding_balance || 0)))}
                  </p>
                  {Number(s.outstanding_balance || 0) < 0 ? (
                    <span className="text-[11px] font-semibold text-emerald-700">Advance</span>
                  ) : s.is_due ? (
                    <span className="text-[11px] font-semibold text-amber-700">
                      {s.days_overdue > 0 ? `${s.days_overdue}d late` : 'Due'}
                    </span>
                  ) : null}
                </div>
                <ChevronRight className="h-5 w-5 text-slate-400" />
              </div>
            </Link>
          ))}
          {!visibleShops.length && (
            <div className="card p-8 text-center">
              <p className="text-base font-bold text-slate-800">
                {search.trim() ? 'Shop കണ്ടെത്താനായില്ല' : 'Shops ഒന്നുമില്ല'}
              </p>
              <p className="mt-1 text-sm text-slate-500">
                {search.trim() ? 'വേറെ പേര് അല്ലെങ്കിൽ സ്ഥലം തിരയുക.' : 'ആദ്യം ഒരു shop ചേർക്കുക.'}
              </p>
              {!search.trim() && canSell && (
                <Link to="/more" className="btn-primary mt-4 inline-flex px-6 py-3">
                  Shop ചേർക്കുക
                </Link>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

