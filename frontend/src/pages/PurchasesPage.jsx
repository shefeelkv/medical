import React, { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatCurrency, formatDate, todayISO } from '../lib/format';
import { Badge, Modal, PageHeader } from '../components/UI';

export default function PurchasesPage() {
  const { notify } = useToast();
  const [tab, setTab] = useState('wholesale');
  const [wholesale, setWholesale] = useState([]);
  const [consignments, setConsignments] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [products, setProducts] = useState([]);
  const [showWholesale, setShowWholesale] = useState(false);
  const [showConsignment, setShowConsignment] = useState(false);

  const [wsForm, setWsForm] = useState({
    supplier: '', invoice_number: '', purchase_date: todayISO(), paid_amount: '0',
    product: '', batch_number: '', expiry_date: '', unit_type: 'PIECE', quantity: '10', purchase_price: '',
  });
  const [cgForm, setCgForm] = useState({
    supplier: '', receipt_number: '', received_date: todayISO(),
    product: '', batch_number: '', expiry_date: '', received_qty: '10', unit_cost: '',
  });

  const load = async () => {
    const [wRes, cRes, sRes, pRes] = await Promise.all([
      api.get('/purchases/wholesale/?page_size=50'),
      api.get('/purchases/consignments/?page_size=50'),
      api.get('/purchases/suppliers/?page_size=100'),
      api.get('/products/?page_size=200'),
    ]);
    setWholesale(wRes.data.results || wRes.data);
    setConsignments(cRes.data.results || cRes.data);
    setSuppliers(sRes.data.results || sRes.data);
    setProducts(pRes.data.results || pRes.data);
  };

  useEffect(() => {
    load();
  }, []);

  const submitWholesale = async (e) => {
    e.preventDefault();
    try {
      await api.post('/purchases/wholesale/', {
        supplier: Number(wsForm.supplier),
        invoice_number: wsForm.invoice_number,
        purchase_date: wsForm.purchase_date,
        paid_amount: Number(wsForm.paid_amount || 0),
        items: [{
          product: Number(wsForm.product),
          batch_number: wsForm.batch_number,
          expiry_date: wsForm.expiry_date || null,
          unit_type: wsForm.unit_type,
          quantity: Number(wsForm.quantity),
          purchase_price: Number(wsForm.purchase_price),
        }],
      });
      notify('Wholesale purchase saved & OWNED stock increased');
      setShowWholesale(false);
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const submitConsignment = async (e) => {
    e.preventDefault();
    try {
      await api.post('/purchases/consignments/', {
        supplier: Number(cgForm.supplier),
        receipt_number: cgForm.receipt_number,
        received_date: cgForm.received_date,
        items: [{
          product: Number(cgForm.product),
          batch_number: cgForm.batch_number,
          expiry_date: cgForm.expiry_date || null,
          received_qty: Number(cgForm.received_qty),
          unit_cost: Number(cgForm.unit_cost || 0),
        }],
      });
      notify('Consignment receipt saved & CONSIGNMENT stock tracked separately');
      setShowConsignment(false);
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Purchases"
        subtitle="Wholesale (owned inventory) and Consignment (supplier-owned) tracked separately"
        actions={
          <>
            <button onClick={() => setShowConsignment(true)} className="btn-secondary">
              <Plus className="h-4 w-4" /> Consignment Receipt
            </button>
            <button onClick={() => setShowWholesale(true)} className="btn-primary">
              <Plus className="h-4 w-4" /> Wholesale Purchase
            </button>
          </>
        }
      />

      <div className="flex gap-2 border-b border-slate-200">
        {['wholesale', 'consignment'].map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`border-b-2 px-4 py-2 text-sm font-medium capitalize ${
              tab === t ? 'border-brand-700 text-brand-700' : 'border-transparent text-slate-500'
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {tab === 'wholesale' ? (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Invoice #</th>
                  <th className="px-4 py-3">Supplier</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3 text-right">Total</th>
                  <th className="px-4 py-3 text-right">Paid</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {wholesale.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-3 font-semibold text-brand-700">{w.invoice_number}</td>
                    <td className="px-4 py-3 font-medium">{w.supplier_name}</td>
                    <td className="px-4 py-3 text-xs">{formatDate(w.purchase_date)}</td>
                    <td className="px-4 py-3 text-right font-semibold">{formatCurrency(w.total_amount)}</td>
                    <td className="px-4 py-3 text-right text-emerald-700">{formatCurrency(w.paid_amount)}</td>
                    <td className="px-4 py-3"><Badge label={w.payment_status} /></td>
                  </tr>
                ))}
                {!wholesale.length && <tr><td colSpan={6} className="py-8 text-center text-xs text-slate-400">No wholesale purchases yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Receipt #</th>
                  <th className="px-4 py-3">Supplier</th>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Items (Sold / Unsold)</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {consignments.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-3 font-semibold text-purple-700">{c.receipt_number}</td>
                    <td className="px-4 py-3 font-medium">{c.supplier_name}</td>
                    <td className="px-4 py-3 text-xs">{formatDate(c.received_date)}</td>
                    <td className="px-4 py-3 text-xs">
                      {(c.items || []).map((i) => `${i.product_name}: ${i.sold_qty}/${i.unsold_qty}`).join(', ')}
                    </td>
                    <td className="px-4 py-3"><Badge label={c.status} /></td>
                  </tr>
                ))}
                {!consignments.length && <tr><td colSpan={5} className="py-8 text-center text-xs text-slate-400">No consignment receipts yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Modal open={showWholesale} onClose={() => setShowWholesale(false)} title="New Wholesale Purchase" wide>
        <form onSubmit={submitWholesale} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Supplier *</label>
            <select className="input" required value={wsForm.supplier} onChange={(e) => setWsForm({ ...wsForm, supplier: e.target.value })}>
              <option value="">Select supplier...</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Invoice # *</label>
            <input className="input" required value={wsForm.invoice_number} onChange={(e) => setWsForm({ ...wsForm, invoice_number: e.target.value })} />
          </div>
          <div>
            <label className="label">Product *</label>
            <select className="input" required value={wsForm.product} onChange={(e) => setWsForm({ ...wsForm, product: e.target.value })}>
              <option value="">Select product...</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Batch # *</label>
            <input className="input" required value={wsForm.batch_number} onChange={(e) => setWsForm({ ...wsForm, batch_number: e.target.value })} />
          </div>
          <div>
            <label className="label">Expiry Date</label>
            <input type="date" className="input" value={wsForm.expiry_date} onChange={(e) => setWsForm({ ...wsForm, expiry_date: e.target.value })} />
          </div>
          <div>
            <label className="label">Unit Type</label>
            <select className="input" value={wsForm.unit_type} onChange={(e) => setWsForm({ ...wsForm, unit_type: e.target.value })}>
              <option value="PIECE">Piece (base)</option>
              <option value="BOX">Box</option>
            </select>
          </div>
          <div>
            <label className="label">Quantity *</label>
            <input type="number" min="1" required className="input" value={wsForm.quantity} onChange={(e) => setWsForm({ ...wsForm, quantity: e.target.value })} />
          </div>
          <div>
            <label className="label">Purchase Price / Base Unit (₹) *</label>
            <input type="number" step="0.01" required className="input" value={wsForm.purchase_price} onChange={(e) => setWsForm({ ...wsForm, purchase_price: e.target.value })} />
          </div>
          <div>
            <label className="label">Paid Amount (₹)</label>
            <input type="number" step="0.01" className="input" value={wsForm.paid_amount} onChange={(e) => setWsForm({ ...wsForm, paid_amount: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
            <button type="button" onClick={() => setShowWholesale(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Save Wholesale Purchase</button>
          </div>
        </form>
      </Modal>

      <Modal open={showConsignment} onClose={() => setShowConsignment(false)} title="New Consignment Receipt" wide>
        <form onSubmit={submitConsignment} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Supplier *</label>
            <select className="input" required value={cgForm.supplier} onChange={(e) => setCgForm({ ...cgForm, supplier: e.target.value })}>
              <option value="">Select supplier...</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Receipt # *</label>
            <input className="input" required value={cgForm.receipt_number} onChange={(e) => setCgForm({ ...cgForm, receipt_number: e.target.value })} />
          </div>
          <div>
            <label className="label">Product *</label>
            <select className="input" required value={cgForm.product} onChange={(e) => setCgForm({ ...cgForm, product: e.target.value })}>
              <option value="">Select product...</option>
              {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Batch # *</label>
            <input className="input" required value={cgForm.batch_number} onChange={(e) => setCgForm({ ...cgForm, batch_number: e.target.value })} />
          </div>
          <div>
            <label className="label">Expiry Date</label>
            <input type="date" className="input" value={cgForm.expiry_date} onChange={(e) => setCgForm({ ...cgForm, expiry_date: e.target.value })} />
          </div>
          <div>
            <label className="label">Received Qty (Base Units) *</label>
            <input type="number" min="1" required className="input" value={cgForm.received_qty} onChange={(e) => setCgForm({ ...cgForm, received_qty: e.target.value })} />
          </div>
          <div>
            <label className="label">Unit Cost (₹)</label>
            <input type="number" step="0.01" className="input" value={cgForm.unit_cost} onChange={(e) => setCgForm({ ...cgForm, unit_cost: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2 pt-2 sm:col-span-2">
            <button type="button" onClick={() => setShowConsignment(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Save Consignment</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
