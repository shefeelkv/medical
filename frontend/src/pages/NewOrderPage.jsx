import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Save, WifiOff, ArrowLeft } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { getCache, queueOfflineOrder } from '../lib/offlineDb';
import { useToast } from '../context/ToastContext';
import { formatCurrency, todayISO } from '../lib/format';
import { PageHeader } from '../components/UI';

export default function NewOrderPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { notify } = useToast();

  const [routes, setRoutes] = useState([]);
  const [shops, setShops] = useState([]);
  const [products, setProducts] = useState([]);
  const [shopPriceMap, setShopPriceMap] = useState({});

  const [routeId, setRouteId] = useState(searchParams.get('route') || '');
  const [shopId, setShopId] = useState(searchParams.get('shop') || '');
  const [orderDate, setOrderDate] = useState(todayISO());
  const [notes, setNotes] = useState('');
  const [mode, setMode] = useState('NEW'); // NEW or ADD_TO_PENDING
  const [pendingOrders, setPendingOrders] = useState([]);
  const [targetOrderId, setTargetOrderId] = useState('');
  const [rows, setRows] = useState([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const loadMaster = async () => {
      if (navigator.onLine) {
        try {
          const [rRes, sRes, pRes] = await Promise.all([
            api.get('/routes/?page_size=100'),
            api.get('/shops/?page_size=200'),
            api.get('/products/?page_size=200'),
          ]);
          setRoutes(rRes.data.results || rRes.data);
          setShops(sRes.data.results || sRes.data);
          setProducts(pRes.data.results || pRes.data);
          const snap = await api.get('/products/sync_snapshot/');
          setShopPriceMap(snap.data.shop_prices || {});
          return;
        } catch {
          // fallback to IndexedDB cache
        }
      }
      const [cRoutes, cShops, cProducts, cPrices] = await Promise.all([
        getCache('routes'),
        getCache('shops'),
        getCache('products'),
        getCache('shop_prices'),
      ]);
      if (cRoutes) setRoutes(cRoutes);
      if (cShops) setShops(cShops);
      if (cProducts) setProducts(cProducts);
      if (cPrices) setShopPriceMap(cPrices);
    };
    loadMaster();
  }, []);

  useEffect(() => {
    if (!shopId || !navigator.onLine) {
      setPendingOrders([]);
      return;
    }
    api
      .get(`/orders/?shop=${shopId}&page_size=20`)
      .then(({ data }) => {
        const list = (data.results || data).filter((o) =>
          ['CONFIRMED', 'PENDING_DELIVERY', 'PARTIALLY_DELIVERED'].includes(o.status)
        );
        setPendingOrders(list);
      })
      .catch(() => setPendingOrders([]));
  }, [shopId]);

  const filteredShops = useMemo(() => {
    if (!routeId) return shops;
    return shops.filter((s) => String(s.route) === String(routeId));
  }, [shops, routeId]);

  const selectedShop = useMemo(
    () => shops.find((s) => String(s.id) === String(shopId)) || null,
    [shops, shopId]
  );

  const getApplicablePrice = (product) => {
    if (!product) return 0;
    const shopOverrides = shopPriceMap[String(shopId)] || shopPriceMap[Number(shopId)] || {};
    const override = shopOverrides[String(product.id)] ?? shopOverrides[Number(product.id)];
    return override !== undefined ? Number(override) : Number(product.default_selling_price);
  };

  const addRow = () => {
    const first = products[0];
    if (!first) return;
    setRows((prev) => [
      ...prev,
      {
        product: first.id,
        unit_type: 'PIECE',
        ordered_qty: 1,
        unit_price: getApplicablePrice(first),
        price_override_reason: '',
      },
    ]);
  };

  const updateRow = (idx, patch) => {
    setRows((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next = { ...row, ...patch };
        if (patch.product !== undefined) {
          const p = products.find((x) => Number(x.id) === Number(patch.product));
          next.unit_price = getApplicablePrice(p);
        }
        return next;
      })
    );
  };

  const subtotal = useMemo(() => {
    return rows.reduce((sum, r) => {
      const p = products.find((x) => Number(x.id) === Number(r.product));
      const conv = r.unit_type === 'BOX' ? Number(p?.box_conversion_qty || 1) : 1;
      const baseQty = Number(r.ordered_qty || 0) * conv;
      return sum + baseQty * Number(r.unit_price || 0);
    }, 0);
  }, [rows, products]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!shopId) return notify('Select a shop first.', 'error');
    if (!rows.length) return notify('Add at least one product.', 'error');

    const payloadItems = rows.map((r) => ({
      product: Number(r.product),
      unit_type: r.unit_type,
      ordered_qty: Number(r.ordered_qty),
      unit_price: Number(r.unit_price),
      price_override_reason: r.price_override_reason || '',
    }));

    setSaving(true);
    try {
      if (mode === 'ADD_TO_PENDING' && targetOrderId) {
        await api.post(`/orders/${targetOrderId}/add_items/`, { items: payloadItems });
        notify('Added items to existing pending order!');
        navigate('/orders');
        return;
      }

      const orderPayload = {
        shop: Number(shopId),
        route: routeId ? Number(routeId) : null,
        order_date: orderDate,
        notes,
        items: payloadItems,
      };

      if (!navigator.onLine) {
        await queueOfflineOrder(orderPayload);
        notify('Saved offline in sync queue. Will sync when online.', 'info');
        navigate('/orders');
        return;
      }

      const { data } = await api.post('/orders/', orderPayload);
      notify(`Order ${data.order_number} saved!`);
      navigate('/orders');
    } catch (err) {
      if (!err.response && !navigator.onLine) {
        await queueOfflineOrder({
          shop: Number(shopId),
          route: routeId ? Number(routeId) : null,
          order_date: orderDate,
          notes,
          items: payloadItems,
        });
        notify('Network lost. Order saved to offline queue.', 'info');
        navigate('/orders');
      } else {
        notify(extractErrorMessage(err), 'error');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <button onClick={() => navigate(-1)} className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-brand-700">
        <ArrowLeft className="h-3.5 w-3.5" /> Back
      </button>

      <PageHeader
        title="Fast Order Entry"
        subtitle="Auto-fetches shop pricing, box-to-piece conversion & supports offline drafts"
      />

      {!navigator.onLine && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-800">
          <WifiOff className="h-4 w-4" /> You are offline. Orders will be queued locally in IndexedDB and synced when internet returns.
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="card grid grid-cols-1 gap-4 p-4 sm:grid-cols-3 sm:p-5">
          <div>
            <label className="label">Route</label>
            <select className="input" value={routeId} onChange={(e) => { setRouteId(e.target.value); setShopId(''); }}>
              <option value="">All Routes</option>
              {routes.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Shop *</label>
            <select className="input" required value={shopId} onChange={(e) => setShopId(e.target.value)}>
              <option value="">Select shop...</option>
              {filteredShops.map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({s.place})</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Order Date</label>
            <input type="date" className="input" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
          </div>

          {selectedShop && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-brand-50/70 px-4 py-3 sm:col-span-3">
              <div>
                <p className="text-sm font-semibold text-slate-900">{selectedShop.name}</p>
                <p className="text-xs text-slate-600">{selectedShop.place} · {selectedShop.phone}</p>
              </div>
              <div className="text-right">
                <p className="text-[11px] uppercase text-slate-500">Current Balance</p>
                <p className={`text-lg font-bold ${selectedShop.outstanding_balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                  {formatCurrency(selectedShop.outstanding_balance)}
                </p>
              </div>
            </div>
          )}

          {pendingOrders.length > 0 && (
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:col-span-3">
              <div className="flex flex-wrap gap-3 text-xs font-medium">
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input type="radio" checked={mode === 'NEW'} onChange={() => setMode('NEW')} />
                  Create a new order
                </label>
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input type="radio" checked={mode === 'ADD_TO_PENDING'} onChange={() => setMode('ADD_TO_PENDING')} />
                  Add products to existing pending order
                </label>
              </div>
              {mode === 'ADD_TO_PENDING' && (
                <select className="input text-xs" required value={targetOrderId} onChange={(e) => setTargetOrderId(e.target.value)}>
                  <option value="">Choose pending order...</option>
                  {pendingOrders.map((po) => (
                    <option key={po.id} value={po.id}>{po.order_number} ({po.status} · {formatCurrency(po.total_amount)})</option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>

        <div className="card p-4 sm:p-5">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Order Items</h3>
            <button type="button" onClick={addRow} className="btn-secondary text-xs">
              <Plus className="h-3.5 w-3.5" /> Add Product
            </button>
          </div>

          <div className="space-y-3">
            {rows.map((r, idx) => {
              const p = products.find((x) => Number(x.id) === Number(r.product));
              const conv = r.unit_type === 'BOX' ? Number(p?.box_conversion_qty || 1) : 1;
              const baseQty = Number(r.ordered_qty || 0) * conv;
              const lineTotal = baseQty * Number(r.unit_price || 0);
              return (
                <div key={idx} className="grid grid-cols-12 items-end gap-2 rounded-xl border border-slate-200 bg-slate-50/50 p-3">
                  <div className="col-span-12 sm:col-span-4">
                    <label className="label">Product</label>
                    <select className="input" value={r.product} onChange={(e) => updateRow(idx, { product: Number(e.target.value) })}>
                      {products.map((prod) => (
                        <option key={prod.id} value={prod.id}>
                          {prod.name} (Stock: {prod.available_stock})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-4 sm:col-span-2">
                    <label className="label">Unit</label>
                    <select className="input" value={r.unit_type} onChange={(e) => updateRow(idx, { unit_type: e.target.value })}>
                      <option value="PIECE">{p?.base_unit || 'Piece'}</option>
                      <option value="BOX">Box (×{p?.box_conversion_qty || 1})</option>
                    </select>
                  </div>
                  <div className="col-span-4 sm:col-span-2">
                    <label className="label">Qty</label>
                    <input type="number" min="1" className="input" value={r.ordered_qty} onChange={(e) => updateRow(idx, { ordered_qty: e.target.value })} />
                  </div>
                  <div className="col-span-4 sm:col-span-2">
                    <label className="label">Rate / {p?.base_unit || 'pc'}</label>
                    <input type="number" step="0.01" className="input" value={r.unit_price} onChange={(e) => updateRow(idx, { unit_price: e.target.value })} />
                  </div>
                  <div className="col-span-10 sm:col-span-1">
                    <p className="text-[10px] text-slate-400">{baseQty} base</p>
                    <p className="text-xs font-bold text-slate-900">{formatCurrency(lineTotal)}</p>
                  </div>
                  <div className="col-span-2 text-right sm:col-span-1">
                    <button type="button" onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))} className="rounded-lg p-2 text-rose-500 hover:bg-rose-50">
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })}
            {!rows.length && (
              <button type="button" onClick={addRow} className="w-full rounded-xl border border-dashed border-slate-300 py-8 text-xs font-medium text-slate-500 hover:border-brand-500 hover:text-brand-700">
                + Tap to add your first product
              </button>
            )}
          </div>

          <div className="mt-4 flex flex-col items-end justify-between gap-3 border-t border-slate-100 pt-4 sm:flex-row sm:items-center">
            <input className="input sm:max-w-sm" placeholder="Optional order notes..." value={notes} onChange={(e) => setNotes(e.target.value)} />
            <div className="flex items-center gap-4">
              <div className="text-right">
                <p className="text-xs text-slate-500">Order Total</p>
                <p className="text-2xl font-bold text-slate-900">{formatCurrency(subtotal)}</p>
              </div>
              <button type="submit" disabled={saving || !rows.length} className="btn-primary px-6 py-2.5">
                <Save className="h-4 w-4" /> {saving ? 'Saving...' : navigator.onLine ? 'Save Order' : 'Save Offline'}
              </button>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
