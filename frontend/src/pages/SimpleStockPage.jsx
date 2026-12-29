import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, AlertTriangle, Clock, Search, PackagePlus, Pencil } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { clearCache, readCache, writeCache } from '../lib/swrCache';
import { getCache, saveCache } from '../lib/offlineDb';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatCurrency, formatDate, todayISO } from '../lib/format';
import { Badge, Modal, SkeletonRows } from '../components/UI';

function readInitialSummary() {
  const cached = readCache('stock_summary');
  if (cached) return cached;
  const syncProds = readCache('sync_products');
  if (Array.isArray(syncProds) && syncProds.length > 0) {
    let owned = 0;
    let cons = 0;
    let pend = 0;
    let low = 0;
    for (const p of syncProds) {
      owned += Number(p.owned_stock || 0);
      cons += Number(p.consignment_stock || 0);
      pend += Number(p.pending_qty || 0);
      if (p.is_low_stock) low += 1;
    }
    return {
      total_owned_units: owned,
      total_consignment_units: cons,
      total_pending_units: pend,
      low_stock_count: low,
      near_expiry_count: 0,
      products: syncProds,
    };
  }
  return null;
}

export default function SimpleStockPage() {
  const [searchParams] = useSearchParams();
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const { notify } = useToast();
  const [tab, setTab] = useState('stock'); // stock | batches | purchases | summary
  const [onlyLow, setOnlyLow] = useState(() => searchParams.get('low') === '1');
  const [dateSummary, setDateSummary] = useState(() => readCache('stock_date_summary'));
  const [sumStart, setSumStart] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().slice(0, 10);
  });
  const [sumEnd, setSumEnd] = useState(todayISO());
  const [summary, setSummary] = useState(() => readInitialSummary());
  const [batches, setBatches] = useState(() => readCache('stock_batches') || []);
  const [ownershipFilter, setOwnershipFilter] = useState('');
  const [wholesale, setWholesale] = useState(() => readCache('stock_wholesale') || []);
  const [consignments, setConsignments] = useState(() => readCache('stock_consignments') || []);
  const [suppliers, setSuppliers] = useState(() => readCache('stock_suppliers') || []);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(() => !readInitialSummary());

  // Quick Add Stock modal
  const [addProd, setAddProd] = useState(null);
  const [addQty, setAddQty] = useState('1');
  const [addUnit, setAddUnit] = useState('PIECE');

  // Quick Edit Rate modal
  const [rateProd, setRateProd] = useState(null);
  const [rateSell, setRateSell] = useState('');
  const [rateCost, setRateCost] = useState('');

  // Purchase modals (Wholesale / Consignment)
  const [showWholesale, setShowWholesale] = useState(false);
  const [showConsignment, setShowConsignment] = useState(false);
  const [showSupplier, setShowSupplier] = useState(false);
  const [saving, setSaving] = useState(false);
  const [supForm, setSupForm] = useState({ name: '', phone: '' });

  const makeWsForm = (supplier = '') => ({
    supplier, invoice_number: '', purchase_date: todayISO(), paid_amount: '0',
    product: '', batch_number: '', expiry_date: '', unit_type: 'PIECE', quantity: '10', purchase_price: '',
  });
  const makeCgForm = (supplier = '') => ({
    supplier, receipt_number: '', received_date: todayISO(),
    product: '', batch_number: '', expiry_date: '', received_qty: '10', unit_cost: '',
  });

  const [wsForm, setWsForm] = useState(() => makeWsForm());
  const [cgForm, setCgForm] = useState(() => makeCgForm());

  const loadDateSummary = async (start = sumStart, end = sumEnd) => {
    const dsRes = await api.get(`/inventory/batches/date_summary/?start_date=${start}&end_date=${end}`);
    setDateSummary(dsRes.data);
    writeCache('stock_date_summary', dsRes.data);
  };

  const loadSecondaryTabs = async (targetTab) => {
    if (targetTab === 'batches') {
      const bRes = await api.get('/inventory/batches/?page_size=500&in_stock=1');
      const bList = bRes.data.results || bRes.data;
      setBatches(bList);
      writeCache('stock_batches', bList);
    } else if (targetTab === 'purchases') {
      const [wRes, cRes, sRes] = await Promise.all([
        api.get('/purchases/wholesale/?page_size=50'),
        api.get('/purchases/consignments/?page_size=50'),
        api.get('/purchases/suppliers/?page_size=100'),
      ]);
      const wList = wRes.data.results || wRes.data;
      const cList = cRes.data.results || cRes.data;
      const sList = sRes.data.results || sRes.data;
      setWholesale(wList);
      setConsignments(cList);
      setSuppliers(sList);
      writeCache('stock_wholesale', wList);
      writeCache('stock_consignments', cList);
      writeCache('stock_suppliers', sList);
    } else if (targetTab === 'summary') {
      await loadDateSummary(sumStart, sumEnd);
    }
  };

  const load = async () => {
    if (!summary) {
      setLoading(true);
      getCache('stock_summary')
        .then((offlineSum) => {
          if (offlineSum) {
            setSummary(offlineSum);
            setLoading(false);
          }
        })
        .catch(() => {});
    }
    try {
      const sumRes = await api.get('/inventory/batches/summary/');
      setSummary(sumRes.data);
      writeCache('stock_summary', sumRes.data);
      saveCache('stock_summary', sumRes.data).catch(() => {});
      if (Array.isArray(sumRes.data?.products)) {
        writeCache('sync_products', sumRes.data.products);
      }
    } finally {
      setLoading(false);
    }
    // Refresh active secondary tab (or batches/suppliers quietly) without blocking Current stock
    loadSecondaryTabs(tab === 'stock' ? 'batches' : tab).catch(() => {});
  };

  const dateMountedRef = useRef(false);

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (tab !== 'stock') {
      loadSecondaryTabs(tab).catch(() => {});
    }
  }, [tab]);

  useEffect(() => {
    if (!dateMountedRef.current) {
      dateMountedRef.current = true;
      return;
    }
    loadDateSummary(sumStart, sumEnd).catch(() => {});
  }, [sumStart, sumEnd]);

  const visibleBatches = ownershipFilter
    ? batches.filter((b) => b.ownership_type === ownershipFilter)
    : batches;

  const products = (summary?.products || []).filter((p) => {
    if (onlyLow && !p.is_low_stock) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q);
  });

  const invalidateRelated = () => {
    clearCache('today_summary');
    clearCache('products_list');
  };

  const handleQuickAdd = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await api.post('/inventory/batches/quick_add/', {
        product: addProd.id,
        unit_type: addUnit,
        quantity: Number(addQty),
      });
      notify(`Added stock for ${addProd.name}`);
      setAddProd(null);
      invalidateRelated();
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAddSupplier = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const { data } = await api.post('/purchases/suppliers/', supForm);
      notify('Supplier added');
      setShowSupplier(false);
      setSupForm({ name: '', phone: '' });
      setWsForm((prev) => ({ ...prev, supplier: String(data.id) }));
      setCgForm((prev) => ({ ...prev, supplier: String(data.id) }));
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitWholesale = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await api.post('/purchases/wholesale/', {
        supplier: Number(wsForm.supplier),
        invoice_number: wsForm.invoice_number.trim(),
        purchase_date: wsForm.purchase_date,
        paid_amount: Number(wsForm.paid_amount || 0),
        items: [{
          product: Number(wsForm.product),
          batch_number: wsForm.batch_number.trim() || 'STOCK',
          expiry_date: wsForm.expiry_date || null,
          unit_type: wsForm.unit_type,
          quantity: Number(wsForm.quantity),
          purchase_price: Number(wsForm.purchase_price || 0),
        }],
      });
      notify('Wholesale purchase saved (Owned stock added)');
      setShowWholesale(false);
      setWsForm(makeWsForm(wsForm.supplier));
      invalidateRelated();
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const submitConsignment = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await api.post('/purchases/consignments/', {
        supplier: Number(cgForm.supplier),
        receipt_number: cgForm.receipt_number.trim(),
        received_date: cgForm.received_date,
        items: [{
          product: Number(cgForm.product),
          batch_number: cgForm.batch_number.trim() || 'CONS',
          expiry_date: cgForm.expiry_date || null,
          received_qty: Number(cgForm.received_qty),
          unit_cost: Number(cgForm.unit_cost || 0),
        }],
      });
      notify('Consignment saved (kept separate from Owned stock)');
      setShowConsignment(false);
      setCgForm(makeCgForm(cgForm.supplier));
      invalidateRelated();
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Deep Green Summary Card */}
      <div className="rounded-2xl bg-brand-800 p-5 text-white shadow-card">
        <p className="text-xs font-semibold uppercase tracking-wider text-gold-300">Stock & Purchases</p>
        <div className="mt-2 grid grid-cols-3 gap-3">
          <div>
            <p className="text-2xl font-bold">{summary?.total_owned_units ?? 0}</p>
            <p className="text-[11px] text-brand-200">Owned</p>
          </div>
          <div>
            <p className="text-2xl font-bold text-gold-200">{summary?.total_consignment_units ?? 0}</p>
            <p className="text-[11px] text-brand-200">Consignment</p>
          </div>
          <div>
            <p className="text-2xl font-bold">{summary?.total_pending_units ?? 0}</p>
            <p className="text-[11px] text-brand-200">Pending</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          {(summary?.low_stock_count ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => {
                setTab('stock');
                setOnlyLow((v) => !v);
              }}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold transition ${
                onlyLow
                  ? 'bg-amber-400 text-brand-950'
                  : 'bg-amber-400/20 text-amber-100 hover:bg-amber-400/30'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5" /> {summary.low_stock_count} low stock {onlyLow ? '✕' : ''}
            </button>
          )}
          {(summary?.near_expiry_count ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-400/20 px-2.5 py-0.5 font-semibold text-rose-100">
              <Clock className="h-3.5 w-3.5" /> {summary.near_expiry_count} near expiry
            </span>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className={`grid gap-1 rounded-2xl bg-white p-1.5 shadow-card ${isAdmin ? 'grid-cols-4' : 'grid-cols-3'}`}>
        {[
          { id: 'stock', label: 'Current' },
          { id: 'batches', label: 'Batches' },
          ...(isAdmin ? [{ id: 'purchases', label: 'Buy' }] : []),
          { id: 'summary', label: 'Summary' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-xl py-2.5 text-sm font-bold transition ${
              tab === t.id ? 'bg-brand-800 text-white' : 'text-slate-600 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <SkeletonRows rows={5} />
      ) : tab === 'stock' ? (
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-3.5 top-3.5 h-5 w-5 text-slate-400" />
            <input
              className="input py-3 pl-11 text-base"
              placeholder="Search product..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="space-y-2.5">
            {products.map((p) => (
              <div
                key={p.id}
                className={`card flex items-center justify-between gap-3 p-4 ${
                  p.is_low_stock ? 'border-amber-300 bg-amber-50/40' : ''
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-base font-bold text-slate-900">{p.name}</p>
                    {p.is_low_stock && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800">
                        Low
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Rate: <strong>{formatCurrency(p.default_selling_price)}</strong>
                    {' · '}Owned: <strong>{p.owned_stock}</strong>
                    {' · '}Cons: <strong>{p.consignment_stock}</strong>
                    {p.pending_qty > 0 && (
                      <span className="text-gold-700"> · Pending: <strong>{p.pending_qty}</strong></span>
                    )}
                  </p>
                </div>
                {isAdmin && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setRateProd(p);
                        setRateSell(String(p.default_selling_price ?? 0));
                        setRateCost(String(p.purchase_price ?? 0));
                      }}
                      className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 active:scale-95"
                      title="Edit Product Rate"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddProd(p);
                        setAddUnit(p.box_conversion_qty > 1 ? 'BOX' : 'PIECE');
                        setAddQty('1');
                      }}
                      className="btn-primary px-3.5 py-2.5 text-xs font-bold"
                    >
                      <Plus className="h-4 w-4" /> Add
                    </button>
                  </div>
                )}
              </div>
            ))}
            {!products.length && (
              <div className="card p-8 text-center text-sm text-slate-500">
                {search.trim() ? 'No matching products found.' : 'No products added yet.'}
              </div>
            )}
          </div>
        </div>
      ) : tab === 'batches' ? (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-1.5">
            {[
              { id: '', label: 'All' },
              { id: 'OWNED', label: 'Owned' },
              { id: 'CONSIGNMENT', label: 'Consignment' },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setOwnershipFilter(f.id)}
                className={`rounded-xl py-2 text-xs font-bold ${
                  ownershipFilter === f.id ? 'bg-brand-800 text-white' : 'bg-white text-slate-600 border border-slate-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {!visibleBatches.length ? (
            <div className="card p-8 text-center text-sm text-slate-500">
              {ownershipFilter === 'CONSIGNMENT'
                ? 'No consignment stock batches yet.'
                : ownershipFilter === 'OWNED'
                  ? 'No owned stock batches yet.'
                  : 'No stock batches yet. Add stock via Wholesale or Consignment purchase.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {visibleBatches.map((b) => {
                const isExpired = b.days_to_expiry !== null && b.days_to_expiry < 0;
                const nearExp = b.days_to_expiry !== null && b.days_to_expiry >= 0 && b.days_to_expiry <= 60;
                return (
                  <div
                    key={b.id}
                    className={`card flex items-center justify-between gap-3 p-4 ${
                      isExpired
                        ? 'border-rose-400 bg-rose-50/70'
                        : nearExp
                          ? 'border-rose-300 bg-rose-50/40'
                          : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-slate-900">{b.product_name}</p>
                      <p className="mt-0.5 text-xs text-slate-600">
                        Batch: <strong>{b.batch_number}</strong>
                        {b.expiry_date && (
                          <span className={isExpired || nearExp ? 'font-bold text-rose-700' : ''}>
                            {' · '}Exp: {formatDate(b.expiry_date)}{' '}
                            {isExpired ? '(Expired)' : `(${b.days_to_expiry}d)`}
                          </span>
                        )}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Badge label={b.ownership_type} />
                        {isExpired && (
                          <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-bold text-white">
                            EXPIRED
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="shrink-0 text-lg font-bold text-brand-900">
                      {b.quantity_available} <span className="text-xs font-medium text-slate-500">{b.base_unit}</span>
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : tab === 'summary' ? (
        <div className="space-y-3">
          <div className="card grid grid-cols-2 gap-2.5 p-3">
            <div>
              <label className="label">From</label>
              <input type="date" className="input py-2 text-xs" value={sumStart} onChange={(e) => setSumStart(e.target.value)} />
            </div>
            <div>
              <label className="label">To</label>
              <input type="date" className="input py-2 text-xs" value={sumEnd} onChange={(e) => setSumEnd(e.target.value)} />
            </div>
          </div>

          {dateSummary && (
            <div className="space-y-2.5">
              <div className="card p-4">
                <p className="text-xs font-bold uppercase text-brand-800">Owned Stock in Hand</p>
                <p className="mt-1 text-lg font-bold text-slate-900">{dateSummary.owned.qty} units</p>
                <p className="text-xs text-slate-600">
                  Cost: <strong>{formatCurrency(dateSummary.owned.cost_value)}</strong> · Selling: <strong>{formatCurrency(dateSummary.owned.selling_value)}</strong>
                </p>
              </div>
              <div className="card p-4">
                <p className="text-xs font-bold uppercase text-gold-700">Consignment Stock in Hand</p>
                <p className="mt-1 text-lg font-bold text-slate-900">{dateSummary.consignment.qty} units</p>
                <p className="text-xs text-slate-600">
                  Cost: <strong>{formatCurrency(dateSummary.consignment.cost_value)}</strong> · Selling: <strong>{formatCurrency(dateSummary.consignment.selling_value)}</strong>
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="card p-3.5">
                  <p className="text-xs text-slate-500">Sold</p>
                  <p className="text-base font-bold text-brand-800">{dateSummary.sold.qty} units</p>
                  <p className="text-xs font-semibold text-slate-600">{formatCurrency(dateSummary.sold.amount)}</p>
                </div>
                <div className="card p-3.5">
                  <p className="text-xs text-slate-500">Returned (Good)</p>
                  <p className="text-base font-bold text-emerald-700">{dateSummary.returned.qty} units</p>
                  <p className="text-xs font-semibold text-slate-600">{formatCurrency(dateSummary.returned.value)}</p>
                </div>
                <div className="card p-3.5">
                  <p className="text-xs text-slate-500">Damaged</p>
                  <p className="text-base font-bold text-amber-700">{dateSummary.damaged.qty} units</p>
                  <p className="text-xs font-semibold text-slate-600">{formatCurrency(dateSummary.damaged.value)}</p>
                </div>
                <div className="card p-3.5">
                  <p className="text-xs text-slate-500">Expired</p>
                  <p className="text-base font-bold text-rose-700">{dateSummary.expired.qty} units</p>
                  <p className="text-xs font-semibold text-slate-600">{formatCurrency(dateSummary.expired.value)}</p>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2.5">
            <button type="button" onClick={() => setShowWholesale(true)} className="btn-primary py-3.5 text-sm font-bold">
              <PackagePlus className="h-4 w-4" /> Wholesale
            </button>
            <button type="button" onClick={() => setShowConsignment(true)} className="btn-gold py-3.5 text-sm font-bold">
              <PackagePlus className="h-4 w-4" /> Consignment
            </button>
          </div>

          <div className="space-y-2.5">
            <h3 className="px-1 text-xs font-bold uppercase tracking-wider text-brand-800">Wholesale Purchases (Owned)</h3>
            {wholesale.map((w) => (
              <div key={w.id} className="card p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-slate-900">{w.supplier_name}</p>
                    <p className="text-xs text-slate-500">{w.invoice_number} · {formatDate(w.purchase_date)}</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-brand-900">{formatCurrency(w.total_amount)}</p>
                    <Badge label={w.payment_status} />
                  </div>
                </div>
                {(w.items || []).length > 0 && (
                  <div className="mt-2 space-y-0.5 text-xs text-slate-600">
                    {w.items.map((i) => (
                      <p key={i.id}>
                        {i.product_name} ({i.batch_number}) — <strong>{i.base_quantity}</strong> units
                      </p>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {!wholesale.length && (
              <div className="py-3 text-center text-xs text-slate-400">
                <p>No wholesale purchases yet.</p>
                {(summary?.total_owned_units ?? 0) > 0 && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    (നിലവിലെ {summary.total_owned_units} Owned stock, Current tab-ലെ Quick Add / Opening Stock വഴി ചേർത്തതാണ്.)
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            <h3 className="px-1 text-xs font-bold uppercase tracking-wider text-gold-700">Consignment Receipts</h3>
            {consignments.map((c) => (
              <div key={c.id} className="card p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-bold text-slate-900">{c.supplier_name}</p>
                    <p className="text-xs text-slate-500">{c.receipt_number} · {formatDate(c.received_date)}</p>
                  </div>
                  <Badge label={c.status} />
                </div>
                <div className="mt-2 space-y-1 text-xs text-slate-600">
                  {(c.items || []).map((i) => (
                    <p key={i.id}>
                      {i.product_name} ({i.batch_number}) — Sold: {i.sold_qty} · Unsold: <strong>{i.unsold_qty}</strong>
                    </p>
                  ))}
                </div>
              </div>
            ))}
            {!consignments.length && <p className="py-3 text-center text-xs text-slate-400">No consignment receipts yet.</p>}
          </div>
        </div>
      )}

      {/* Quick Add Stock Modal */}
      <Modal open={Boolean(addProd)} onClose={() => !saving && setAddProd(null)} title={addProd ? `Add Stock: ${addProd.name}` : 'Add Stock'}>
        <form onSubmit={handleQuickAdd} className="space-y-4">
          {addProd?.box_conversion_qty > 1 && (
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setAddUnit('PIECE')} className={`rounded-xl py-2.5 text-sm font-bold ${addUnit === 'PIECE' ? 'bg-brand-800 text-white' : 'bg-slate-100'}`}>
                {addProd.base_unit}
              </button>
              <button type="button" onClick={() => setAddUnit('BOX')} className={`rounded-xl py-2.5 text-sm font-bold ${addUnit === 'BOX' ? 'bg-brand-800 text-white' : 'bg-slate-100'}`}>
                Box (×{addProd.box_conversion_qty})
              </button>
            </div>
          )}
          <div>
            <label className="label">Quantity</label>
            <input type="number" inputMode="numeric" min="1" required autoFocus className="input py-3 text-2xl font-bold" value={addQty} onChange={(e) => setAddQty(e.target.value)} />
            {addProd && addUnit === 'BOX' && addProd.box_conversion_qty > 1 && (
              <p className="mt-1 text-xs font-semibold text-brand-700">
                = {Math.max(0, Number(addQty || 0)) * addProd.box_conversion_qty} {addProd.base_unit}
              </p>
            )}
          </div>
          <button type="submit" disabled={saving} className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50">
            {saving ? 'Saving...' : 'Add Stock'}
          </button>
        </form>
      </Modal>

      {/* Wholesale Modal */}
      <Modal open={showWholesale} onClose={() => !saving && setShowWholesale(false)} title="Wholesale Purchase (Owned)">
        <form onSubmit={submitWholesale} className="space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="label mb-0">Supplier *</label>
              <button type="button" onClick={() => setShowSupplier(true)} className="text-xs font-bold text-brand-700 hover:underline">+ New Supplier</button>
            </div>
            <select className="input" required value={wsForm.supplier} onChange={(e) => setWsForm({ ...wsForm, supplier: e.target.value })}>
              <option value="">Select supplier...</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="label">Invoice # *</label>
              <input className="input" required placeholder="INV-001" value={wsForm.invoice_number} onChange={(e) => setWsForm({ ...wsForm, invoice_number: e.target.value })} />
            </div>
            <div>
              <label className="label">Date</label>
              <input type="date" className="input" value={wsForm.purchase_date} onChange={(e) => setWsForm({ ...wsForm, purchase_date: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="label">Product *</label>
            <select
              className="input"
              required
              value={wsForm.product}
              onChange={(e) => {
                const pid = e.target.value;
                const prod = (summary?.products || []).find((p) => String(p.id) === pid);
                setWsForm({
                  ...wsForm,
                  product: pid,
                  unit_type: 'PIECE',
                  purchase_price: prod && Number(prod.purchase_price) > 0 ? String(prod.purchase_price) : '',
                });
              }}
            >
              <option value="">Select product...</option>
              {(summary?.products || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          {(() => {
            const wsProd = (summary?.products || []).find((p) => String(p.id) === String(wsForm.product));
            const conv = wsForm.unit_type === 'BOX' && wsProd ? wsProd.box_conversion_qty || 1 : 1;
            const totalUnits = Math.max(0, Number(wsForm.quantity || 0)) * conv;
            const estTotal = totalUnits * Number(wsForm.purchase_price || 0);
            return (
              <>
                {wsProd?.box_conversion_qty > 1 && (
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setWsForm({ ...wsForm, unit_type: 'PIECE' })}
                      className={`rounded-xl py-2 text-xs font-bold ${wsForm.unit_type === 'PIECE' ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'}`}
                    >
                      {wsProd.base_unit}
                    </button>
                    <button
                      type="button"
                      onClick={() => setWsForm({ ...wsForm, unit_type: 'BOX' })}
                      className={`rounded-xl py-2 text-xs font-bold ${wsForm.unit_type === 'BOX' ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'}`}
                    >
                      Box (×{wsProd.box_conversion_qty})
                    </button>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="label">Batch # *</label>
                    <input className="input" required placeholder="B-001" value={wsForm.batch_number} onChange={(e) => setWsForm({ ...wsForm, batch_number: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Expiry Date</label>
                    <input type="date" className="input" value={wsForm.expiry_date} onChange={(e) => setWsForm({ ...wsForm, expiry_date: e.target.value })} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="label">Quantity *</label>
                    <input type="number" min="1" required className="input" value={wsForm.quantity} onChange={(e) => setWsForm({ ...wsForm, quantity: e.target.value })} />
                  </div>
                  <div>
                    <label className="label">Price (₹ / {wsProd?.base_unit || 'unit'}) *</label>
                    <input type="number" step="0.01" min="0" required className="input" value={wsForm.purchase_price} onChange={(e) => setWsForm({ ...wsForm, purchase_price: e.target.value })} />
                  </div>
                </div>
                {estTotal > 0 && (
                  <div className="flex justify-between rounded-xl bg-brand-50 px-3 py-2 text-xs font-bold text-brand-900">
                    <span>Total ({totalUnits} {wsProd?.base_unit || 'units'})</span>
                    <span>{formatCurrency(estTotal)}</span>
                  </div>
                )}
              </>
            );
          })()}
          <div>
            <label className="label">Paid Amount (₹)</label>
            <input type="number" step="0.01" min="0" className="input" value={wsForm.paid_amount} onChange={(e) => setWsForm({ ...wsForm, paid_amount: e.target.value })} />
          </div>
          <button type="submit" disabled={saving} className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50">
            {saving ? 'Saving...' : 'Save Wholesale'}
          </button>
        </form>
      </Modal>

      {/* Consignment Modal */}
      <Modal open={showConsignment} onClose={() => !saving && setShowConsignment(false)} title="Consignment Receipt">
        <form onSubmit={submitConsignment} className="space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="label mb-0">Supplier *</label>
              <button type="button" onClick={() => setShowSupplier(true)} className="text-xs font-bold text-brand-700 hover:underline">+ New Supplier</button>
            </div>
            <select className="input" required value={cgForm.supplier} onChange={(e) => setCgForm({ ...cgForm, supplier: e.target.value })}>
              <option value="">Select supplier...</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="label">Receipt # *</label>
              <input className="input" required placeholder="CON-001" value={cgForm.receipt_number} onChange={(e) => setCgForm({ ...cgForm, receipt_number: e.target.value })} />
            </div>
            <div>
              <label className="label">Date</label>
              <input type="date" className="input" value={cgForm.received_date} onChange={(e) => setCgForm({ ...cgForm, received_date: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="label">Product *</label>
            <select
              className="input"
              required
              value={cgForm.product}
              onChange={(e) => {
                const pid = e.target.value;
                const prod = (summary?.products || []).find((p) => String(p.id) === pid);
                setCgForm({
                  ...cgForm,
                  product: pid,
                  unit_cost: prod && Number(prod.purchase_price) > 0 ? String(prod.purchase_price) : '',
                });
              }}
            >
              <option value="">Select product...</option>
              {(summary?.products || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="label">Batch # *</label>
              <input className="input" required placeholder="C-001" value={cgForm.batch_number} onChange={(e) => setCgForm({ ...cgForm, batch_number: e.target.value })} />
            </div>
            <div>
              <label className="label">Expiry Date</label>
              <input type="date" className="input" value={cgForm.expiry_date} onChange={(e) => setCgForm({ ...cgForm, expiry_date: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="label">Received Qty *</label>
              <input type="number" min="1" required className="input" value={cgForm.received_qty} onChange={(e) => setCgForm({ ...cgForm, received_qty: e.target.value })} />
            </div>
            <div>
              <label className="label">Unit Cost (₹)</label>
              <input type="number" step="0.01" min="0" className="input" value={cgForm.unit_cost} onChange={(e) => setCgForm({ ...cgForm, unit_cost: e.target.value })} />
            </div>
          </div>
          <button type="submit" disabled={saving} className="btn-gold w-full py-3.5 text-base font-bold disabled:opacity-50">
            {saving ? 'Saving...' : 'Save Consignment'}
          </button>
        </form>
      </Modal>

      {/* Quick Supplier Modal */}
      <Modal open={showSupplier} onClose={() => !saving && setShowSupplier(false)} title="Add Supplier">
        <form onSubmit={handleAddSupplier} className="space-y-3">
          <div>
            <label className="label">Supplier Name *</label>
            <input className="input" required value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} />
          </div>
          <div>
            <label className="label">Phone</label>
            <input className="input" inputMode="tel" value={supForm.phone} onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })} />
          </div>
          <button type="submit" disabled={saving} className="btn-primary w-full py-3 font-bold disabled:opacity-50">
            {saving ? 'Saving...' : 'Save Supplier'}
          </button>
        </form>
      </Modal>

      {/* Edit Product Rate Modal */}
      <Modal open={Boolean(rateProd)} onClose={() => !saving && setRateProd(null)} title={rateProd ? `Rate: ${rateProd.name}` : 'Edit Rate'}>
        {rateProd && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (saving) return;
              setSaving(true);
              try {
                await api.patch(`/products/${rateProd.id}/`, {
                  default_selling_price: Number(rateSell || 0),
                  purchase_price: Number(rateCost || 0),
                });
                clearCache('stock_summary');
                clearCache('products_list');
                clearCache('sync_products');
                clearCache('today_summary');
                notify('Product rate updated');
                setRateProd(null);
                load();
              } catch (err) {
                notify(extractErrorMessage(err), 'error');
              } finally {
                setSaving(false);
              }
            }}
            className="space-y-3"
          >
            <div>
              <label className="label">Default Selling Price (₹)</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                required
                autoFocus
                className="input py-3 text-xl font-bold"
                value={rateSell}
                onChange={(e) => setRateSell(e.target.value)}
              />
            </div>
            <div>
              <label className="label">Purchase Cost (₹)</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                required
                className="input py-3 text-base"
                value={rateCost}
                onChange={(e) => setRateCost(e.target.value)}
              />
            </div>
            <button type="submit" disabled={saving} className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50">
              {saving ? 'Saving...' : 'Save Rate'}
            </button>
          </form>
        )}
      </Modal>
    </div>
  );
}
