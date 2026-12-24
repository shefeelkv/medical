import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Plus,
  Route as RouteIcon,
  ArrowUp,
  ArrowDown,
  CheckCircle2,
  Circle,
  Store,
  ClipboardList,
  Trash2,
} from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatCurrency, todayISO } from '../lib/format';
import { Badge, EmptyState, Modal, PageHeader } from '../components/UI';

export default function RoutesPage() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const canManage = hasRole('ADMIN', 'SALES');
  const { notify } = useToast();
  const [routes, setRoutes] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [visitDate, setVisitDate] = useState(todayISO());
  const [shops, setShops] = useState([]);
  const [staff, setStaff] = useState([]);
  const [showCreate, setShowCreate] = useState(false);
  const [showAddShop, setShowAddShop] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ name: '', code: '', description: '', assigned_sales_staff: '' });
  const [addShopId, setAddShopId] = useState('');

  const loadRoutes = async () => {
    try {
      const { data } = await api.get('/routes/?page_size=100');
      const list = data.results || data;
      setRoutes(list);
      if (!selectedId && list.length) setSelectedId(list[0].id);
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const loadDetail = async (id, date = visitDate) => {
    if (!id) return;
    try {
      const { data } = await api.get(`/routes/${id}/?visit_date=${date}`);
      setDetail(data);
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  useEffect(() => {
    loadRoutes();
    api.get('/shops/?page_size=200').then((r) => setShops(r.data.results || r.data)).catch(() => {});
    api.get('/auth/users/staff_options/?role=SALES').then((r) => setStaff(r.data)).catch(() => {});
  }, []);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId, visitDate);
  }, [selectedId, visitDate]);

  const handleCreateRoute = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const payload = { ...form, assigned_sales_staff: form.assigned_sales_staff || null };
      const { data } = await api.post('/routes/', payload);
      notify('Route created');
      setShowCreate(false);
      setForm({ name: '', code: '', description: '', assigned_sales_staff: '' });
      await loadRoutes();
      setSelectedId(data.id);
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAddShop = async (e) => {
    e.preventDefault();
    if (saving || !selectedId) return;
    setSaving(true);
    try {
      await api.post(`/routes/${selectedId}/add_shop/`, { shop_id: Number(addShopId) });
      notify('Shop added to route');
      setShowAddShop(false);
      setAddShopId('');
      loadDetail(selectedId);
      loadRoutes();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveShop = async (rs) => {
    if (!window.confirm(`Remove "${rs.shop_name}" from this route?`)) return;
    try {
      await api.post(`/routes/${selectedId}/remove_shop/`, { shop_id: rs.shop });
      notify(`${rs.shop_name} removed from route`);
      loadDetail(selectedId);
      loadRoutes();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const moveShop = async (index, dir) => {
    const list = [...(detail?.route_shops || [])];
    const target = index + dir;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    try {
      await api.post(`/routes/${selectedId}/reorder_shops/`, {
        shop_ids: list.map((rs) => rs.shop),
      });
      loadDetail(selectedId);
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const toggleVisit = async (rs) => {
    const nextStatus = rs.visit_status === 'VISITED' ? 'NOT_VISITED' : 'VISITED';
    try {
      await api.post(`/routes/${selectedId}/mark_visit/`, {
        shop_id: rs.shop,
        visit_date: visitDate,
        status: nextStatus,
      });
      loadDetail(selectedId);
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        backTo="/more"
        title="Routes"
        subtitle="Manage visit sequence, staff assignments, and daily tracking"
        actions={
          <>
            <input
              type="date"
              className="input w-auto"
              value={visitDate}
              onChange={(e) => setVisitDate(e.target.value)}
            />
            {isAdmin && (
              <button onClick={() => setShowCreate(true)} className="btn-primary">
                <Plus className="h-4 w-4" /> New Route
              </button>
            )}
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-2.5">
          {routes.map((r) => (
            <button
              key={r.id}
              onClick={() => setSelectedId(r.id)}
              className={`card w-full p-4 text-left transition ${
                selectedId === r.id ? 'border-brand-600 ring-2 ring-brand-500/20' : 'hover:border-slate-300'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-slate-900">{r.name}</p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {r.code} · {r.shop_count} shops
                  </p>
                </div>
                <Badge label={r.is_active ? 'Active' : 'Inactive'} variant={r.is_active ? 'DELIVERED' : 'CANCELLED'} />
              </div>
              {r.assigned_sales_staff_name && (
                <p className="mt-2 text-xs text-brand-700">Staff: {r.assigned_sales_staff_name}</p>
              )}
            </button>
          ))}
          {!routes.length && (
            <EmptyState icon={RouteIcon} title="No routes yet" description="Create a route like Edappal → Changaramkulam." />
          )}
        </div>

        <div className="card p-5 lg:col-span-2">
          {detail ? (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">{detail.name}</h2>
                  <p className="text-xs text-slate-500">{detail.description || 'Ordered shop visit sequence'}</p>
                </div>
                {canManage && (
                  <button onClick={() => setShowAddShop(true)} className="btn-secondary text-xs">
                    <Plus className="h-3.5 w-3.5" /> Add Shop to Route
                  </button>
                )}
              </div>

              <div className="space-y-2.5">
                {(detail.route_shops || []).map((rs, idx) => (
                  <div
                    key={rs.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-3"
                  >
                    <div className="flex items-center gap-3">
                      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-700 text-xs font-bold text-white">
                        {rs.visit_sequence}
                      </span>
                      <div>
                        <Link to={`/shops/${rs.shop}`} className="text-sm font-semibold text-slate-900 hover:text-brand-700">
                          {rs.shop_name}
                        </Link>
                        <p className="text-xs text-slate-500">
                          {rs.shop_place} · {rs.shop_phone}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="mr-1 text-right">
                        <p className="text-[10px] uppercase text-slate-400">
                          {Number(rs.outstanding_balance || 0) < 0 ? 'Advance' : 'Balance'}
                        </p>
                        <p className={`text-xs font-bold ${rs.outstanding_balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                          {formatCurrency(Math.abs(Number(rs.outstanding_balance || 0)))}
                        </p>
                      </div>

                      <button
                        onClick={() => toggleVisit(rs)}
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition ${
                          rs.visit_status === 'VISITED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {rs.visit_status === 'VISITED' ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : (
                          <Circle className="h-3.5 w-3.5" />
                        )}
                        {rs.visit_status === 'VISITED' ? 'Visited' : 'Mark Visit'}
                      </button>

                      <Link to={`/shops/${rs.shop}`} className="btn-secondary px-2.5 py-1 text-xs">
                        <ClipboardList className="h-3.5 w-3.5" /> Open Shop
                      </Link>

                      {canManage && (
                        <div className="flex items-center gap-0.5">
                          <button
                            onClick={() => moveShop(idx, -1)}
                            disabled={idx === 0}
                            className="rounded p-1 text-slate-500 hover:bg-white disabled:opacity-30"
                            title="Move up"
                          >
                            <ArrowUp className="h-4 w-4" />
                          </button>
                          <button
                            onClick={() => moveShop(idx, 1)}
                            disabled={idx === detail.route_shops.length - 1}
                            className="rounded p-1 text-slate-500 hover:bg-white disabled:opacity-30"
                            title="Move down"
                          >
                            <ArrowDown className="h-4 w-4" />
                          </button>
                          <button
                            onClick={() => handleRemoveShop(rs)}
                            className="rounded p-1 text-rose-500 hover:bg-rose-50"
                            title="Remove from route"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
                {!detail.route_shops?.length && (
                  <EmptyState icon={Store} title="No shops assigned" description="Add shops to build this route's visit sequence." />
                )}
              </div>
            </>
          ) : (
            <p className="py-12 text-center text-sm text-slate-400">Select a route to view shops.</p>
          )}
        </div>
      </div>

      <Modal open={showCreate} onClose={() => !saving && setShowCreate(false)} title="Create New Route">
        <form onSubmit={handleCreateRoute} className="space-y-3">
          <div>
            <label className="label">Route Name *</label>
            <input className="input" required placeholder="e.g. Edappal → Changaramkulam" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </div>
          <div>
            <label className="label">Route Code *</label>
            <input className="input" required placeholder="e.g. RT-EC" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
          </div>
          <div>
            <label className="label">Assigned Sales Staff</label>
            <select className="input" value={form.assigned_sales_staff} onChange={(e) => setForm({ ...form, assigned_sales_staff: e.target.value })}>
              <option value="">Unassigned</option>
              {staff.map((u) => (
                <option key={u.id} value={u.id}>{u.full_name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">Description</label>
            <textarea className="input" rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowCreate(false)} disabled={saving} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={saving} className="btn-primary">{saving ? 'Saving...' : 'Create Route'}</button>
          </div>
        </form>
      </Modal>

      <Modal open={showAddShop} onClose={() => !saving && setShowAddShop(false)} title="Add Shop to Route">
        <form onSubmit={handleAddShop} className="space-y-3">
          <div>
            <label className="label">Select Shop</label>
            <select className="input" required value={addShopId} onChange={(e) => setAddShopId(e.target.value)}>
              <option value="">Choose a shop...</option>
              {shops.map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({s.place})</option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowAddShop(false)} disabled={saving} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={saving} className="btn-primary">{saving ? 'Adding...' : 'Add Shop'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
