import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Search, Store, Phone, MapPin } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatCurrency, formatDate } from '../lib/format';
import { Badge, EmptyState, Modal, PageHeader, SkeletonRows } from '../components/UI';

export default function ShopsPage() {
  const { notify } = useToast();
  const [shops, setShops] = useState([]);
  const [routes, setRoutes] = useState([]);
  const [search, setSearch] = useState('');
  const [routeFilter, setRouteFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({
    name: '', place: '', owner_name: '', phone: '', alt_phone: '',
    address: '', route: '', notes: '', opening_balance: '0',
  });

  const loadShops = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page_size: '100' });
      if (search) params.set('search', search);
      if (routeFilter) params.set('route', routeFilter);
      const { data } = await api.get(`/shops/?${params.toString()}`);
      setShops(data.results || data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api.get('/routes/?page_size=100').then((r) => setRoutes(r.data.results || r.data));
  }, []);

  useEffect(() => {
    const t = setTimeout(loadShops, 250);
    return () => clearTimeout(t);
  }, [search, routeFilter]);

  const handleSave = async (e) => {
    e.preventDefault();
    try {
      await api.post('/shops/', {
        ...form,
        route: form.route || null,
        opening_balance: Number(form.opening_balance || 0),
      });
      notify('Shop created successfully');
      setShowModal(false);
      setForm({ name: '', place: '', owner_name: '', phone: '', alt_phone: '', address: '', route: '', notes: '', opening_balance: '0' });
      loadShops();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Shops"
        subtitle="Manage customer shops, routes, and automatic credit balances"
        actions={
          <button onClick={() => setShowModal(true)} className="btn-primary">
            <Plus className="h-4 w-4" /> Add Shop
          </button>
        }
      />

      <div className="card flex flex-col gap-3 p-4 sm:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input
            className="input pl-9"
            placeholder="Search by shop name, place or phone..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <select className="input sm:w-64" value={routeFilter} onChange={(e) => setRouteFilter(e.target.value)}>
          <option value="">All Routes</option>
          {routes.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
      </div>

      {loading ? (
        <SkeletonRows rows={5} />
      ) : !shops.length ? (
        <EmptyState icon={Store} title="No shops found" description="Try adjusting your search or add a new shop." />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Shop</th>
                  <th className="px-4 py-3">Route</th>
                  <th className="px-4 py-3">Contact</th>
                  <th className="px-4 py-3">Last Order</th>
                  <th className="px-4 py-3 text-right">Balance</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shops.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/60">
                    <td className="px-4 py-3">
                      <Link to={`/shops/${s.id}`} className="font-semibold text-slate-900 hover:text-brand-700">
                        {s.name}
                      </Link>
                      <p className="flex items-center gap-1 text-xs text-slate-500">
                        <MapPin className="h-3 w-3" /> {s.place}
                      </p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{s.route_name || '—'}</td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <p className="font-medium text-slate-800">{s.owner_name || '—'}</p>
                      <p className="flex items-center gap-1"><Phone className="h-3 w-3" /> {s.phone}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">{formatDate(s.last_order_date)}</td>
                    <td className={`px-4 py-3 text-right font-semibold ${s.outstanding_balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                      {formatCurrency(s.outstanding_balance)}
                    </td>
                    <td className="px-4 py-3">
                      <Badge label={s.is_active ? 'Active' : 'Inactive'} variant={s.is_active ? 'DELIVERED' : 'CANCELLED'} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal open={showModal} onClose={() => setShowModal(false)} title="Add New Shop" subtitle="Opening balance is recorded once as an immutable ledger entry." wide>
        <form onSubmit={handleSave} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Shop Name *</label>
            <input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div>
            <label className="label">Place / Location *</label>
            <input className="input" required value={form.place} onChange={(e) => setForm({ ...form, place: e.target.value })} />
          </div>
          <div>
            <label className="label">Owner Name</label>
            <input className="input" value={form.owner_name} onChange={(e) => setForm({ ...form, owner_name: e.target.value })} />
          </div>
          <div>
            <label className="label">Phone Number *</label>
            <input className="input" required value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          </div>
          <div>
            <label className="label">Alternative Phone</label>
            <input className="input" value={form.alt_phone} onChange={(e) => setForm({ ...form, alt_phone: e.target.value })} />
          </div>
          <div>
            <label className="label">Assigned Route</label>
            <select className="input" value={form.route} onChange={(e) => setForm({ ...form, route: e.target.value })}>
              <option value="">Unassigned</option>
              {routes.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Opening Balance (₹)</label>
            <input type="number" step="0.01" className="input" value={form.opening_balance} onChange={(e) => setForm({ ...form, opening_balance: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Full Address</label>
            <textarea className="input" rows={2} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Shop Notes</label>
            <textarea className="input" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
            <button type="button" onClick={() => setShowModal(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Save Shop</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
