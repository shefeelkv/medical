import React, { useEffect, useState } from 'react';
import { Pencil, Plus, Search, Tag, Trash2 } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { clearCache, readCache, writeCache } from '../lib/swrCache';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatCurrency } from '../lib/format';
import { Badge, Modal, PageHeader } from '../components/UI';

const emptyProdForm = () => ({
  name: '', sku: '', category: '', description: '', default_selling_price: '',
  purchase_price: '', base_unit: 'piece', box_conversion_qty: '1', min_stock_level: '10',
  hsn_code: '', gst_rate: '0',
});

export default function ProductsPage() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const { notify } = useToast();
  const [products, setProducts] = useState(() => readCache('products_list') || []);
  const [categories, setCategories] = useState(() => readCache('product_categories') || []);
  const [shops, setShops] = useState(() => readCache('shops_list') || []);
  const [search, setSearch] = useState('');
  const [showProdModal, setShowProdModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [showPriceModal, setShowPriceModal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [prodForm, setProdForm] = useState(emptyProdForm);
  const [priceForm, setPriceForm] = useState({ shop: '', product: '', selling_price: '', notes: '' });

  const load = async () => {
    try {
      const params = new URLSearchParams({ page_size: '100' });
      if (search) params.set('search', search);
      const { data } = await api.get(`/products/?${params.toString()}`);
      const list = data.results || data;
      setProducts(list);
      if (!search) writeCache('products_list', list);
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  useEffect(() => {
    api.get('/products/categories/').then((r) => {
      setCategories(r.data);
      writeCache('product_categories', r.data);
    }).catch(() => {});
    api.get('/shops/?page_size=200').then((r) => {
      const list = r.data.results || r.data;
      setShops(list);
      writeCache('shops_list', list);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!search) {
      load();
      return undefined;
    }
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [search]);

  const openAddProduct = () => {
    setEditingProduct(null);
    setProdForm(emptyProdForm());
    setShowProdModal(true);
  };

  const openEditProduct = (p) => {
    setEditingProduct(p);
    setProdForm({
      name: p.name || '',
      sku: p.sku || '',
      category: p.category ? String(p.category) : '',
      description: p.description || '',
      default_selling_price: String(p.default_selling_price ?? ''),
      purchase_price: String(p.purchase_price ?? ''),
      base_unit: p.base_unit || 'piece',
      box_conversion_qty: String(p.box_conversion_qty ?? '1'),
      min_stock_level: String(p.min_stock_level ?? '10'),
      hsn_code: p.hsn_code || '',
      gst_rate: String(p.gst_rate ?? '0'),
    });
    setShowProdModal(true);
  };

  const clearProductCaches = () => {
    clearCache('products_list');
    clearCache('sync_products');
    clearCache('stock_summary');
    clearCache('today_summary');
  };

  const handleSaveProduct = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    const payload = {
      ...prodForm,
      category: prodForm.category || null,
      default_selling_price: Number(prodForm.default_selling_price),
      purchase_price: Number(prodForm.purchase_price || 0),
      box_conversion_qty: Number(prodForm.box_conversion_qty || 1),
      min_stock_level: Number(prodForm.min_stock_level || 10),
      gst_rate: Number(prodForm.gst_rate || 0),
    };
    try {
      if (editingProduct) {
        await api.patch(`/products/${editingProduct.id}/`, payload);
        notify('Product updated');
      } else {
        await api.post('/products/', payload);
        notify('Product added');
      }
      setShowProdModal(false);
      setEditingProduct(null);
      setProdForm(emptyProdForm());
      clearProductCaches();
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProduct = async (product) => {
    const ok = window.confirm(
      `Delete "${product.name}"?\n\nIf this product has past stock/order history, it will be deactivated safely instead of removed.`
    );
    if (!ok) return;
    try {
      const { data } = await api.delete(`/products/${product.id}/`);
      notify(data?.detail || `${product.name} deleted.`);
      clearProductCaches();
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const handleSaveSpecialPrice = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await api.post('/products/shop-prices/', {
        shop: Number(priceForm.shop),
        product: Number(priceForm.product),
        selling_price: Number(priceForm.selling_price),
        notes: priceForm.notes,
      });
      notify('Shop-specific price saved');
      clearCache('sync_shop_prices');
      setShowPriceModal(false);
      setPriceForm({ shop: '', product: '', selling_price: '', notes: '' });
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        backTo="/more"
        title="Products & Pricing"
        subtitle="Manage product details, box conversions, and shop-specific prices"
        actions={
          isAdmin ? (
            <>
              <button onClick={() => setShowPriceModal(true)} className="btn-secondary">
                <Tag className="h-4 w-4" /> Shop Special Price
              </button>
              <button onClick={openAddProduct} className="btn-primary">
                <Plus className="h-4 w-4" /> Add Product
              </button>
            </>
          ) : null
        }
      />

      <div className="card p-4">
        <div className="relative max-w-md">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input className="input pl-9" placeholder="Search product name or SKU..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Product</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Conversion</th>
                <th className="px-4 py-3 text-right">Purchase</th>
                <th className="px-4 py-3 text-right">Default Price</th>
                <th className="px-4 py-3 text-right">Owned / Cons.</th>
                <th className="px-4 py-3">Status</th>
                {isAdmin && <th className="px-4 py-3 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {products.map((p) => (
                <tr key={p.id} className={`hover:bg-slate-50/60 ${!p.is_active ? 'opacity-60' : ''}`}>
                  <td className="px-4 py-3">
                    <p className="font-semibold text-slate-900">{p.name}</p>
                    <p className="text-xs text-slate-500">{p.sku}</p>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{p.category_name || '—'}</td>
                  <td className="px-4 py-3 text-xs text-slate-600">1 Box = {p.box_conversion_qty} {p.base_unit}</td>
                  <td className="px-4 py-3 text-right text-xs text-slate-600">{formatCurrency(p.purchase_price)}</td>
                  <td className="px-4 py-3 text-right font-semibold text-slate-900">{formatCurrency(p.default_selling_price)}</td>
                  <td className="px-4 py-3 text-right text-xs font-medium">
                    <span className="text-brand-700">{p.owned_stock}</span> / <span className="text-purple-700">{p.consignment_stock}</span>
                  </td>
                  <td className="px-4 py-3">
                    {!p.is_active ? (
                      <Badge label="INACTIVE" variant="CANCELLED" />
                    ) : p.is_low_stock ? (
                      <Badge label="LOW STOCK" variant="PENDING_DELIVERY" />
                    ) : (
                      <Badge label="IN STOCK" variant="DELIVERED" />
                    )}
                  </td>
                  {isAdmin && (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => openEditProduct(p)}
                          className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-brand-700 hover:bg-brand-50"
                          title={`Edit ${p.name}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Edit
                        </button>
                        {p.is_active && (
                          <button
                            type="button"
                            onClick={() => handleDeleteProduct(p)}
                            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-rose-600 hover:bg-rose-50"
                            title={`Delete ${p.name}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
              {!products.length && (
                <tr>
                  <td colSpan={isAdmin ? 8 : 7} className="px-4 py-10 text-center text-xs text-slate-400">
                    No products found. Tap &ldquo;Add Product&rdquo; to create your first item.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal
        open={showProdModal}
        onClose={() => !saving && setShowProdModal(false)}
        title={editingProduct ? `Edit Product — ${editingProduct.name}` : 'Add Product'}
        wide
      >
        <form onSubmit={handleSaveProduct} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Product Name *</label>
            <input className="input" required value={prodForm.name} onChange={(e) => setProdForm({ ...prodForm, name: e.target.value })} />
          </div>
          <div>
            <label className="label">SKU / Code *</label>
            <input className="input" required value={prodForm.sku} onChange={(e) => setProdForm({ ...prodForm, sku: e.target.value })} />
          </div>
          <div>
            <label className="label">Category</label>
            <select className="input" value={prodForm.category} onChange={(e) => setProdForm({ ...prodForm, category: e.target.value })}>
              <option value="">None</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Base Unit *</label>
            <input className="input" required placeholder="piece / bottle / jar" value={prodForm.base_unit} onChange={(e) => setProdForm({ ...prodForm, base_unit: e.target.value })} />
          </div>
          <div>
            <label className="label">Default Selling Price (₹) *</label>
            <input type="number" step="0.01" required className="input" value={prodForm.default_selling_price} onChange={(e) => setProdForm({ ...prodForm, default_selling_price: e.target.value })} />
          </div>
          <div>
            <label className="label">Purchase Price (₹)</label>
            <input type="number" step="0.01" className="input" value={prodForm.purchase_price} onChange={(e) => setProdForm({ ...prodForm, purchase_price: e.target.value })} />
          </div>
          <div>
            <label className="label">Box Conversion Qty</label>
            <input type="number" min="1" className="input" value={prodForm.box_conversion_qty} onChange={(e) => setProdForm({ ...prodForm, box_conversion_qty: e.target.value })} />
          </div>
          <div>
            <label className="label">Min Stock Level</label>
            <input type="number" min="0" className="input" value={prodForm.min_stock_level} onChange={(e) => setProdForm({ ...prodForm, min_stock_level: e.target.value })} />
          </div>
          <div>
            <label className="label">HSN Code (Optional GST)</label>
            <input className="input" value={prodForm.hsn_code} onChange={(e) => setProdForm({ ...prodForm, hsn_code: e.target.value })} />
          </div>
          <div>
            <label className="label">GST Rate % (Optional)</label>
            <input type="number" step="0.01" className="input" value={prodForm.gst_rate} onChange={(e) => setProdForm({ ...prodForm, gst_rate: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
            <button type="button" onClick={() => setShowProdModal(false)} disabled={saving} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={saving} className="btn-primary">
              {saving ? 'Saving...' : editingProduct ? 'Update Product' : 'Save Product'}
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={showPriceModal} onClose={() => !saving && setShowPriceModal(false)} title="Set Shop-Specific Price">
        <form onSubmit={handleSaveSpecialPrice} className="space-y-3">
          <div>
            <label className="label">Shop *</label>
            <select className="input" required value={priceForm.shop} onChange={(e) => setPriceForm({ ...priceForm, shop: e.target.value })}>
              <option value="">Select shop...</option>
              {shops.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.place})</option>)}
            </select>
          </div>
          <div>
            <label className="label">Product *</label>
            <select className="input" required value={priceForm.product} onChange={(e) => setPriceForm({ ...priceForm, product: e.target.value })}>
              <option value="">Select product...</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name} (Default: ₹{p.default_selling_price})</option>)}
            </select>
          </div>
          <div>
            <label className="label">Special Selling Price (₹ / base unit) *</label>
            <input type="number" step="0.01" required className="input" value={priceForm.selling_price} onChange={(e) => setPriceForm({ ...priceForm, selling_price: e.target.value })} />
          </div>
          <div>
            <label className="label">Notes</label>
            <input className="input" value={priceForm.notes} onChange={(e) => setPriceForm({ ...priceForm, notes: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowPriceModal(false)} disabled={saving} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={saving} className="btn-primary">{saving ? 'Saving...' : 'Save Price'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
