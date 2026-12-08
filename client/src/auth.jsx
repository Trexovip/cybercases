import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { api } from './api.js';

const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

export const ROLE_LABEL = { admin: 'Admin', ops: 'Operations', legal: 'Legal', ceo: 'CEO', lawyer: 'Lawyer', customer: 'Customer' };

/** Mirrors the server's permission rules so the UI only shows what will work. */
export function can(user, action, settings = {}) {
  const r = user?.role;
  if (!r) return false;
  if (r === 'admin') return true;
  if (r === 'customer') return false;   // customers use the portal only
  switch (action) {
    case 'case.create': return r !== 'lawyer';
    case 'case.ops': return r === 'ops';
    case 'case.legal': return r === 'ops' || r === 'legal';
    case 'case.solve': return r === 'ops' || r === 'legal';
    case 'recovery.add': return r === 'ops';
    case 'customer.manage': return r === 'ops';
    case 'customer.view': return r !== 'lawyer';
    case 'approve.money': return r === 'ceo';
    case 'approve.fee': return r === 'legal';
    case 'lawyer.add': return (r === 'ops' && settings.opsCanAddLawyers !== false) || (r === 'legal' && !!settings.legalCanAddLawyers);
    case 'reports': return r !== 'lawyer';
    case 'audit': return r === 'ceo';
    default: return false;
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(undefined);   // undefined = loading, null = signed out
  const [settings, setSettings] = useState({});

  const refresh = useCallback(async () => {
    try {
      const me = await api.get('/auth/me');
      if (me.role === 'customer') { const p = await api.get('/portal/me'); setSettings({ companyName: p.companyName, demoMode: p.demoMode }); setUser({ ...me, customer: p.customer }); return; }
      setUser(me);
      setSettings(await api.get('/settings'));
    } catch { setUser(null); }
  }, []);

  useEffect(() => {
    refresh();
    const onLogout = () => setUser(null);
    window.addEventListener('ccd:logout', onLogout);
    return () => window.removeEventListener('ccd:logout', onLogout);
  }, [refresh]);

  const login = async (username, password) => { await api.post('/auth/login', { username, password }); await refresh(); };
  const logout = async () => { await api.post('/auth/logout').catch(() => {}); setUser(null); };

  return <AuthCtx.Provider value={{ user, settings, setSettings, login, logout, refresh, can: (a) => can(user, a, settings) }}>{children}</AuthCtx.Provider>;
}
