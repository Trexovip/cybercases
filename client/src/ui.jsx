import { createContext, useContext, useState, useCallback, useEffect } from 'react';

export const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: Math.abs(Number(n || 0)) >= 1000 ? 0 : 2 });
export const fmtD = d => (d ? new Date(String(d).slice(0, 10) + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
export const escHtml = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const today = () => new Date().toISOString().slice(0, 10);
export const ago = iso => {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  return fmtD(iso);
};
export const STATUSES = ['Open', 'Under legal', 'Solved', 'Closed'];
export const ACTIONS = ['Debit freeze', 'Lien', 'Not marked yet'];
export const LEVELS = ['Layer 1', 'Layer 2', 'Layer 3', 'Layer 4+'];
export const PROOF_TYPES = ['Complaint / NCRP acknowledgement', 'Police or court notice', 'ID or KYC document', 'Settlement / payment proof', 'Lien or freeze removal letter', 'Bank statement', 'Lien or freeze letter', 'Lawyer invoice', 'Court order', 'Dispute payment proof', 'Recovery receipt', 'Other'];
export const RELEASE = { Pending: 'Removal pending', Removed: 'Lien / freeze removed', NA: 'Nothing to remove' };

export const Pill = ({ tone = '', children, title }) => <span className={`pill ${tone}`} title={title}>{children}</span>;
export const StatusPill = ({ s }) => <Pill tone={{ Open: 'amber', 'Under legal': 'brand', Solved: 'green', Closed: '' }[s]}>{s}</Pill>;
export const ReleasePill = ({ c }) => (c.status === 'Solved' || c.status === 'Closed')
  ? (c.bankRelease === 'Removed' ? <Pill tone="green">Removed</Pill> : c.bankRelease === 'NA' ? <Pill>Nothing to remove</Pill> : <Pill tone="amber">Removal pending</Pill>) : null;
export const RiskPill = ({ risk }) => !risk || risk.level === 'None' ? <span className="muted">—</span>
  : <Pill tone={risk.level === 'High' ? 'red' : risk.level === 'Medium' ? 'amber' : ''} title={risk.why.map(w => w.reason).join(', ')}>{risk.level} {risk.score}</Pill>;
export const actionText = c => (c.accountAction && c.accountAction !== 'Not marked yet' ? `${c.accountAction}${Number(c.frozenAmount) ? ' ' + inr(c.frozenAmount) : ''}` : '');

export const Stat = ({ value, label, tone = '' }) => <div className={`stat ${tone}`}><b>{value}</b><span>{label}</span></div>;
export const Empty = ({ children }) => <div className="empty">{children}</div>;
export const Stamp = ({ children }) => <span className="stamp">{children}</span>;

export const Field = ({ label, req, wide, children }) => (
  <label className={`f${wide ? ' wide' : ''}`}><span className={req ? 'req' : ''}>{label}</span>{children}</label>
);

/** Loads data from an async function and reloads when deps change. */
export function useLoad(fn, deps = []) {
  const [state, set] = useState({ data: null, error: '', loading: true });
  const load = useCallback(async () => {
    set(s => ({ ...s, loading: true }));
    try { set({ data: await fn(), error: '', loading: false }); }
    catch (e) { set({ data: null, error: e.message, loading: false }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { load(); }, [load]);
  return { ...state, reload: load };
}

const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [msg, setMsg] = useState('');
  const show = useCallback(m => { setMsg(m); clearTimeout(show.t); show.t = setTimeout(() => setMsg(''), 2600); }, []);
  return <ToastCtx.Provider value={show}>{children}<div className={`toast${msg ? ' on' : ''}`} role="status" aria-live="polite">{msg}</div></ToastCtx.Provider>;
}

export const Loading = () => <Empty>Loading…</Empty>;
export const ErrorBox = ({ error }) => <div className="note">{error}</div>;
