import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, EyeOff, Lock, User } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, extractErrorMessage } from '../lib/api';
import { writeCache } from '../lib/swrCache';
import { saveCache } from '../lib/offlineDb';

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await login(username.trim(), password);
      try {
        const res = await Promise.race([
          api.get('/shops/due_today/?view=summary'),
          new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1200)),
        ]);
        if (res?.data) {
          writeCache('today_summary', res.data);
          saveCache('today_summary', res.data).catch(() => {});
        }
      } catch {
        // TodayPage will finish loading in background
      }
      navigate('/', { replace: true });
    } catch (err) {
      setError(extractErrorMessage(err) || 'Invalid credentials');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
      <div className="w-full max-w-md">
        <div className="mb-8 text-center">
          <img src="/logo.png" alt="MY SYNERGY" className="mx-auto mb-3 h-12 w-auto max-w-[260px] object-contain" />
          <p className="mt-1 text-sm text-slate-500">Ayurvedic Products Distribution Management</p>
        </div>

        <form onSubmit={handleSubmit} className="card space-y-4 p-6 sm:p-8">
          <h2 className="text-lg font-semibold text-slate-900">Sign in to your account</h2>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="label">Username</label>
            <div className="relative">
              <User className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <input
                type="text"
                required
                autoFocus
                autoComplete="username"
                autoCapitalize="none"
                className="input py-2.5 pl-9 text-base"
                placeholder="Enter username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="label">Password</label>
            <div className="relative">
              <Lock className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
              <input
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                className="input py-2.5 pl-9 pr-11 text-base"
                placeholder="Enter password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2 top-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button type="submit" disabled={loading} className="btn-primary w-full py-3 text-base font-bold">
            {loading ? 'Signing in...' : 'Sign In'}
          </button>

          <p className="pt-2 text-center text-xs text-slate-400">
            Secure login · Cloud synced across your devices
          </p>
        </form>
      </div>
    </div>
  );
}
