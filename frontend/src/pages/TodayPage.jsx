import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, CheckCircle2, AlertCircle, MapPin, Play, Check } from 'lucide-react';
import { api } from '../lib/api';
import { readCache, writeCache } from '../lib/swrCache';
import { SkeletonRows } from '../components/UI';

function money(val) {
  const n = Number(val || 0);
  const rounded = Math.round(n * 100) / 100;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: Number.isInteger(rounded) ? 0 : 2,
  }).format(rounded);
}

export default function TodayPage() {
  const [summary, setSummary] = useState(() => readCache('today_summary'));
  const [stockInfo, setStockInfo] = useState(() => readCache('stock_summary'));
  const [loading, setLoading] = useState(() => !readCache('today_summary'));
  const [loadError, setLoadError] = useState(false);

  const load = () => {
    setLoadError(false);
    const hasCachedSummary = Boolean(readCache('today_summary'));
    if (!hasCachedSummary) setLoading(true);

    api
      .get('/shops/due_today/?view=summary')
      .then((sRes) => {
        setSummary(sRes.data);
        writeCache('today_summary', sRes.data);
        if (Array.isArray(sRes.data?.shops)) {
          writeCache('sync_shops', sRes.data.shops);
        }
      })
      .catch(() => {
        if (!readCache('today_summary')) setLoadError(true);
      })
      .finally(() => setLoading(false));

    api
      .get('/inventory/batches/summary/')
      .then((stRes) => {
        setStockInfo(stRes.data);
        writeCache('stock_summary', stRes.data);
      })
      .catch(() => {
        // Keep cached stock info if background refresh fails
      });
  };

  useEffect(() => {
    load();
  }, []);

  const shops = summary?.shops || [];
  const total = summary?.total_shops ?? 0;
  const visited = summary?.visited_today ?? 0;
  const overdue = summary?.overdue_count ?? 0;
  const totalBal = Number(summary?.total_balance || 0);
  const pct = total > 0 ? Math.round((visited / total) * 100) : 0;

  // First-time setup checks
  const hasProducts = (stockInfo?.products || []).length > 0;
  const hasStock = (stockInfo?.total_owned_units || 0) + (stockInfo?.total_consignment_units || 0) > 0;
  const hasShops = total > 0;
  const setupDone = hasProducts && hasStock && hasShops;

  const setupSteps = [
    { num: 1, done: hasProducts, label: 'Products ചേർക്കുക', to: '/products', btn: 'Products ചേർക്കുക' },
    { num: 2, done: hasStock, label: 'Stock ചേർക്കുക', to: '/stock', btn: 'Stock ചേർക്കുക' },
    { num: 3, done: hasShops, label: 'Shops ചേർക്കുക (route & balance)', to: '/more', btn: 'Shop ചേർക്കുക' },
  ];
  const nextSetup = setupSteps.find((st) => !st.done);

  // Highlight the next unvisited shop
  const nextShop = useMemo(() => shops.find((s) => !s.visited_today) || null, [shops]);

  // Group remaining shops by route order
  const grouped = useMemo(() => {
    const map = new Map();
    for (const s of shops) {
      if (nextShop && s.id === nextShop.id) continue;
      const key = s.route_name || 'Other';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(s);
    }
    return Array.from(map.entries());
  }, [shops, nextShop]);

  return (
    <div className="space-y-4">
      {/* Today Progress Hero */}
      <div className="overflow-hidden rounded-2xl bg-brand-800 p-5 text-white shadow-card">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-gold-300">ഇന്ന് · Today</p>
            <h1 className="mt-0.5 text-2xl font-bold">
              {summary ? (
                <>
                  {visited} / {total}{' '}
                  <span className="text-sm font-medium text-brand-200">കഴിഞ്ഞു</span>
                </>
              ) : (
                <span className="text-lg text-brand-200">{loadError ? '—' : 'Loading...'}</span>
              )}
            </h1>
          </div>
          <div className="text-right">
            <p className="text-xs text-brand-200">
              {summary && totalBal < 0 ? 'Advance' : 'ബാക്കി · Balance'}
            </p>
            <p className="mt-0.5 text-xl font-bold text-gold-200">
              {summary ? money(Math.abs(totalBal)) : '—'}
            </p>
          </div>
        </div>

        <div className="mt-3.5 h-2.5 w-full overflow-hidden rounded-full bg-brand-900/70">
          <div
            className="h-full rounded-full bg-gold-400 transition-all duration-300"
            style={{ width: `${summary ? pct : 0}%` }}
          />
        </div>

        <div className="mt-2.5 flex items-center justify-between text-xs text-brand-100">
          <span>{summary ? `${pct}% complete` : loadError ? 'Connection issue' : 'Syncing...'}</span>
          {summary ? (
            overdue > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 px-2.5 py-0.5 font-semibold text-rose-100">
                <AlertCircle className="h-3.5 w-3.5" /> {overdue} overdue
              </span>
            ) : (
              <span className="text-gold-200">എല്ലാം സമയത്ത്</span>
            )
          ) : null}
        </div>
      </div>

      {loading ? (
        <SkeletonRows rows={4} />
      ) : loadError && !summary ? (
        <div className="card space-y-3 p-8 text-center">
          <AlertCircle className="mx-auto h-8 w-8 text-rose-500" />
          <p className="text-sm font-bold text-slate-900">Could not load today&apos;s data</p>
          <p className="text-xs text-slate-500">Internet connection check ചെയ്ത് വീണ്ടും ശ്രമിക്കുക.</p>
          <button type="button" onClick={load} className="btn-primary px-5 py-2.5 text-sm">
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* First-time Setup Card (shown until all 3 steps are done) */}
          {!setupDone && (
            <div className="card space-y-3 border-gold-300 bg-gold-50/70 p-4">
              <p className="text-sm font-bold text-brand-900">തുടങ്ങാം · Quick Setup</p>
              <div className="space-y-2">
                {setupSteps.map((st) => (
                  <div key={st.num} className="flex items-center gap-2.5 text-sm">
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                        st.done ? 'bg-emerald-600 text-white' : 'bg-white text-brand-900 ring-1 ring-brand-300'
                      }`}
                    >
                      {st.done ? <Check className="h-3.5 w-3.5" /> : st.num}
                    </span>
                    <span className={st.done ? 'font-medium text-emerald-800 line-through' : 'font-semibold text-slate-900'}>
                      {st.label}
                    </span>
                  </div>
                ))}
              </div>
              {nextSetup && (
                <Link to={nextSetup.to} className="btn-primary w-full py-3.5 text-base font-bold">
                  {nextSetup.btn}
                </Link>
              )}
            </div>
          )}

          {/* Highlight Next Shop with big "Start visit" button */}
          {nextShop && (
            <div className="card border-brand-600 bg-white p-4 ring-2 ring-brand-500/15">
              <p className="text-xs font-bold uppercase tracking-wider text-gold-600">
                അടുത്ത shop · Next Shop
              </p>
              <div className="mt-1.5 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="truncate text-xl font-bold text-brand-900">{nextShop.name}</h2>
                  <p className="text-sm text-slate-500">{nextShop.place}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] text-slate-400">
                    {Number(nextShop.outstanding_balance || 0) < 0 ? 'Advance' : 'ബാക്കി'}
                  </p>
                  <p className={`text-lg font-bold ${nextShop.outstanding_balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                    {money(Math.abs(Number(nextShop.outstanding_balance || 0)))}
                  </p>
                </div>
              </div>
              <Link
                to={`/shops/${nextShop.id}`}
                className="btn-primary mt-4 w-full py-4 text-lg font-bold"
              >
                <Play className="h-5 w-5 fill-current" /> Start visit
              </Link>
            </div>
          )}

          {/* Empty state when no shops exist */}
          {!shops.length ? (
            <div className="card p-8 text-center">
              <p className="text-base font-bold text-slate-800">Shops ഒന്നുമില്ല</p>
              <p className="mt-1 text-sm text-slate-500">ആദ്യം ഒരു shop ചേർക്കുക.</p>
              <Link to="/more" className="btn-primary mt-4 px-6 py-3 text-base">
                Shop ചേർക്കുക
              </Link>
            </div>
          ) : (
            <div className="space-y-4">
              {grouped.map(([routeName, routeShops]) => (
                <div key={routeName} className="space-y-2">
                  <div className="flex items-center gap-1.5 px-1 text-xs font-bold uppercase tracking-wider text-brand-800">
                    <MapPin className="h-3.5 w-3.5 text-gold-500" />
                    <span>{routeName}</span>
                  </div>

                  {routeShops.map((s) => (
                    <Link
                      key={s.id}
                      to={`/shops/${s.id}`}
                      className={`card flex items-center justify-between gap-3 p-3.5 transition active:scale-[0.99] ${
                        s.visited_today ? 'border-emerald-200 bg-emerald-50/40' : ''
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <div
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                            s.visited_today
                              ? 'bg-emerald-100 text-emerald-800'
                              : s.is_overdue
                              ? 'bg-rose-50 text-rose-700'
                              : 'bg-brand-50 text-brand-800'
                          }`}
                        >
                          {s.visited_today ? <CheckCircle2 className="h-5 w-5" /> : s.visit_sequence < 9999 ? s.visit_sequence : '•'}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-slate-900">{s.name}</p>
                          <p className="text-xs text-slate-500">{s.place}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 text-right">
                        <div>
                          <p className={`text-sm font-bold ${s.outstanding_balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                            {money(Math.abs(Number(s.outstanding_balance || 0)))}
                          </p>
                          {Number(s.outstanding_balance || 0) < 0 && (
                            <p className="text-[10px] font-semibold text-emerald-700">Advance</p>
                          )}
                        </div>
                        <ChevronRight className="h-4 w-4 text-slate-400" />
                      </div>
                    </Link>
                  ))}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
