import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, RotateCcw } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { formatCurrency, formatDate, todayISO } from '../lib/format';
import { Badge, Modal, PageHeader } from '../components/UI';

export default function FinancePage() {
  const { notify } = useToast();
  const [creditSummary, setCreditSummary] = useState({ total_outstanding: 0, shops: [] });
  const [payments, setPayments] = useState([]);
  const [shops, setShops] = useState([]);
  const [showPay, setShowPay] = useState(false);
  const [payForm, setPayForm] = useState({
    shop: '', amount: '', payment_method: 'CASH', payment_date: todayISO(),
    reference_no: '', notes: '', is_advance: false,
  });

  const load = async () => {
    const [cRes, pRes, sRes] = await Promise.all([
      api.get('/finance/ledger/credit_summary/'),
      api.get('/finance/payments/?page_size=50'),
      api.get('/shops/?page_size=200'),
    ]);
    setCreditSummary(cRes.data);
    setPayments(pRes.data.results || pRes.data);
    setShops(sRes.data.results || sRes.data);
  };

  useEffect(() => {
    load();
  }, []);

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    try {
      await api.post('/finance/payments/', { ...payForm, shop: Number(payForm.shop), amount: Number(payForm.amount) });
      notify('Payment recorded and ledger updated');
      setShowPay(false);
      setPayForm({ shop: '', amount: '', payment_method: 'CASH', payment_date: todayISO(), reference_no: '', notes: '', is_advance: false });
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const handleReverse = async (payment) => {
    const reason = window.prompt(`Reason for reversing ${payment.payment_number}?`);
    if (!reason) return;
    try {
      await api.post(`/finance/payments/${payment.id}/reverse/`, { reason });
      notify('Payment reversal entry created');
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Payments & Credit"
        subtitle="Ledger-backed receivables — historical payments are never deleted, only reversed"
        actions={
          <button onClick={() => setShowPay(true)} className="btn-primary">
            <Plus className="h-4 w-4" /> Record Payment
          </button>
        }
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="card p-5">
          <p className="text-xs font-medium text-slate-500">Total Outstanding Credit</p>
          <p className="mt-1 text-3xl font-bold text-rose-600">{formatCurrency(creditSummary.total_outstanding)}</p>
          <p className="mt-1 text-xs text-slate-500">{creditSummary.shops.length} shop(s) with non-zero balance</p>
        </div>
        <div className="card overflow-hidden lg:col-span-2">
          <div className="border-b border-slate-100 px-5 py-3">
            <h3 className="text-sm font-semibold text-slate-900">Outstanding Shop Balances</h3>
          </div>
          <div className="max-h-60 overflow-y-auto">
            <table className="w-full text-left text-sm">
              <tbody className="divide-y divide-slate-100">
                {creditSummary.shops.map((s) => (
                  <tr key={s.shop_id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5">
                      <Link to={`/shops/${s.shop_id}`} className="font-medium text-slate-900 hover:text-brand-700">{s.shop_name}</Link>
                      <p className="text-xs text-slate-500">{s.place} · {s.route_name}</p>
                    </td>
                    <td className={`px-5 py-2.5 text-right font-bold ${s.balance > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                      {formatCurrency(s.balance)}
                    </td>
                  </tr>
                ))}
                {!creditSummary.shops.length && (
                  <tr><td colSpan={2} className="py-6 text-center text-xs text-slate-400">No outstanding credit.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="border-b border-slate-100 px-5 py-4">
          <h3 className="text-sm font-semibold text-slate-900">Payment History</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Payment #</th>
                <th className="px-4 py-3">Shop</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Method</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3">By</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/60">
                  <td className="whitespace-nowrap px-4 py-3 font-medium">
                    {p.payment_number}
                    {p.is_reversal && <span className="ml-1.5"><Badge label="REVERSAL" variant="CANCELLED" /></span>}
                    {p.has_been_reversed && <span className="ml-1.5"><Badge label="REVERSED" variant="DRAFT" /></span>}
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-900">{p.shop_name}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-xs text-slate-600">{formatDate(p.payment_date)}</td>
                  <td className="px-4 py-3 text-xs">{p.payment_method}</td>
                  <td className={`whitespace-nowrap px-4 py-3 text-right font-semibold ${p.is_reversal ? 'text-rose-600' : 'text-emerald-700'}`}>
                    {formatCurrency(p.amount)}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">{p.created_by_name}</td>
                  <td className="px-4 py-3 text-right">
                    {!p.is_reversal && !p.has_been_reversed && (
                      <button onClick={() => handleReverse(p)} className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50">
                        <RotateCcw className="h-3.5 w-3.5" /> Reverse
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!payments.length && (
                <tr><td colSpan={7} className="py-8 text-center text-xs text-slate-400">No payments recorded yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={showPay} onClose={() => setShowPay(false)} title="Record Payment">
        <form onSubmit={handleRecordPayment} className="space-y-3">
          <div>
            <label className="label">Shop *</label>
            <select className="input" required value={payForm.shop} onChange={(e) => setPayForm({ ...payForm, shop: e.target.value })}>
              <option value="">Select shop...</option>
              {shops.map((s) => (
                <option key={s.id} value={s.id}>{s.name} (Bal: {formatCurrency(s.outstanding_balance)})</option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Amount (₹) *</label>
              <input type="number" step="0.01" min="0.01" required className="input" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} />
            </div>
            <div>
              <label className="label">Method</label>
              <select className="input" value={payForm.payment_method} onChange={(e) => setPayForm({ ...payForm, payment_method: e.target.value })}>
                <option value="CASH">Cash</option>
                <option value="UPI">UPI</option>
                <option value="BANK_TRANSFER">Bank Transfer</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label">Date</label>
              <input type="date" className="input" value={payForm.payment_date} onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })} />
            </div>
            <div>
              <label className="label">Ref / UPI #</label>
              <input className="input" value={payForm.reference_no} onChange={(e) => setPayForm({ ...payForm, reference_no: e.target.value })} />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600">
            <input type="checkbox" checked={payForm.is_advance} onChange={(e) => setPayForm({ ...payForm, is_advance: e.target.checked })} />
            Mark as advance payment
          </label>
          <div>
            <label className="label">Notes</label>
            <input className="input" value={payForm.notes} onChange={(e) => setPayForm({ ...payForm, notes: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowPay(false)} className="btn-secondary">Cancel</button>
            <button type="submit" className="btn-primary">Save Payment</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
