import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from './api.js';
import { inr } from './ui.jsx';

/** Ctrl/⌘ + K: jump to a case (by number, UTR, customer or city) or to any page. */
export default function CommandPalette({ pages, onClose, onAsk }) {
  const nav = useNavigate();
  const [q, setQ] = useState(''); const [cases, setCases] = useState([]); const [i, setI] = useState(0);
  const input = useRef(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (q.trim().length < 2) { setCases([]); return; }
    const t = setTimeout(() => api.get(`/cases?pageSize=8&q=${encodeURIComponent(q.trim())}`).then(r => setCases(r.rows)).catch(() => {}), 200);
    return () => clearTimeout(t);
  }, [q]);
  const ql = q.trim().toLowerCase();
  const items = [
    ...cases.map(c => ({ kind: 'Case', label: `${c.caseNo}  ${c.customerName}  ${inr(c.disputeAmount)}`, go: () => nav(`/cases/${c.id}`) })),
    ...pages.filter(([, l]) => !ql || l.toLowerCase().includes(ql)).map(([to, l]) => ({ kind: 'Go to', label: l, go: () => nav(to) })),
    ...(!ql || 'ask claude'.includes(ql) ? [{ kind: 'Action', label: 'Ask Claude about your cases', go: onAsk }] : [])
  ].slice(0, 12);
  const run = k => { const it = items[k]; onClose(); it?.go(); };
  const key = e => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') { e.preventDefault(); setI(x => Math.min(items.length - 1, x + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setI(x => Math.max(0, x - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); run(i); }
  };
  return (
    <div className="cmdk" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="cbox" role="dialog" aria-label="Quick search">
        <input ref={input} value={q} onChange={e => { setQ(e.target.value); setI(0); }} onKeyDown={key} placeholder="Type a case number, UTR, customer, or page" aria-label="Quick search" autoComplete="off" />
        <div role="listbox">{items.length ? items.map((it, k) => <button key={k} role="option" aria-selected={k === i} className={`citem${k === i ? ' on' : ''}`} onMouseEnter={() => setI(k)} onClick={() => run(k)}><span className="muted">{it.kind}</span> {it.label}</button>) : <p className="hint" style={{ padding: '10px 16px', margin: 0 }}>No matches.</p>}</div>
        <p className="hint" style={{ margin: '8px 16px 12px' }}>↑ ↓ to move, Enter to open, Esc to close</p>
      </div>
    </div>
  );
}
