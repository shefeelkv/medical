import React, { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { CalendarCheck, Store, Boxes, Menu, Leaf, LogOut, WifiOff, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api } from '../lib/api';
import { getQueuedOrders, removeQueuedOrder, saveCache } from '../lib/offlineDb';
import { clearCache, writeCache } from '../lib/swrCache';
import NotificationBell from './NotificationBell';

const NAV_ITEMS = [
  { to: '/', label: 'Today', icon: CalendarCheck, end: true },
  { to: '/shops', label: 'Shops', icon: Store },
  { to: '/stock', label: 'Stock', icon: Boxes },
  { to: '/more', label: 'More', icon: Menu },
];

export default function Layout() {
  const { user, logout } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();
  const [online, setOnline] = useState(navigator.onLine);
  const [queueCount, setQueueCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const syncOffline = async (force = false) => {
    if (!navigator.onLine) return;
    setSyncing(true);
    try {
      const queued = await getQueuedOrders();
      if (queued.length > 0) {
        const { data } = await api.post('/orders/sync_offline/', { orders: queued });
        let synced = 0;
        let conflicts = 0;
        for (const res of data.results || []) {
          if (res.status === 'synced' || res.status === 'duplicate') {
            await removeQueuedOrder(res.client_offline_id);
            synced += 1;
          } else {
            conflicts += 1;
          }
        }
        if (synced > 0) notify(`Synced ${synced} offline order(s)`);
        if (conflicts > 0) notify(`${conflicts} order(s) need review`, 'error');
      }
      const lastSync = Number(localStorage.getItem('last_snapshot_sync_at') || 0);
      if (force || queued.length > 0 || Date.now() - lastSync > 1800000) {
        const [sRes, pRes, rRes, oRes] = await Promise.all([
          api.get('/shops/sync_snapshot/'),
          api.get('/products/sync_snapshot/'),
          api.get('/routes/?page_size=100'),
          api.get('/orders/?pending=1&page_size=200'),
        ]);
        const prodList = pRes.data.products || [];
        const priceAll = pRes.data.shop_prices || {};
        await saveCache('shops', sRes.data);
        await saveCache('products', prodList);
        await saveCache('shop_prices', priceAll);
        await saveCache('routes', rRes.data.results || rRes.data);
        writeCache('sync_shops', sRes.data);
        writeCache('shops_list', sRes.data);
        writeCache('sync_products', prodList);
        writeCache('sync_shop_prices', priceAll);

        const pendOrders = (oRes.data?.results || oRes.data || []).filter(
          (o) =>
            ['CONFIRMED', 'PENDING_DELIVERY', 'PARTIALLY_DELIVERED'].includes(o.status) &&
            (o.total_pending_base || 0) > 0
        );
        writeCache('deliveries_pending', pendOrders);
        const byShop = {};
        for (const o of pendOrders) {
          const sid = String(o.shop);
          if (!byShop[sid]) byShop[sid] = [];
          byShop[sid].push(o);
        }
        clearCache('pending_orders:');
        for (const [sid, list] of Object.entries(byShop)) {
          writeCache(`pending_orders:${sid}`, list);
        }
        localStorage.setItem('last_snapshot_sync_at', String(Date.now()));
      }
      const remaining = await getQueuedOrders();
      setQueueCount(remaining.length);
    } catch {
      // background sync silently retries later
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    getQueuedOrders().then((q) => setQueueCount(q.length)).catch(() => {});
    const deferTimer = setTimeout(() => syncOffline(false), 6000);
    const onOnline = () => {
      setOnline(true);
      syncOffline(false);
    };
    const onOffline = () => setOnline(false);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        const lastSync = Number(localStorage.getItem('last_snapshot_sync_at') || 0);
        if (Date.now() - lastSync > 1800000) {
          syncOffline(false);
        }
      }
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);
    const interval = setInterval(() => {
      getQueuedOrders().then((q) => setQueueCount(q.length)).catch(() => {});
    }, 15000);
    return () => {
      clearTimeout(deferTimer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(interval);
    };
  }, []);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-56 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-16 items-center justify-between border-b border-slate-100 px-4">
          <img src="/logo.png" alt="MY SYNERGY" className="h-7 w-auto max-w-[150px] object-contain" />
          <NotificationBell compact />
        </div>

        <nav className="flex-1 space-y-1.5 px-3 py-4">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-xl px-4 py-3 text-base font-semibold transition ${
                  isActive
                    ? 'bg-brand-50 text-brand-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`
              }
            >
              <Icon className="h-5 w-5 shrink-0" />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="border-t border-slate-100 p-4">
          {(!online || queueCount > 0) && (
            <button
              onClick={() => syncOffline(true)}
              disabled={syncing || !online}
              className="mb-3 flex w-full items-center justify-center gap-1.5 rounded-xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800"
            >
              {syncing ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <WifiOff className="h-3.5 w-3.5" />}
              {!online ? `Offline (${queueCount})` : `Sync ${queueCount} draft(s)`}
            </button>
          )}
          <p className="mb-2 truncate text-xs font-medium text-slate-500">
            {user?.full_name || user?.username}
          </p>
          <button
            onClick={handleLogout}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 hover:text-rose-600"
          >
            <LogOut className="h-4 w-4" /> Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="lg:pl-56">
        <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-slate-200/80 bg-white/95 px-4 backdrop-blur lg:hidden">
          <div className="flex items-center">
            <img src="/logo.png" alt="MY SYNERGY" className="h-8 w-auto max-w-[190px] object-contain" />
          </div>

          <div className="flex items-center gap-2">
            {(!online || queueCount > 0) && (
              <button
                onClick={() => syncOffline(true)}
                disabled={syncing || !online}
                className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-800"
              >
                {syncing ? <RefreshCw className="h-3 w-3 animate-spin" /> : <WifiOff className="h-3 w-3" />}
                {!online ? 'Offline' : `Sync ${queueCount}`}
              </button>
            )}
            <NotificationBell compact />
          </div>
        </header>

        <main className="mx-auto max-w-3xl px-4 py-4 pb-28 lg:py-6 lg:pb-10">
          <Outlet />
        </main>
      </div>

      {/* Bottom Navigation: Today | Shops | Stock | More */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-slate-200 bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-2px_10px_rgba(10,41,31,0.05)] lg:hidden">
        {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              `flex flex-col items-center justify-center gap-1 py-2.5 text-xs font-semibold transition ${
                isActive ? 'text-brand-800' : 'text-slate-500'
              }`
            }
          >
            <Icon className="h-6 w-6" />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
