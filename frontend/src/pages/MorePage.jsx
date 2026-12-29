import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  TrendingUp,
  Wallet,
  BarChart3,
  Route as RouteIcon,
  Truck,
  CheckSquare,
  Package,
  ShieldCheck,
  RotateCcw,
  Download,
  Database,
  LogOut,
  Plus,
  Pencil,
  Bell,
  BellRing,
  ChevronRight,
  Trash2,
  Search,
  Printer,
  Globe,
} from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { removeCacheKey, saveCache } from '../lib/offlineDb';
import { printViaBluetoothBle, printViaBrowser58mm } from '../lib/thermalPrint';
import {
  disablePushNotifications,
  enablePushNotifications,
  getPushState,
  sendTestNotification,
} from '../lib/push';
import { clearCache, readCache, writeCache } from '../lib/swrCache';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { todayISO } from '../lib/format';
import { Modal } from '../components/UI';

export default function MorePage() {
  const { logout, hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const canSell = hasRole('ADMIN', 'SALES');
  const { notify } = useToast();
  const navigate = useNavigate();

  const [shops, setShops] = useState(() => readCache('shops_list') || []);
  const [shopSearch, setShopSearch] = useState('');
  const [products, setProducts] = useState(() => readCache('products_list') || []);
  const [showShopModal, setShowShopModal] = useState(false);
  const [editingShop, setEditingShop] = useState(null);
  const [shopForm, setShopForm] = useState({
    name: '', place: '', phone: '', opening_balance: '0', reminder_days: '26',
  });
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [retForm, setRetForm] = useState({ shop: '', product: '', qty: '1', unit_price: '', restock: true });
  const [returnEligible, setReturnEligible] = useState({ shops: [], items_by_shop: {} });
  const [returnLoading, setReturnLoading] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [savingShop, setSavingShop] = useState(false);
  const [savingReturn, setSavingReturn] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [pushState, setPushState] = useState({ supported: false, configured: false, permission: 'default', subscribed: false });
  const [pushBusy, setPushBusy] = useState(false);

  const load = async () => {
    try {
      const [sRes, pRes] = await Promise.all([
        api.get('/shops/?page_size=200&is_active=true'),
        api.get('/products/?page_size=200'),
      ]);
      const sList = sRes.data.results || sRes.data;
      const pList = pRes.data.results || pRes.data;
      setShops(sList);
      setProducts(pList);
      writeCache('shops_list', sList);
      writeCache('sync_shops', sList);
      saveCache('shops', sList).catch(() => {});
      writeCache('products_list', pList);
    } catch {
      // keep cached data on failure
    }
  };

  useEffect(() => {
    load();
    getPushState().then(setPushState).catch(() => {});
  }, []);

  const handleTogglePush = async () => {
    setPushBusy(true);
    try {
      if (pushState.subscribed) {
        await disablePushNotifications();
        notify('Notifications disabled on this phone');
      } else {
        await enablePushNotifications();
        notify('Phone notifications enabled!');
      }
      setPushState(await getPushState());
    } catch (err) {
      notify(err?.response?.data?.detail || err?.message || 'Could not update notifications', 'error');
    } finally {
      setPushBusy(false);
    }
  };

  const handleTestPush = async () => {
    setPushBusy(true);
    try {
      await sendTestNotification();
      notify('Test notification sent — check your notification bar!');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setPushBusy(false);
    }
  };

  const openAddShop = () => {
    setEditingShop(null);
    setShopForm({ name: '', place: '', phone: '', opening_balance: '0', reminder_days: '26' });
    setShowShopModal(true);
  };

  const openEditShop = (s) => {
    setEditingShop(s);
    setShopForm({
      name: s.name,
      place: s.place,
      phone: s.phone,
      opening_balance: String(s.opening_balance || 0),
      reminder_days: String(s.reminder_days || 26),
    });
    setShowShopModal(true);
  };

  const saveShop = async (e) => {
    e.preventDefault();
    if (savingShop) return;
    setSavingShop(true);
    try {
      if (editingShop) {
        await api.patch(`/shops/${editingShop.id}/`, {
          name: shopForm.name,
          place: shopForm.place,
          phone: shopForm.phone,
          reminder_days: Number(shopForm.reminder_days || 26),
        });
        notify('Shop updated');
      } else {
        await api.post('/shops/', {
          name: shopForm.name,
          place: shopForm.place,
          phone: shopForm.phone,
          opening_balance: Number(shopForm.opening_balance || 0),
          reminder_days: Number(shopForm.reminder_days || 26),
        });
        notify('Shop added');
      }
      setShowShopModal(false);
      clearCache('shops_list');
      clearCache('sync_shops');
      clearCache('today_summary');
      removeCacheKey('shops');
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSavingShop(false);
    }
  };

  const deleteShop = async (shop) => {
    const ok = window.confirm(
      `Delete "${shop.name}"?\n\nIf this shop has past orders/payments/ledger history, it will be deactivated safely instead of removed.`
    );
    if (!ok) return;
    try {
      const { data } = await api.delete(`/shops/${shop.id}/`);
      notify(data?.detail || `${shop.name} deleted.`);
      setShowShopModal(false);
      setEditingShop(null);
      clearCache('shops_list');
      clearCache('sync_shops');
      clearCache('today_summary');
      removeCacheKey('shops');
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const openReturnModal = async () => {
    setRetForm({ shop: '', product: '', qty: '1', unit_price: '', restock: true });
    setShowReturnModal(true);
    setReturnLoading(true);
    try {
      const { data } = await api.get('/finance/returns/eligible/');
      setReturnEligible(data || { shops: [], items_by_shop: {} });
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setReturnLoading(false);
    }
  };

  const saveReturn = async (e) => {
    e.preventDefault();
    if (savingReturn) return;
    setSavingReturn(true);
    try {
      const p = products.find((x) => Number(x.id) === Number(retForm.product));
      const price = retForm.unit_price ? Number(retForm.unit_price) : Number(p?.default_selling_price || 0);
      await api.post('/finance/returns/', {
        shop: Number(retForm.shop),
        return_date: todayISO(),
        reason: 'Shop return',
        items: [{
          product: Number(retForm.product),
          base_quantity: Number(retForm.qty),
          unit_price: price,
          restock: retForm.restock,
        }],
      });
      notify('Return saved & credited');
      clearCache('shops_list');
      clearCache('today_summary');
      clearCache('stock_summary');
      clearCache('sync_products');
      clearCache(`shop_history:${retForm.shop}`);
      setShowReturnModal(false);
      setRetForm({ shop: '', product: '', qty: '1', unit_price: '', restock: true });
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSavingReturn(false);
    }
  };

  const runBackup = async () => {
    if (backingUp) return;
    setBackingUp(true);
    try {
      const { data } = await api.post('/audit/backups/run_backup/');
      notify(`Backup verified: ${data.filename}`);
    } catch (err) {
      notify(extractErrorMessage(err), 'info');
    } finally {
      setBackingUp(false);
    }
  };

  const exportExcel = async (type) => {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await api.get(`/reports/${type}/?export=excel`, { responseType: 'blob' });
      const url = window.URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${type}_${todayISO()}.xlsx`;
      a.click();
      window.URL.revokeObjectURL(url);
      notify('Export downloaded');
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setExporting(false);
    }
  };

  const menuLinks = [
    ...(isAdmin ? [{ to: '/pnl', label: 'Profit & Loss', sub: 'Admin only', icon: TrendingUp, accent: 'text-gold-600 bg-gold-50' }] : []),
    { to: '/day-close', label: 'Day Close', sub: 'Cash / UPI per user', icon: CheckSquare, accent: 'text-emerald-700 bg-emerald-50' },
    { to: '/deliveries', label: 'Pending Deliveries', sub: 'Undelivered orders', icon: Truck, accent: 'text-amber-700 bg-amber-50' },
    { to: '/expenses', label: 'Expenses', sub: 'Fuel, salary, other', icon: Wallet, accent: 'text-rose-600 bg-rose-50' },
    { to: '/reports', label: 'Reports & Export', sub: 'Excel & PDF', icon: BarChart3, accent: 'text-brand-800 bg-brand-50' },
    { to: '/routes', label: 'Routes', sub: canSell ? 'Shop visit order' : 'View shop visit order', icon: RouteIcon, accent: 'text-brand-800 bg-brand-50' },
    { to: '/products', label: 'Products & Prices', sub: isAdmin ? 'Add, edit, delete' : 'View catalog & prices', icon: Package, accent: 'text-brand-800 bg-brand-50' },
    { to: '/catalog-preview', label: 'Catalog Website', sub: 'Marked for future · Hook ready', icon: Globe, accent: 'text-gold-700 bg-gold-50' },
    ...(isAdmin ? [{ to: '/settings', label: 'Staff, GST & Backups', sub: 'Roles & cloud status', icon: ShieldCheck, accent: 'text-slate-700 bg-slate-100' }] : []),
  ];

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold text-brand-900">More</h1>

      {/* Quick Actions */}
      <div className={`grid gap-2.5 ${canSell && isAdmin ? 'grid-cols-2 sm:grid-cols-4' : canSell ? 'grid-cols-3' : 'grid-cols-1'}`}>
        {canSell && (
          <button onClick={openAddShop} className="card flex flex-col items-center gap-1.5 p-4 text-center active:scale-[0.98]">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-800">
              <Plus className="h-5 w-5" />
            </div>
            <span className="text-xs font-bold text-slate-900">Add Shop</span>
          </button>
        )}

        {canSell && (
          <button onClick={openReturnModal} className="card flex flex-col items-center gap-1.5 p-4 text-center active:scale-[0.98]">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
              <RotateCcw className="h-5 w-5" />
            </div>
            <span className="text-xs font-bold text-slate-900">Returns</span>
          </button>
        )}

        {isAdmin && (
          <button onClick={runBackup} disabled={backingUp} className="card flex flex-col items-center gap-1.5 p-4 text-center active:scale-[0.98] disabled:opacity-50">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-700">
              <Database className="h-5 w-5" />
            </div>
            <span className="text-xs font-bold text-slate-900">{backingUp ? 'Saving...' : 'Backup'}</span>
          </button>
        )}

        <button onClick={() => exportExcel('outstanding_credit')} disabled={exporting} className="card flex flex-col items-center gap-1.5 p-4 text-center active:scale-[0.98] disabled:opacity-50">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
            <Download className="h-5 w-5" />
          </div>
          <span className="text-xs font-bold text-slate-900">{exporting ? 'Exporting...' : 'Export Credit'}</span>
        </button>
      </div>

      {/* Module Links */}
      <div className="card divide-y divide-slate-100 overflow-hidden">
        {menuLinks.map(({ to, label, sub, icon: Icon, accent }) => (
          <Link key={to} to={to} className="flex items-center justify-between px-4 py-3.5 hover:bg-slate-50">
            <div className="flex items-center gap-3">
              <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${accent}`}>
                <Icon className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-900">{label}</p>
                <p className="text-xs text-slate-500">{sub}</p>
              </div>
            </div>
            <ChevronRight className="h-4 w-4 text-slate-400" />
          </Link>
        ))}
      </div>

      {/* Edit Shops & Reminder Days (Sales & Admin only) */}
      {canSell && (
        <div className="card overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-gold-500" />
              <h2 className="text-sm font-bold text-brand-900">Edit Shops & Reminder Days</h2>
            </div>
            <span className="text-xs font-semibold text-slate-400">{shops.length}</span>
          </div>
          {shops.length > 0 && (
            <div className="border-b border-slate-100 px-3 py-2">
              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  className="input py-2 pl-9 text-xs"
                  placeholder="Search shop name or place..."
                  value={shopSearch}
                  onChange={(e) => setShopSearch(e.target.value)}
                />
              </div>
            </div>
          )}
          <div className="divide-y divide-slate-100">
            {shops
              .filter((s) => {
                const q = shopSearch.trim().toLowerCase();
                if (!q) return true;
                return (
                  (s.name || '').toLowerCase().includes(q) ||
                  (s.place || '').toLowerCase().includes(q)
                );
              })
              .map((s) => (
              <button
                key={s.id}
                onClick={() => openEditShop(s)}
                className="flex w-full items-center justify-between px-4 py-3.5 text-left hover:bg-slate-50"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold text-slate-900">
                    {s.name}{' '}
                    {s.is_active === false && (
                      <span className="ml-1 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                        Inactive
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-slate-500">{s.place} · Every {s.reminder_days || 26} days</p>
                </div>
                <Pencil className="h-4 w-4 shrink-0 text-slate-400" />
              </button>
            ))}
            {!shops.length && (
              <div className="px-4 py-6 text-center text-xs text-slate-400">
                No shops yet. Tap &ldquo;Add Shop&rdquo; above to get started.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Phone Push Notifications */}
      <div className="card space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${pushState.subscribed ? 'bg-emerald-50 text-emerald-700' : 'bg-brand-50 text-brand-800'}`}>
              <BellRing className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-900">Phone Notifications</p>
              <p className="text-xs text-slate-500">
                {!pushState.supported
                  ? 'On iPhone, open in Safari → Share → Add to Home Screen to enable notifications.'
                  : pushState.permission === 'denied'
                    ? 'Notifications are blocked in browser settings. Allow them and try again.'
                    : !pushState.configured
                      ? 'Server VAPID keys setup is pending.'
                      : pushState.subscribed
                        ? 'Orders, Delivery, Payment, Low Stock & 8:30 AM daily reminders are ON.'
                        : 'Enable to receive alerts in your notification bar even when the app is closed.'}
              </p>
            </div>
          </div>
          {pushState.subscribed && (
            <span className="shrink-0 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-bold text-emerald-800">
              ON
            </span>
          )}
        </div>
        {pushState.supported && pushState.configured && (
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pushBusy || pushState.permission === 'denied'}
              onClick={handleTogglePush}
              className={pushState.subscribed ? 'btn-secondary flex-1 py-2.5 text-xs font-bold' : 'btn-primary flex-1 py-2.5 text-xs font-bold'}
            >
              {pushBusy ? 'Please wait...' : pushState.subscribed ? 'Disable Notifications' : 'Enable Notifications'}
            </button>
            {pushState.subscribed && (
              <button
                type="button"
                disabled={pushBusy}
                onClick={handleTestPush}
                className="btn-gold px-4 py-2.5 text-xs font-bold"
              >
                Test
              </button>
            )}
          </div>
        )}
      </div>

      {/* Mini Bluetooth Printer Test */}
      <div className="card flex items-center justify-between gap-3 p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
            <Printer className="h-5 w-5" />
          </div>
          <div>
            <p className="text-sm font-bold text-slate-900">Mini Bluetooth Printer (58mm)</p>
            <p className="text-xs text-slate-500">Test thermal printer connection before going to shops.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={async () => {
            const sampleBill = {
              date: todayISO(),
              shop_name: 'Test Print - MY SYNERGY',
              delivery_number: 'TEST-01',
              delivered_items: [
                { name: 'Neelamari 40gm', qty: 1, unit_type: 'PIECE', unit_price: 50, line_total: 50 },
              ],
              delivered_total: 50,
              old_balance: 0,
              amount_received: 50,
              new_balance: 0,
            };
            try {
              if (navigator.bluetooth) {
                await printViaBluetoothBle(sampleBill);
                notify('Test print sent via Bluetooth!');
              } else {
                printViaBrowser58mm(sampleBill);
              }
            } catch (err) {
              if (String(err?.message || '').toLowerCase().includes('cancel')) return;
              printViaBrowser58mm(sampleBill);
            }
          }}
          className="btn-secondary shrink-0 px-3.5 py-2 text-xs font-bold"
        >
          Test Print
        </button>
      </div>

      <button
        onClick={async () => {
          await logout();
          navigate('/login');
        }}
        className="card flex w-full items-center justify-center gap-2 p-4 text-sm font-bold text-rose-600 hover:bg-rose-50"
      >
        <LogOut className="h-4 w-4" /> Sign Out
      </button>

      {/* Add / Edit Shop Modal */}
      <Modal open={showShopModal} onClose={() => !savingShop && setShowShopModal(false)} title={editingShop ? 'Edit Shop' : 'Add Shop'}>
        <form onSubmit={saveShop} className="space-y-3">
          <div>
            <label className="label">Shop Name *</label>
            <input className="input py-3 text-base" required value={shopForm.name} onChange={(e) => setShopForm({ ...shopForm, name: e.target.value })} />
          </div>
          <div>
            <label className="label">Place *</label>
            <input className="input py-3 text-base" required value={shopForm.place} onChange={(e) => setShopForm({ ...shopForm, place: e.target.value })} />
          </div>
          <div>
            <label className="label">Phone *</label>
            <input className="input py-3 text-base" inputMode="tel" required value={shopForm.phone} onChange={(e) => setShopForm({ ...shopForm, phone: e.target.value })} />
          </div>
          {!editingShop && (
            <div>
              <label className="label">Opening Balance (₹)</label>
              <input type="number" step="0.01" inputMode="decimal" className="input py-3 text-base" value={shopForm.opening_balance} onChange={(e) => setShopForm({ ...shopForm, opening_balance: e.target.value })} />
            </div>
          )}
          <div>
            <label className="label">Reminder Every (days)</label>
            <div className="mb-2 grid grid-cols-4 gap-2">
              {['7', '14', '26', '30'].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setShopForm({ ...shopForm, reminder_days: d })}
                  className={`rounded-xl py-2 text-sm font-bold ${
                    shopForm.reminder_days === d ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {d}d
                </button>
              ))}
            </div>
            <input type="number" min="1" className="input py-2.5 text-base" value={shopForm.reminder_days} onChange={(e) => setShopForm({ ...shopForm, reminder_days: e.target.value })} />
          </div>
          <button type="submit" disabled={savingShop} className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50">
            {savingShop ? 'Saving...' : 'Save Shop'}
          </button>
          {editingShop && isAdmin && editingShop.is_active !== false && (
            <button
              type="button"
              disabled={savingShop}
              onClick={() => deleteShop(editingShop)}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 py-3 text-sm font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" /> Delete Shop
            </button>
          )}
        </form>
      </Modal>

      {/* Return Modal */}
      <Modal open={showReturnModal} onClose={() => !savingReturn && setShowReturnModal(false)} title="Record Return">
        <form onSubmit={saveReturn} className="space-y-3">
          {returnLoading ? (
            <p className="py-4 text-center text-xs text-slate-500">Loading sold items...</p>
          ) : returnEligible.shops.length === 0 ? (
            <p className="rounded-xl bg-amber-50 p-3 text-center text-xs font-semibold text-amber-800">
              No shops with sales / deliveries yet.
            </p>
          ) : (
            <>
              <div>
                <label className="label">Shop *</label>
                <select
                  className="input py-3 text-base"
                  required
                  value={retForm.shop}
                  onChange={(e) => setRetForm({ ...retForm, shop: e.target.value, product: '', unit_price: '' })}
                >
                  <option value="">Select shop...</option>
                  {returnEligible.shops.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Product *</label>
                <select
                  className="input py-3 text-base"
                  required
                  disabled={!retForm.shop}
                  value={retForm.product}
                  onChange={(e) => {
                    const soldList = returnEligible.items_by_shop?.[String(retForm.shop)] || [];
                    const p = soldList.find((x) => Number(x.id) === Number(e.target.value));
                    setRetForm({
                      ...retForm,
                      product: e.target.value,
                      unit_price: p ? String(p.last_price) : '',
                    });
                  }}
                >
                  <option value="">{retForm.shop ? 'Select sold product...' : 'First select a shop...'}</option>
                  {(returnEligible.items_by_shop?.[String(retForm.shop)] || []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} (Sold: {p.sold_qty})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label">Qty *</label>
                  <input type="number" min="1" required className="input py-3 text-base" value={retForm.qty} onChange={(e) => setRetForm({ ...retForm, qty: e.target.value })} />
                </div>
                <div>
                  <label className="label">Price (₹)</label>
                  <input type="number" step="0.01" className="input py-3 text-base" value={retForm.unit_price} onChange={(e) => setRetForm({ ...retForm, unit_price: e.target.value })} />
                </div>
              </div>
              <label className="flex items-center gap-2 py-1 text-sm font-medium text-slate-700">
                <input type="checkbox" className="h-4 w-4" checked={retForm.restock} onChange={(e) => setRetForm({ ...retForm, restock: e.target.checked })} />
                Add back to stock
              </label>
              <button type="submit" disabled={savingReturn} className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50">
                {savingReturn ? 'Saving...' : 'Save Return'}
              </button>
            </>
          )}
        </form>
      </Modal>
    </div>
  );
}
