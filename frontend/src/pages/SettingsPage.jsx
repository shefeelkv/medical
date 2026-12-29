import React, { useEffect, useState } from 'react';
import { Database, ShieldCheck, RefreshCw, Plus, Pencil } from 'lucide-react';
import { api, extractErrorMessage } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { formatDate } from '../lib/format';
import { Badge, Modal, PageHeader } from '../components/UI';

export default function SettingsPage() {
  const { user: currentUser, hasRole } = useAuth();
  const { notify } = useToast();
  const isAdmin = hasRole('ADMIN');
  const [config, setConfig] = useState(null);
  const [users, setUsers] = useState([]);
  const [backups, setBackups] = useState([]);
  const [logs, setLogs] = useState([]);
  const [runningBackup, setRunningBackup] = useState(false);
  const [savingUser, setSavingUser] = useState(false);
  const [showUser, setShowUser] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [userForm, setUserForm] = useState({
    username: '', full_name: '', phone: '', password: '', role_codes: ['SALES'], is_active: true,
  });

  const load = async () => {
    try {
      const cfg = await api.get('/audit/config/');
      setConfig(cfg.data);
      if (isAdmin) {
        const [uRes, bRes, lRes] = await Promise.all([
          api.get('/auth/users/?page_size=50'),
          api.get('/audit/backups/?page_size=20'),
          api.get('/audit/logs/?page_size=30'),
        ]);
        setUsers(uRes.data.results || uRes.data);
        setBackups(bRes.data.results || bRes.data);
        setLogs(lRes.data.results || lRes.data);
      }
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const triggerBackup = async () => {
    setRunningBackup(true);
    try {
      const { data } = await api.post('/audit/backups/run_backup/');
      notify(`Backup verified: ${data.filename}`);
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setRunningBackup(false);
    }
  };

  const verifyBackup = async (id) => {
    try {
      await api.post(`/audit/backups/${id}/verify/`);
      notify('Checksum verified successfully');
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    }
  };

  const openCreateUser = () => {
    setEditingUser(null);
    setUserForm({ username: '', full_name: '', phone: '', password: '', role_codes: ['SALES'], is_active: true });
    setShowUser(true);
  };

  const openEditUser = (u) => {
    setEditingUser(u);
    setUserForm({
      username: u.username,
      full_name: u.full_name || '',
      phone: u.phone || '',
      password: '',
      role_codes: u.assigned_role_codes?.length ? u.assigned_role_codes : ['SALES'],
      is_active: u.is_active !== false,
    });
    setShowUser(true);
  };

  const saveUser = async (e) => {
    e.preventDefault();
    if (savingUser) return;
    if (!userForm.role_codes.length) {
      notify('Select at least one role', 'error');
      return;
    }
    setSavingUser(true);
    try {
      if (editingUser) {
        const payload = {
          full_name: userForm.full_name,
          phone: userForm.phone,
          role_codes: userForm.role_codes,
          is_active: userForm.is_active,
        };
        if (userForm.password.trim()) {
          payload.password = userForm.password.trim();
        }
        await api.patch(`/auth/users/${editingUser.id}/`, payload);
        notify('User updated');
      } else {
        await api.post('/auth/users/', userForm);
        notify('User created');
      }
      setShowUser(false);
      setEditingUser(null);
      setUserForm({ username: '', full_name: '', phone: '', password: '', role_codes: ['SALES'], is_active: true });
      load();
    } catch (err) {
      notify(extractErrorMessage(err), 'error');
    } finally {
      setSavingUser(false);
    }
  };

  const toggleRole = (code) => {
    setUserForm((prev) => {
      const exists = prev.role_codes.includes(code);
      return { ...prev, role_codes: exists ? prev.role_codes.filter((c) => c !== code) : [...prev.role_codes, code] };
    });
  };

  const isCloudManaged = Boolean(config?.managed_cloud_backups);

  return (
    <div className="space-y-6">
      <PageHeader
        backTo="/more"
        title="Settings, Users & Backups"
        subtitle="System status, staff roles, cloud backups & recent activity"
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="card p-4">
          <p className="text-xs text-slate-500">Database Engine</p>
          <p className="mt-1 text-base font-bold text-slate-900">{config?.db_engine || '—'}</p>
          <p className="mt-1 text-xs text-slate-500">Retention policy: {config?.backup_retention_days || 180}+ days</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-slate-500">GST Status</p>
          <p className="mt-1 text-base font-bold text-slate-900">{config?.gst_enabled ? 'Enabled' : 'Optional on Bills'}</p>
          <p className="mt-1 text-xs text-slate-500">Toggle GSTIN per bill in Step 3</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-slate-500">Cloud Backups</p>
          <p className="mt-1 text-base font-bold text-slate-900">
            {isCloudManaged
              ? 'Automatic (Neon)'
              : config?.backup_encrypted_configured
                ? 'Fernet Encrypted'
                : 'Checksum Verified'}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {isCloudManaged
              ? 'Managed automatically by Neon PostgreSQL'
              : 'Manual local backups enabled'}
          </p>
        </div>
      </div>

      {isAdmin && (
        <>
          <div className="card overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-4">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-brand-700" />
                <h3 className="text-sm font-semibold text-slate-900">Database Backups</h3>
              </div>
              {!isCloudManaged && (
                <button onClick={triggerBackup} disabled={runningBackup} className="btn-primary px-3 py-1.5 text-xs">
                  <RefreshCw className={`h-3.5 w-3.5 ${runningBackup ? 'animate-spin' : ''}`} /> Run Backup Now
                </button>
              )}
            </div>
            {isCloudManaged ? (
              <div className="px-5 py-5 text-xs text-slate-600">
                Your live database is hosted on <span className="font-semibold text-slate-900">Neon PostgreSQL</span>, which handles automatic cloud backups and point-in-time recovery. Use <span className="font-semibold text-slate-900">Reports &amp; Exports</span> anytime to download Excel/PDF copies.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                    <tr>
                      <th className="px-4 py-3">File</th>
                      <th className="px-4 py-3">Size</th>
                      <th className="px-4 py-3">SHA-256</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {backups.map((b) => (
                      <tr key={b.id}>
                        <td className="px-4 py-3 text-xs font-medium">{b.filename}</td>
                        <td className="px-4 py-3 text-xs">{(b.size_bytes / 1024).toFixed(1)} KB</td>
                        <td className="px-4 py-3 font-mono text-[11px] text-slate-500">{b.sha256_checksum?.slice(0, 14)}...</td>
                        <td className="px-4 py-3"><Badge label={b.status} /></td>
                        <td className="px-4 py-3 text-right">
                          <button onClick={() => verifyBackup(b.id)} className="text-xs font-medium text-brand-700 hover:underline">
                            Verify
                          </button>
                        </td>
                      </tr>
                    ))}
                    {!backups.length && (
                      <tr>
                        <td colSpan={5} className="px-4 py-6 text-center text-xs text-slate-400">
                          No backup records yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="card overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-brand-700" />
                <h3 className="text-sm font-semibold text-slate-900">Users & Multi-Role Access</h3>
              </div>
              <button onClick={openCreateUser} className="btn-secondary px-3 py-1.5 text-xs">
                <Plus className="h-3.5 w-3.5" /> Add User
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">User</th>
                    <th className="px-4 py-3">Phone</th>
                    <th className="px-4 py-3">Roles</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {users.map((u) => (
                    <tr key={u.id}>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{u.full_name || u.username}</p>
                        <p className="text-xs text-slate-500">@{u.username}</p>
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs">{u.phone || '—'}</td>
                      <td className="whitespace-nowrap px-4 py-3 text-xs font-medium text-brand-700">{(u.assigned_role_codes || []).join(', ')}</td>
                      <td className="px-4 py-3"><Badge label={u.is_active ? 'Active' : 'Inactive'} variant={u.is_active ? 'DELIVERED' : 'CANCELLED'} /></td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openEditUser(u)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Pencil className="h-3.5 w-3.5" /> Edit
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!users.length && (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center text-xs text-slate-400">
                        No users found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="card overflow-hidden">
            <div className="border-b border-slate-100 px-5 py-4">
              <h3 className="text-sm font-semibold text-slate-900">Recent Audit Log</h3>
            </div>
            <div className="max-h-72 overflow-x-auto overflow-y-auto">
              <table className="w-full text-left text-sm">
                <tbody className="divide-y divide-slate-100">
                  {logs.map((l) => (
                    <tr key={l.id}>
                      <td className="whitespace-nowrap px-4 py-2 text-xs text-slate-500">{formatDate(l.created_at)}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-xs font-semibold">{l.username}</td>
                      <td className="px-4 py-2"><Badge label={l.action} /></td>
                      <td className="px-4 py-2 text-xs text-slate-700">{l.summary}</td>
                    </tr>
                  ))}
                  {!logs.length && (
                    <tr>
                      <td colSpan={4} className="px-4 py-6 text-center text-xs text-slate-400">
                        No activity logs yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <Modal open={showUser} onClose={() => !savingUser && setShowUser(false)} title={editingUser ? `Edit @${editingUser.username}` : 'Create Staff User'}>
        <form onSubmit={saveUser} className="space-y-3">
          {!editingUser && (
            <div>
              <label className="label">Username *</label>
              <input className="input" required value={userForm.username} onChange={(e) => setUserForm({ ...userForm, username: e.target.value })} />
            </div>
          )}
          <div>
            <label className="label">Full Name *</label>
            <input className="input" required value={userForm.full_name} onChange={(e) => setUserForm({ ...userForm, full_name: e.target.value })} />
          </div>
          <div>
            <label className="label">Phone</label>
            <input className="input" inputMode="tel" value={userForm.phone} onChange={(e) => setUserForm({ ...userForm, phone: e.target.value })} />
          </div>
          <div>
            <label className="label">{editingUser ? 'New Password (optional)' : 'Password *'}</label>
            <input
              type="password"
              minLength={6}
              required={!editingUser}
              placeholder={editingUser ? 'Leave blank to keep current password' : ''}
              className="input"
              value={userForm.password}
              onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
            />
          </div>
          <div>
            <label className="label">Roles (Multi-role supported)</label>
            <div className="flex gap-3 pt-1 text-xs">
              {['ADMIN', 'SALES', 'DELIVERY'].map((code) => (
                <label key={code} className="flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={userForm.role_codes.includes(code)} onChange={() => toggleRole(code)} />
                  {code}
                </label>
              ))}
            </div>
          </div>
          {editingUser && editingUser.id !== currentUser?.id && (
            <label className="flex cursor-pointer items-center gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={userForm.is_active}
                onChange={(e) => setUserForm({ ...userForm, is_active: e.target.checked })}
              />
              <span>Account Active (Uncheck to disable login)</span>
            </label>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowUser(false)} disabled={savingUser} className="btn-secondary">Cancel</button>
            <button type="submit" disabled={savingUser} className="btn-primary">
              {savingUser ? 'Saving...' : editingUser ? 'Save Changes' : 'Create User'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
