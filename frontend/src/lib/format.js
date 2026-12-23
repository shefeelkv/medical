export function formatCurrency(value) {
  const num = Number(value || 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

export const STATUS_COLORS = {
  DRAFT: 'bg-slate-100 text-slate-700',
  CONFIRMED: 'bg-blue-50 text-blue-700 ring-1 ring-blue-200',
  PENDING_DELIVERY: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200',
  PARTIALLY_DELIVERED: 'bg-orange-50 text-orange-700 ring-1 ring-orange-200',
  DELIVERED: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200',
  CANCELLED: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200',
  PAID: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200',
  PARTIAL: 'bg-amber-50 text-amber-700 ring-1 ring-amber-200',
  UNPAID: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200',
  VERIFIED: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200',
  FAILED: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200',
  OWNED: 'bg-brand-50 text-brand-700 ring-1 ring-brand-200',
  CONSIGNMENT: 'bg-purple-50 text-purple-700 ring-1 ring-purple-200',
  VISITED: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200',
  NOT_VISITED: 'bg-slate-100 text-slate-600',
};
