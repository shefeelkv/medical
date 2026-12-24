import React, { createContext, useContext, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { clearOfflineCache } from '../lib/offlineDb';
import { clearCache } from '../lib/swrCache';

const AuthContext = createContext(null);

function clearSessionCaches() {
  clearCache();
  clearOfflineCache();
  try {
    localStorage.removeItem('last_snapshot_sync_at');
  } catch {
    // ignore storage errors
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('user') || 'null');
    } catch {
      return null;
    }
  });
  const [loading, setLoading] = useState(() => {
    const hasToken = Boolean(localStorage.getItem('access_token'));
    const hasCachedUser = Boolean(localStorage.getItem('user'));
    return hasToken && !hasCachedUser;
  });

  useEffect(() => {
    const token = localStorage.getItem('access_token');
    if (!token) {
      setLoading(false);
      return;
    }
    api
      .get('/auth/me/')
      .then(({ data }) => {
        setUser(data);
        localStorage.setItem('user', JSON.stringify(data));
      })
      .catch((err) => {
        const status = err?.response?.status;
        if (status === 401 || status === 403) {
          setUser(null);
          localStorage.removeItem('access_token');
          localStorage.removeItem('refresh_token');
          localStorage.removeItem('user');
          clearSessionCaches();
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const login = async (username, password) => {
    const { data } = await api.post('/auth/login/', { username, password });
    clearSessionCaches();
    localStorage.setItem('access_token', data.access);
    localStorage.setItem('refresh_token', data.refresh);
    localStorage.setItem('user', JSON.stringify(data.user));
    setUser(data.user);
    return data.user;
  };

  const logout = async () => {
    try {
      const refresh = localStorage.getItem('refresh_token');
      if (refresh) await api.post('/auth/logout/', { refresh });
    } catch {
      // ignore network error on logout
    }
    localStorage.removeItem('access_token');
    localStorage.removeItem('refresh_token');
    localStorage.removeItem('user');
    clearSessionCaches();
    setUser(null);
  };

  const hasRole = (...codes) => {
    if (!user) return false;
    if (user.is_superuser) return true;
    return codes.some((c) => (user.roles || []).includes(c));
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, hasRole }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
