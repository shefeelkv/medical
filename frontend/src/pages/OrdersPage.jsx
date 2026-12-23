import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, RefreshCw, ClipboardList, Truck } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatCurrency, formatDate } from '../lib/format';
import { Badge, EmptyState, PageHeader, SkeletonRows } from '../components/UI';

export default function OrdersPage() {
  const { notify } = useToast();
  const [orders, setOrders] = useState([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page_size: '100' });
      if (statusFilter) params.set('status', statusFilter);
      if (search) params.set('search', search);
      const { data } = await api.get(`/orders/?${params.toString()}`);
      setOrders(data.results || data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [statusFilter, search]);

  const repeatOrder = async (id) => {
    try {
      const { data } = await api.post(`/orders/${id}/repeat/`);
      notify(`Created repeat order ${data.order_number}`);
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Orders"
        subtitle="Track order status, pending deliveries, and repeat orders"
        actions={
          <Link to="/orders/new" className="btn-primary">
            <Plus className="h-4 w-4" /> New Order
          </Link>
        }
      />

      <div className="card flex flex-col gap-3 p-4 sm:flex-row">
        <input
          className="input flex-1"
          placeholder="Search by order # or shop..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className="input sm:w-52" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All Statuses</option>
          <option value="DRAFT">Draft</option>
          <option value="CONFIRMED">Confirmed</option>
          <option value="PENDING_DELIVERY">Pending Delivery</option>
          <option value="PARTIALLY_DELIVERED">Partially Delivered</option>
          <option value="DELIVERED">Delivered</option>
          <option value="CANCELLED">Cancelled</option>
        </select>
      </div>

      {loading ? (
        <SkeletonRows rows={5} />
      ) : !orders.length ? (
        <EmptyState
          icon={ClipboardList}
          title="No orders found"
          description="Create your first shop order using the fast mobile order form."
          action={<Link to="/orders/new" className="btn-primary">New Order</Link>}
        />
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Order #</th>
                  <th className="px-4 py-3">Shop</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Qty (Del/Ord)</th>
                  <th className="px-4 py-3 text-right">Order Value</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((o) => (
                  <tr key={o.id} className="hover:bg-slate-50/60">
                    <td className="whitespace-nowrap px-4 py-3 font-semibold text-brand-700">{o.order_number}</td>
                    <td className="px-4 py-3">
                      <Link to={`/shops/${o.shop}`} className="font-medium text-slate-900 hover:underline">
                        {o.shop_name}
                      </Link>
                      <p className="text-xs text-slate-500">{o.route_name || o.shop_place}</p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{formatDate(o.order_date)}</td>
                    <td className="px-4 py-3 text-xs font-medium text-slate-700">
                      {o.total_delivered_base} / {o.total_ordered_base}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-semibold">{formatCurrency(o.total_amount)}</td>
                    <td className="px-4 py-3"><Badge label={o.status} /></td>
                    <td className="whitespace-nowrap px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {['CONFIRMED', 'PENDING_DELIVERY', 'PARTIALLY_DELIVERED'].includes(o.status) && (
                          <Link to={`/deliveries?order=${o.id}`} className="btn-secondary px-2.5 py-1 text-xs">
                            <Truck className="h-3.5 w-3.5" /> Deliver
                          </Link>
                        )}
                        <button
                          onClick={() => repeatOrder(o.id)}
                          className="btn-secondary px-2.5 py-1 text-xs"
                          title="Repeat as new order"
                        >
                          <RefreshCw className="h-3.5 w-3.5" /> Repeat
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
