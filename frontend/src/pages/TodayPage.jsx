import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  Play,
  Check,
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  Clock,
  RotateCcw,
  X,
  Search,
} from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { clearCache, readCache, writeCache } from '../lib/swrCache';
import { getCache, saveCache } from '../lib/offlineDb';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatDate } from '../lib/format';
import { Modal, SkeletonRows } from '../components/UI';

const QUEUE_KEY = 'today_custom_queue_v1';

function readQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return { pinnedIds: [], orderIds: [] };
    const parsed = JSON.parse(raw);
    return {
      pinnedIds: Array.isArray(parsed.pinnedIds) ? parsed.pinnedIds.map(Number) : [],
      orderIds: Array.isArray(parsed.orderIds) ? parsed.orderIds.map(Number) : [],
    };
  } catch {
    return { pinnedIds: [], orderIds: [] };
  }
}

function saveQueue(next) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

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

function shortDate(iso) {
  if (!iso) return '';
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00`);
  if (Number.isNaN(d.getTime())) return formatDate(iso);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export default function TodayPage() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const canSell = hasRole('ADMIN', 'SALES');
  const { notify } = useToast();
  const [summary, setSummary] = useState(() => readCache('today_summary'));
  const [stockInfo, setStockInfo] = useState(() => readCache('stock_summary'));
  const [loading, setLoading] = useState(() => !readCache('today_summary'));
  const [loadError, setLoadError] = useState(false);

  const [queue, setQueue] = useState(() => readQueue());
  const [reorderMode, setReorderMode] = useState(false);
  const [markingId, setMarkingId] = useState(null);
  const [quickSearch, setQuickSearch] = useState('');

  // Quick reminder modal (custom days or exact date)
  const [remShop, setRemShop] = useState(null);
  const [remDays, setRemDays] = useState('26');
  const [remDate, setRemDate] = useState('');
  const [savingRem, setSavingRem] = useState(false);

  const updateQueue = (updater) => {
    setQueue((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      saveQueue(next);
      return next;
    });
  };

  const load = () => {
    setLoadError(false);
    const hasCachedSummary = Boolean(readCache('today_summary'));
    if (!hasCachedSummary && !summary) {
      setLoading(true);
      getCache('today_summary')
        .then((offlineSum) => {
          if (offlineSum && !readCache('today_summary')) {
            setSummary(offlineSum);
            setLoading(false);
          }
        })
        .catch(() => {});
    }

    api
      .get('/shops/due_today/?view=summary')
      .then((sRes) => {
        setSummary(sRes.data);
        writeCache('today_summary', sRes.data);
        saveCache('today_summary', sRes.data).catch(() => {});
        if (Array.isArray(sRes.data?.shops)) {
          writeCache('sync_shops', sRes.data.shops);
          saveCache('shops', sRes.data.shops).catch(() => {});
          // Auto-clear pins for shops already completed today
          const doneIds = new Set(sRes.data.shops.filter((s) => s.visited_today).map((s) => Number(s.id)));
          if (doneIds.size > 0) {
            updateQueue((prev) => {
              const filtered = prev.pinnedIds.filter((id) => !doneIds.has(Number(id)));
              return filtered.length === prev.pinnedIds.length ? prev : { ...prev, pinnedIds: filtered };
            });
          }
        }
      })
      .catch(() => {
        if (!readCache('today_summary') && !summary) setLoadError(true);
      })
      .finally(() => setLoading(false));

    if (isAdmin && !readCache('setup_done_v1')) {
      api
        .get('/inventory/batches/summary/')
        .then((stRes) => {
          setStockInfo(stRes.data);
          writeCache('stock_summary', stRes.data);
          const hasP = (stRes.data?.products || []).length > 0;
          const hasS = (stRes.data?.total_owned_units || 0) + (stRes.data?.total_consignment_units || 0) > 0;
          if (hasP && hasS) writeCache('setup_done_v1', true);
        })
        .catch(() => {
          // Keep cached stock info if background refresh fails
        });
    }
  };

  useEffect(() => {
    load();
  }, [isAdmin]);

  const shops = summary?.shops || [];
  const total = summary?.total_shops ?? 0;
  const visited = summary?.visited_today ?? 0;
  const totalBal = Number(summary?.total_balance || 0);
  const pct = total > 0 ? Math.round((visited / total) * 100) : 0;

  const pinnedSet = useMemo(() => new Set(queue.pinnedIds.map(Number)), [queue.pinnedIds]);

  const { frontQueue, upcoming, completedToday, dueCount, overdueCount } = useMemo(() => {
    const orderIndex = new Map(queue.orderIds.map((id, idx) => [Number(id), idx]));
    const f = [];
    const u = [];
    const c = [];
    let dCnt = 0;
    let oCnt = 0;

    for (const s of shops) {
      const sid = Number(s.id);
      if (s.visited_today) {
        c.push(s);
        continue;
      }
      if (s.is_due) dCnt += 1;
      if (Number(s.days_overdue || 0) > 0) oCnt += 1;

      if (s.is_due || pinnedSet.has(sid)) {
        f.push(s);
      } else {
        u.push(s);
      }
    }

    const sortByQueueThenDue = (a, b) => {
      const ai = orderIndex.has(Number(a.id)) ? orderIndex.get(Number(a.id)) : 99999;
      const bi = orderIndex.has(Number(b.id)) ? orderIndex.get(Number(b.id)) : 99999;
      if (ai !== bi) return ai - bi;
      if ((a.days_overdue || 0) !== (b.days_overdue || 0)) return (b.days_overdue || 0) - (a.days_overdue || 0);
      if (Boolean(a.is_due) !== Boolean(b.is_due)) return a.is_due ? -1 : 1;
      if (a.next_due_date && b.next_due_date && a.next_due_date !== b.next_due_date) {
        return a.next_due_date.localeCompare(b.next_due_date);
      }
      return (a.name || '').localeCompare(b.name || '');
    };

    f.sort(sortByQueueThenDue);
    u.sort((a, b) => {
      const ai = orderIndex.has(Number(a.id)) ? orderIndex.get(Number(a.id)) : 99999;
      const bi = orderIndex.has(Number(b.id)) ? orderIndex.get(Number(b.id)) : 99999;
      if (ai !== bi) return ai - bi;
      if (a.next_due_date && b.next_due_date && a.next_due_date !== b.next_due_date) {
        return a.next_due_date.localeCompare(b.next_due_date);
      }
      return (a.name || '').localeCompare(b.name || '');
    });

    return { frontQueue: f, upcoming: u, completedToday: c, dueCount: dCnt, overdueCount: oCnt };
  }, [shops, pinnedSet, queue.orderIds]);

  const nextShop = frontQueue[0] || null;
  const restQueue = frontQueue.slice(1);
  const hasCustomOrder = queue.pinnedIds.length > 0 || queue.orderIds.length > 0;

  // First-time setup checks (never reappear once shops + products/usage exist or dismissed)
  const cachedProds = readCache('sync_products') || readCache('products_list') || [];
  const hasProducts = (stockInfo?.products || cachedProds).length > 0;
  const hasStock = (stockInfo?.total_owned_units || 0) + (stockInfo?.total_consignment_units || 0) > 0;
  const hasShops = total > 0;
  const setupDone =
    Boolean(readCache('setup_done_v1')) ||
    (hasShops && (hasProducts && hasStock || visited > 0 || totalBal !== 0));

  const setupSteps = [
    { num: 1, done: hasProducts, label: 'Products ചേർക്കുക', to: '/products', btn: 'Products ചേർക്കുക' },
    { num: 2, done: hasStock, label: 'Stock ചേർക്കുക', to: '/stock', btn: 'Stock ചേർക്കുക' },
    { num: 3, done: hasShops, label: 'Shops ചേർക്കുക (route & balance)', to: '/more', btn: 'Shop ചേർക്കുക' },
  ];
  const nextSetup = setupSteps.find((st) => !st.done);

  // Queue actions (Way 2: manual toggle Up/Down without setting custom days)
  const bringToTop = (shop) => {
    const sid = Number(shop.id);
    updateQueue((prev) => {
      const currentIds = frontQueue.map((s) => Number(s.id)).filter((id) => id !== sid);
      const nextOrder = [sid, ...currentIds, ...prev.orderIds.filter((id) => id !== sid && !currentIds.includes(Number(id)))];
      const nextPinned = shop.is_due
        ? prev.pinnedIds.filter((id) => Number(id) !== sid)
        : [sid, ...prev.pinnedIds.filter((id) => Number(id) !== sid)];
      return { pinnedIds: nextPinned, orderIds: nextOrder };
    });
    notify(`${shop.name} മുകളിലേക്ക് മാറ്റി`);
  };

  const unpinShop = (shop) => {
    const sid = Number(shop.id);
    updateQueue((prev) => ({
      pinnedIds: prev.pinnedIds.filter((id) => Number(id) !== sid),
      orderIds: prev.orderIds.filter((id) => Number(id) !== sid),
    }));
    notify(`${shop.name} queue-ൽ നിന്ന് മാറ്റി`);
  };

  const moveInFrontQueue = (shopId, dir) => {
    const sid = Number(shopId);
    const ids = frontQueue.map((s) => Number(s.id));
    const idx = ids.indexOf(sid);
    if (idx < 0) return;
    const target = idx + dir;
    if (target < 0 || target >= ids.length) return;
    [ids[idx], ids[target]] = [ids[target], ids[idx]];
    updateQueue((prev) => ({
      ...prev,
      orderIds: [...ids, ...prev.orderIds.filter((id) => !ids.includes(Number(id)))],
    }));
  };

  const resetQueue = () => {
    updateQueue({ pinnedIds: [], orderIds: [] });
    setReorderMode(false);
    notify('Custom queue reset ചെയ്തു');
  };

  // Complete sticky visit task directly from Home page
  const handleMarkDone = async (shop) => {
    if (markingId) return;
    setMarkingId(shop.id);
    try {
      const { data } = await api.post(`/shops/${shop.id}/mark_visited/`);
      updateQueue((prev) => ({
        ...prev,
        pinnedIds: prev.pinnedIds.filter((id) => Number(id) !== Number(shop.id)),
      }));
      setSummary((prev) => {
        if (!prev?.shops) return prev;
        const shopsNext = prev.shops.map((s) =>
          Number(s.id) === Number(shop.id)
            ? {
                ...s,
                visited_today: true,
                is_due: false,
                is_overdue: false,
                days_overdue: 0,
                last_visit_date: data.last_visit_date,
                next_visit_date: data.next_visit_date,
                next_due_date: data.next_due_date,
              }
            : s
        );
        const next = {
          ...prev,
          visited_today: shopsNext.filter((s) => s.visited_today).length,
          due_count: shopsNext.filter((s) => s.is_due && !s.visited_today).length,
          overdue_count: shopsNext.filter((s) => Number(s.days_overdue || 0) > 0 && !s.visited_today).length,
          shops: shopsNext,
        };
        writeCache('today_summary', next);
        writeCache('sync_shops', shopsNext);
        return next;
      });
      clearCache('shops_list');
      clearCache(`shop_detail:${shop.id}`);
      notify(`${shop.name} കഴിഞ്ഞു · Next: ${shortDate(data.next_due_date)}`);
      load({ silent: true });
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setMarkingId(null);
    }
  };

  // Quick custom-day / date reminder editor
  const openReminder = (shop) => {
    setRemShop(shop);
    setRemDays(String(shop.reminder_days || 26));
    setRemDate(shop.next_visit_date || '');
  };

  const saveReminder = async (e) => {
    e.preventDefault();
    if (!remShop || savingRem) return;
    setSavingRem(true);
    try {
      const daysNum = Math.max(1, Number(remDays || 26));
      const { data } = await api.patch(`/shops/${remShop.id}/`, {
        reminder_days: daysNum,
        next_visit_date: remDate || null,
      });
      notify(
        remDate
          ? `${remShop.name}: reminder ${shortDate(remDate)}-ന് set ചെയ്തു`
          : `${remShop.name}: ഓരോ ${daysNum} ദിവസത്തിലും reminder set ചെയ്തു`
      );
      setSummary((prev) => {
        if (!prev?.shops) return prev;
        const shopsNext = prev.shops.map((s) =>
          Number(s.id) === Number(remShop.id)
            ? {
                ...s,
                reminder_days: data.reminder_days ?? daysNum,
                next_visit_date: data.next_visit_date ?? (remDate || null),
                next_due_date: data.next_due_date ?? s.next_due_date,
                days_overdue: data.days_overdue ?? s.days_overdue,
                is_overdue: (data.days_overdue ?? 0) > 0,
                is_due: data.is_due ?? s.is_due,
              }
            : s
        );
        const next = { ...prev, shops: shopsNext };
        writeCache('today_summary', next);
        writeCache('sync_shops', shopsNext);
        return next;
      });
      clearCache('shops_list');
      clearCache(`shop_detail:${remShop.id}`);
      setRemShop(null);
      load({ silent: true });
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSavingRem(false);
    }
  };

  const renderDueBadge = (s) => {
    if (Number(s.days_overdue || 0) > 0) {
      return (
        <span className="inline-flex items-center rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
          Overdue {s.days_overdue}d
        </span>
      );
    }
    if (s.is_due) {
      return (
        <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
          Due today
        </span>
      );
    }
    if (pinnedSet.has(Number(s.id))) {
      return (
        <span className="inline-flex items-center rounded-full bg-brand-100 px-2 py-0.5 text-[10px] font-bold text-brand-800">
          Queued
        </span>
      );
    }
    return null;
  };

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
            overdueCount > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/25 px-2.5 py-0.5 font-semibold text-rose-100">
                <AlertCircle className="h-3.5 w-3.5" /> {overdueCount} overdue
              </span>
            ) : dueCount > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/25 px-2.5 py-0.5 font-semibold text-amber-100">
                {dueCount} due today
              </span>
            ) : (
              <span className="text-gold-200">എല്ലാം സമയത്ത്</span>
            )
          ) : null}
        </div>
      </div>

      {/* Quick Search Any Shop */}
      {shops.length > 0 && (
        <div className="space-y-2">
          <div className="relative">
            <Search className="absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
            <input
              className="input py-2.5 pl-10 pr-9 text-sm"
              placeholder="Quick search any shop..."
              value={quickSearch}
              onChange={(e) => setQuickSearch(e.target.value)}
            />
            {quickSearch && (
              <button
                type="button"
                onClick={() => setQuickSearch('')}
                className="absolute right-2.5 top-2.5 rounded-full p-0.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          {quickSearch.trim() && (
            <div className="card divide-y divide-slate-100 overflow-hidden">
              {shops
                .filter((s) => {
                  const q = quickSearch.trim().toLowerCase();
                  return (
                    (s.name || '').toLowerCase().includes(q) ||
                    (s.place || '').toLowerCase().includes(q)
                  );
                })
                .slice(0, 8)
                .map((s) => (
                  <Link
                    key={s.id}
                    to={`/shops/${s.id}`}
                    className="flex items-center justify-between px-4 py-3 hover:bg-slate-50"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold text-slate-900">{s.name}</p>
                      <p className="text-xs text-slate-500">{s.place}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`text-xs font-bold ${Number(s.outstanding_balance || 0) > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                        {money(Math.abs(Number(s.outstanding_balance || 0)))}
                      </span>
                      <ChevronRight className="h-4 w-4 text-slate-400" />
                    </div>
                  </Link>
                ))}
              {shops.filter((s) => {
                const q = quickSearch.trim().toLowerCase();
                return (s.name || '').toLowerCase().includes(q) || (s.place || '').toLowerCase().includes(q);
              }).length === 0 && (
                <p className="px-4 py-3 text-center text-xs text-slate-400">No matching shops.</p>
              )}
            </div>
          )}
        </div>
      )}

      {isAdmin && (stockInfo?.low_stock_count ?? 0) > 0 && (
        <Link
          to="/stock?low=1"
          className="flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs font-bold text-amber-900 hover:bg-amber-100"
        >
          <span>{stockInfo.low_stock_count} product(s) low stock — ഇപ്പോൾ Stock ചേർക്കാൻ ടാപ്പ് ചെയ്യുക</span>
          <ChevronRight className="h-4 w-4 shrink-0" />
        </Link>
      )}

      {loading ? (
        <SkeletonRows rows={4} />
      ) : loadError && !summary ? (
        <div className="card space-y-3 p-8 text-center">
          <AlertCircle className="mx-auto h-8 w-8 text-rose-500" />
          <p className="text-sm font-bold text-slate-900">Could not load today&apos;s data</p>
          <p className="text-xs text-slate-500">Internet connection check ചെയ്ത് വീണ്ടും ശ്രമിക്കുക.</p>
          <button type="button" onClick={() => load()} className="btn-primary px-5 py-2.5 text-sm">
            Retry
          </button>
        </div>
      ) : (
        <>
          {/* First-time Setup Card (shown until all 3 steps are done) */}
          {isAdmin && !setupDone && (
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

          {/* Empty state when no shops exist */}
          {!shops.length ? (
            <div className="card p-8 text-center">
              <p className="text-base font-bold text-slate-800">Shops ഒന്നുമില്ല</p>
              <p className="mt-1 text-sm text-slate-500">
                {canSell ? 'ആദ്യം ഒരു shop ചേർക്കുക.' : 'Admin / Sales ടീം shops ചേർത്താൽ ഇവിടെ കാണാം.'}
              </p>
              {canSell && (
                <Link to="/more" className="btn-primary mt-4 px-6 py-3 text-base">
                  Shop ചേർക്കുക
                </Link>
              )}
            </div>
          ) : (
            <>
              {/* Reorder / Custom Queue Bar */}
              <div className="flex items-center justify-between gap-2 px-0.5">
                <div className="min-w-0">
                  <p className="text-xs font-bold uppercase tracking-wider text-brand-900">
                    Visit Queue ({frontQueue.length})
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {reorderMode
                      ? 'Up / Down അമർത്തി custom order set ചെയ്യാം'
                      : 'Due ആയവ പൂർത്തിയാകുന്നത് വരെ മുകളിൽ തന്നെ നിൽക്കും'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {hasCustomOrder && reorderMode && (
                    <button
                      type="button"
                      onClick={resetQueue}
                      className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-600"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Reset
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setReorderMode((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition ${
                      reorderMode
                        ? 'bg-brand-800 text-white'
                        : 'border border-slate-200 bg-white text-brand-900 hover:bg-slate-50'
                    }`}
                  >
                    <ArrowUpDown className="h-3.5 w-3.5" />
                    {reorderMode ? 'Done' : 'Queue'}
                  </button>
                </div>
              </div>

              {/* #1 Highlighted Next Shop */}
              {nextShop && (
                <div className="card border-brand-600 bg-white p-4 ring-2 ring-brand-500/15">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-xs font-bold uppercase tracking-wider text-gold-600">
                        അടുത്ത shop · #1
                      </p>
                      {renderDueBadge(nextShop)}
                    </div>
                    <div className="flex items-center gap-1">
                      {canSell && (
                        <button
                          type="button"
                          onClick={() => openReminder(nextShop)}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-200"
                          title="Set custom reminder days"
                        >
                          <Clock className="h-3.5 w-3.5" />
                          {nextShop.reminder_days || 26}d
                        </button>
                      )}
                      {!nextShop.is_due && pinnedSet.has(Number(nextShop.id)) && (
                        <button
                          type="button"
                          onClick={() => unpinShop(nextShop)}
                          className="rounded-lg bg-slate-100 p-1 text-slate-500 hover:bg-slate-200"
                          title="Remove from front queue"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="mt-1.5 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h2 className="truncate text-xl font-bold text-brand-900">{nextShop.name}</h2>
                      <p className="text-sm text-slate-500">
                        {nextShop.place}
                        {nextShop.route_name && nextShop.route_name !== 'Other' ? ` · ${nextShop.route_name}` : ''}
                      </p>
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

                  {reorderMode ? (
                    <div className="mt-3 flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
                      <span className="mr-auto text-xs font-semibold text-slate-500">Position #1</span>
                      <button
                        type="button"
                        disabled
                        className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 text-slate-300"
                      >
                        <ArrowUp className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={frontQueue.length <= 1}
                        onClick={() => moveInFrontQueue(nextShop.id, 1)}
                        className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-800 text-white disabled:opacity-30"
                        aria-label="Move down"
                      >
                        <ArrowDown className="h-4 w-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="mt-4 grid grid-cols-[1fr_auto] gap-2">
                      <Link
                        to={`/shops/${nextShop.id}`}
                        className="btn-primary py-3.5 text-base font-bold"
                      >
                        <Play className="h-4 w-4 fill-current" /> Start visit
                      </Link>
                      <button
                        type="button"
                        disabled={markingId === nextShop.id}
                        onClick={() => handleMarkDone(nextShop)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3.5 text-sm font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {markingId === nextShop.id ? '...' : 'Done'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Remaining Sticky / Queued Visits */}
              {restQueue.length > 0 && (
                <div className="space-y-2">
                  {restQueue.map((s, rIdx) => {
                    const qIdx = rIdx + 1;
                    const isPinnedOnly = !s.is_due && pinnedSet.has(Number(s.id));
                    return (
                      <div
                        key={s.id}
                        className="card flex items-center justify-between gap-2 p-3"
                      >
                        <Link
                          to={`/shops/${s.id}`}
                          className="flex min-w-0 flex-1 items-center gap-2.5"
                        >
                          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-xs font-bold ${
                            Number(s.days_overdue || 0) > 0
                              ? 'bg-rose-100 text-rose-700'
                              : s.is_due
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-brand-50 text-brand-800'
                          }`}>
                            {qIdx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="truncate text-sm font-bold text-slate-900">{s.name}</p>
                              {renderDueBadge(s)}
                            </div>
                            <p className="truncate text-[11px] text-slate-500">
                              {s.place} · Every {s.reminder_days || 26}d
                            </p>
                          </div>
                          <div className="shrink-0 text-right">
                            <p className={`text-sm font-bold ${s.outstanding_balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                              {money(Math.abs(Number(s.outstanding_balance || 0)))}
                            </p>
                            {Number(s.outstanding_balance || 0) < 0 && (
                              <p className="text-[10px] font-semibold text-emerald-700">Advance</p>
                            )}
                          </div>
                        </Link>

                        {reorderMode ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => moveInFrontQueue(s.id, -1)}
                              className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-800 text-white"
                              aria-label="Move up"
                            >
                              <ArrowUp className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              disabled={qIdx >= frontQueue.length - 1}
                              onClick={() => moveInFrontQueue(s.id, 1)}
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 disabled:opacity-30"
                              aria-label="Move down"
                            >
                              <ArrowDown className="h-4 w-4" />
                            </button>
                            {isPinnedOnly && (
                              <button
                                type="button"
                                onClick={() => unpinShop(s)}
                                className="flex h-9 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-500"
                                title="Remove from queue"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        ) : (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              disabled={markingId === s.id}
                              onClick={() => handleMarkDone(s)}
                              className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 disabled:opacity-40"
                              title="Mark visit done"
                              aria-label={`Mark ${s.name} done`}
                            >
                              <Check className="h-4 w-4" />
                            </button>
                            <Link to={`/shops/${s.id}`} className="text-slate-400">
                              <ChevronRight className="h-4 w-4" />
                            </Link>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* All caught up message when no due or queued visits remain */}
              {frontQueue.length === 0 && (
                <div className="card border-emerald-200 bg-emerald-50/50 p-5 text-center">
                  <CheckCircle2 className="mx-auto mb-1.5 h-7 w-7 text-emerald-600" />
                  <p className="text-sm font-bold text-emerald-900">ഇന്നത്തെ visit എല്ലാം കഴിഞ്ഞു!</p>
                  <p className="mt-0.5 text-xs text-emerald-800/80">
                    താഴെയുള്ള ഏതെങ്കിലും shop-ൽ <strong>▲</strong> അമർത്തി വീണ്ടും queue-ലേക്ക് കൊണ്ടുവരാം.
                  </p>
                </div>
              )}

              {/* Upcoming / Other Shops (one-tap ▲ to pull up to front queue without setting custom days!) */}
              {upcoming.length > 0 && (
                <div className="space-y-2 pt-2">
                  <div className="flex items-center justify-between px-1">
                    <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Upcoming Shops ({upcoming.length})
                    </p>
                    <p className="text-[11px] text-slate-400">
                      {canSell ? '▲ മുകളിലേക്ക് · ⏱ Days' : '▲ മുകളിലേക്ക്'}
                    </p>
                  </div>

                  {upcoming.map((s) => (
                    <div
                      key={s.id}
                      className="card flex items-center justify-between gap-2 p-3"
                    >
                      <Link
                        to={`/shops/${s.id}`}
                        className="flex min-w-0 flex-1 items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-slate-900">{s.name}</p>
                          <p className="truncate text-[11px] text-slate-500">
                            {s.place}
                            {s.next_due_date ? ` · Next: ${shortDate(s.next_due_date)}` : ''}
                            {` (${s.reminder_days || 26}d)`}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className={`text-sm font-bold ${s.outstanding_balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                            {money(Math.abs(Number(s.outstanding_balance || 0)))}
                          </p>
                          {Number(s.outstanding_balance || 0) < 0 && (
                            <p className="text-[10px] font-semibold text-emerald-700">Advance</p>
                          )}
                        </div>
                      </Link>

                      <div className="flex shrink-0 items-center gap-1">
                        {canSell && (
                          <button
                            type="button"
                            onClick={() => openReminder(s)}
                            className="flex h-9 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200"
                            title="Set custom reminder days"
                            aria-label={`Set reminder for ${s.name}`}
                          >
                            <Clock className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => bringToTop(s)}
                          className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-50 text-brand-800 hover:bg-brand-100"
                          title="Bring to top of visit queue"
                          aria-label={`Move ${s.name} to top`}
                        >
                          <ArrowUp className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Completed Today */}
              {completedToday.length > 0 && (
                <div className="space-y-2 pt-2">
                  <p className="px-1 text-xs font-bold uppercase tracking-wider text-emerald-800">
                    Completed Today ({completedToday.length})
                  </p>
                  {completedToday.map((s) => (
                    <Link
                      key={s.id}
                      to={`/shops/${s.id}`}
                      className="card flex items-center justify-between gap-3 border-emerald-200 bg-emerald-50/40 p-3"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-800">
                          <CheckCircle2 className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-slate-900">{s.name}</p>
                          <p className="text-[11px] text-emerald-800">
                            Next reminder: {shortDate(s.next_due_date)} ({s.reminder_days || 26}d)
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1 text-right">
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
              )}
            </>
          )}
        </>
      )}

      {/* Quick Custom Reminder Days Modal */}
      <Modal
        open={Boolean(remShop)}
        onClose={() => !savingRem && setRemShop(null)}
        title="Custom Visit Reminder"
        subtitle={remShop ? remShop.name : ''}
      >
        <form onSubmit={saveReminder} className="space-y-4">
          <div>
            <label className="label">ഓരോ എത്ര ദിവസം കൂടുമ്പോഴും? (Recurring Days)</label>
            <div className="mb-2 grid grid-cols-6 gap-1.5">
              {['1', '3', '7', '14', '26', '30'].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => { setRemDays(d); setRemDate(''); }}
                  className={`rounded-xl py-2 text-xs font-bold ${
                    remDays === d && !remDate ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {d === '1' ? 'Daily' : `${d}d`}
                </button>
              ))}
            </div>
            <input
              type="number"
              min="1"
              max="365"
              required
              className="input py-2.5 text-base"
              value={remDays}
              onChange={(e) => { setRemDays(e.target.value); setRemDate(''); }}
            />
          </div>
          {String(remDays).trim() !== '1' ? (
            <div>
              <label className="label">അല്ലെങ്കിൽ പ്രത്യേക തീയതി (Optional Exact Date)</label>
              <input
                type="date"
                className="input py-2.5 text-base"
                value={remDate}
                onChange={(e) => setRemDate(e.target.value)}
              />
              {remDate && (
                <button
                  type="button"
                  onClick={() => setRemDate('')}
                  className="mt-1 text-xs font-semibold text-brand-700 hover:underline"
                >
                  Clear exact date (use every {remDays || 26} days)
                </button>
              )}
            </div>
          ) : (
            <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
              ദിവസവും (Every day) · പ്രത്യേക date ആവശ്യമില്ല.
            </p>
          )}
          <button
            type="submit"
            disabled={savingRem}
            className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50"
          >
            {savingRem ? 'Saving...' : 'Save Reminder'}
          </button>
        </form>
      </Modal>
    </div>
  );
}
