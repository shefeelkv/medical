import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Plus, Fuel, Users, Wallet, Pencil, Trash2 } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { clearCache, readCache, writeCache } from '../lib/swrCache';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatCurrency, formatDate, todayISO } from '../lib/format';
import { Modal, SkeletonRows } from '../components/UI';

const CATS = [
  { id: 'FUEL', label: 'Fuel', icon: Fuel },
  { id: 'SALARY', label: 'Salary', icon: Users },
  { id: 'OTHER', label: 'Other', icon: Wallet },
];

export default function ExpensesPage() {
  const { hasRole } = useAuth();
  const isAdmin = hasRole('ADMIN');
  const { notify } = useToast();
  const [expenses, setExpenses] = useState(() => readCache('expenses_list') || []);
  const [loading, setLoading] = useState(() => !readCache('expenses_list'));
  const [saving, setSaving] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState({ category: 'FUEL', amount: '', expense_date: todayISO(), notes: '' });

  const load = async () => {
    if (!readCache('expenses_list')) setLoading(true);
    try {
      const { data } = await api.get('/finance/expenses/?page_size=100');
      const list = data.results || data;
      setExpenses(list);
      writeCache('expenses_list', list);
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const total = expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);

  const openAdd = () => {
    setEditing(null);
    setForm({ category: 'FUEL', amount: '', expense_date: todayISO(), notes: '' });
    setShowModal(true);
  };

  const openEdit = (ex) => {
    setEditing(ex);
    setForm({
      category: ex.category || 'FUEL',
      amount: String(ex.amount || ''),
      expense_date: ex.expense_date || todayISO(),
      notes: ex.notes || '',
    });
    setShowModal(true);
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const payload = { ...form, amount: Number(form.amount) };
      if (editing) {
        await api.patch(`/finance/expenses/${editing.id}/`, payload);
        notify('Expense updated');
      } else {
        await api.post('/finance/expenses/', payload);
        notify('Expense saved');
      }
      clearCache('pnl');
      clearCache('today_summary');
      setShowModal(false);
      setEditing(null);
      setForm({ category: 'FUEL', amount: '', expense_date: todayISO(), notes: '' });
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (ex) => {
    if (!window.confirm(`Delete ${ex.category} (${formatCurrency(ex.amount)})?`)) return;
    try {
      await api.delete(`/finance/expenses/${ex.id}/`);
      clearCache('pnl');
      clearCache('today_summary');
      notify('Expense deleted');
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link to="/more" className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 bg-white text-brand-900">
            <ArrowLeft className="h-5 w-5" />
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-brand-900">Expenses</h1>
            <p className="text-xs text-slate-500">Total listed: {formatCurrency(total)}</p>
          </div>
        </div>
        <button onClick={openAdd} className="btn-primary px-4 py-3 text-sm">
          <Plus className="h-4 w-4" /> Add
        </button>
      </div>

      {loading ? (
        <SkeletonRows rows={4} />
      ) : !expenses.length ? (
        <div className="card p-10 text-center text-sm text-slate-400">No expenses recorded yet.</div>
      ) : (
        <div className="space-y-2.5">
          {expenses.map((ex) => (
            <div key={ex.id} className="card flex items-center justify-between gap-3 p-4">
              <div className="min-w-0 flex-1">
                <p className="text-base font-bold text-slate-900">{ex.category}</p>
                <p className="truncate text-xs text-slate-500">
                  {formatDate(ex.expense_date)}{ex.notes ? ` · ${ex.notes}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <p className="text-lg font-bold text-rose-600">{formatCurrency(ex.amount)}</p>
                <button
                  type="button"
                  onClick={() => openEdit(ex)}
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-brand-800"
                  title="Edit expense"
                >
                  <Pencil className="h-4 w-4" />
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => handleDelete(ex)}
                    className="flex h-9 w-9 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100"
                    title="Delete expense"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={showModal} onClose={() => !saving && setShowModal(false)} title={editing ? 'Edit Expense' : 'Add Expense'}>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {CATS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setForm({ ...form, category: id })}
                className={`flex flex-col items-center gap-1 rounded-xl py-3 text-xs font-bold ${
                  form.category === id ? 'bg-brand-800 text-white' : 'bg-slate-100 text-slate-700'
                }`}
              >
                <Icon className="h-5 w-5" />
                {label}
              </button>
            ))}
          </div>
          <div>
            <label className="label">Amount (₹) *</label>
            <input type="number" inputMode="decimal" min="1" step="0.01" required autoFocus className="input py-3 text-xl font-bold" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          </div>
          <div>
            <label className="label">Date</label>
            <input type="date" className="input py-2.5" value={form.expense_date} onChange={(e) => setForm({ ...form, expense_date: e.target.value })} />
          </div>
          <div>
            <label className="label">Notes (optional)</label>
            <input className="input py-2.5" placeholder="e.g. Petrol for Edappal route" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </div>
          <button type="submit" disabled={saving} className="btn-primary w-full py-3.5 text-base font-bold disabled:opacity-50">
            {saving ? 'Saving...' : editing ? 'Update Expense' : 'Save Expense'}
          </button>
        </form>
      </Modal>
    </div>
  );
}
