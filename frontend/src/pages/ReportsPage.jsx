import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { api } from '../lib/api';
import { todayISO } from '../lib/format';
import { PageHeader, SkeletonRows } from '../components/UI';

const REPORTS = [
  { id: 'daily_sales', label: 'Daily Sales' },
  { id: 'weekly_sales', label: 'Weekly Sales' },
  { id: 'monthly_sales', label: 'Monthly Sales' },
  { id: 'shop_sales', label: 'Shop-wise Sales' },
  { id: 'product_sales', label: 'Product-wise Sales' },
  { id: 'route_sales', label: 'Route-wise Sales' },
  { id: 'staff_sales', label: 'Staff-wise Sales' },
  { id: 'outstanding_credit', label: 'Outstanding Credit' },
  { id: 'payment_collection', label: 'Payment Collection' },
  { id: 'stock', label: 'Stock Report' },
  { id: 'purchase', label: 'Purchase Report' },
  { id: 'expiry', label: 'Expiry Report' },
  { id: 'profit', label: 'Profit Report' },
];

export default function ReportsPage() {
  const [reportType, setReportType] = useState('shop_sales');
  const [startDate, setStartDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [endDate, setEndDate] = useState(todayISO());
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const { data } = await api.get(`/reports/${reportType}/?start_date=${startDate}&end_date=${endDate}`);
      setResult(data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [reportType, startDate, endDate]);

  const exportFile = async (format) => {
    const res = await api.get(
      `/reports/${reportType}/?start_date=${startDate}&end_date=${endDate}&export=${format}`,
      { responseType: 'blob' }
    );
    const url = window.URL.createObjectURL(res.data);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reportType}_${startDate}_to_${endDate}.${format === 'excel' ? 'xlsx' : 'pdf'}`;
    a.click();
    window.URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Reports & Exports"
        subtitle="Business reports generated from real database records with Excel & PDF export"
        actions={
          <>
            <button onClick={() => exportFile('excel')} className="btn-secondary">
              <FileSpreadsheet className="h-4 w-4 text-emerald-700" /> Excel
            </button>
            <button onClick={() => exportFile('pdf')} className="btn-primary">
              <FileText className="h-4 w-4" /> PDF
            </button>
          </>
        }
      />

      <div className="card grid grid-cols-1 gap-3 p-4 sm:grid-cols-4">
        <div className="sm:col-span-2">
          <label className="label">Report Type</label>
          <select className="input" value={reportType} onChange={(e) => setReportType(e.target.value)}>
            {REPORTS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Start Date</label>
          <input type="date" className="input" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </div>
        <div>
          <label className="label">End Date</label>
          <input type="date" className="input" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
        </div>
      </div>

      {loading ? (
        <SkeletonRows rows={5} />
      ) : (
        <div className="card overflow-hidden">
          <div className="border-b border-slate-100 px-5 py-3">
            <h3 className="text-sm font-semibold text-slate-900">{result?.title}</h3>
            <p className="text-xs text-slate-500">{result?.row_count ?? 0} row(s)</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  {(result?.headers || []).map((h, i) => <th key={i} className="px-4 py-3">{h}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(result?.rows || []).map((r, ri) => (
                  <tr key={ri}>
                    {r.map((cell, ci) => <td key={ci} className="whitespace-nowrap px-4 py-3 text-xs text-slate-700">{cell}</td>)}
                  </tr>
                ))}
                {!result?.rows?.length && (
                  <tr><td colSpan={result?.headers?.length || 1} className="py-8 text-center text-xs text-slate-400">No records for selected range.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
