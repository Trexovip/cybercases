import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, qs, downloadText, toCSV } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, Empty, inr, fmtD, Stamp, StatusPill, ReleasePill, RiskPill, actionText, STATUSES, LEVELS, useToast } from '../ui.jsx';

const QUICK = [['due', 'Follow-up due'], ['esc', 'Escalate'], ['appr', 'Awaiting approval'], ['nolaw', 'No lawyer'], ['rem', 'Removal pending'], ['docs', 'Documents missing'], ['notrep', 'Not reported to customer'], ['nolien', 'Lien not marked']];

export default function Cases() {
  const { user, can } = useAuth();
  const toast = useToast();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const f = Object.fromEntries(sp.entries());
  const [view, setView] = useState('table');
  const [sel, setSel] = useState(new Set());
  const set = (k, v) => { const n = new URLSearchParams(sp); v ? n.set(k, v) : n.delete(k); if (k !== 'page') n.delete('page'); setSp(n); };
  const params = { ...f, pageSize: view === 'board' ? 200 : 25 };
  const { data, error, loading, reload } = useLoad(() => api.get('/cases' + qs(params)), [sp.toString(), view]);
  const facets = useLoad(() => api.get('/cases/facets'));
  const lawyers = useLoad(() => (user.role === 'lawyer' ? Promise.resolve([]) : api.get('/lawyers')));
  const customers = useLoad(() => (can('customer.view') ? api.get('/customers') : Promise.resolve([])));
  const views = useLoad(() => api.get('/views'));
  const saveView = async () => {
    const name = window.prompt('Name this view, for example: HDFC escalations'); if (!name) return;
    try { await api.post('/views', { name, query: sp.toString() }); toast('View saved'); views.reload(); } catch (e) { toast(e.message); }
  };
  const bulk = can('case.ops');
  const sortBy = k => { const dir = f.sort === k && f.dir !== 'asc' ? 'asc' : 'desc'; const n = new URLSearchParams(sp); n.set('sort', k); n.set('dir', dir); setSp(n); };
  const Th = ({ k, children, n }) => <th className={n ? 'n' : ''}><button className="sortbtn" onClick={() => sortBy(k)}>{children}{f.sort === k ? (f.dir === 'asc' ? ' ▲' : ' ▼') : ''}</button></th>;

  const exportCSV = async () => {
    const all = await api.get('/cases' + qs({ ...f, pageSize: 200, page: 0 }));
    downloadText('cases.csv', toCSV(['Case/ACK', 'Case date', 'Customer', 'Bank', 'Account', 'State', 'City', 'UTR', 'Dispute', 'Debit freeze / lien', 'Held', 'Status', 'Lawyer', 'Spent', 'Docs %', 'Customer code', 'Lien marked', 'Reported to customer', 'Reported on', 'Solved by'],
      all.rows.map(c => [c.caseNo, c.caseDate, c.customerName, c.bankName, c.accountNumber, c.state, c.city, c.utr, c.disputeAmount, c.accountAction, c.frozenAmount, c.status, c.lawyerName, c.spent, c.docPct, c.customerCode, c.lienMarked ? 'Yes' : 'No', c.reportedToCustomer ? 'Yes' : 'No', c.reportedAt || '', c.solvedByParty === 'customer' ? 'Customer' : c.solvedByParty === 'company' ? 'Us' : ''])), 'text/csv');
  };
  const bulkApply = async (kind, value) => {
    if (!value) return toast(kind === 'lawyer' ? 'Choose a lawyer.' : 'Choose a date.');
    let n = 0;
    for (const id of sel) { try { await api.patch(`/cases/${id}`, kind === 'lawyer' ? { lawyerId: value } : { nextFollowUp: value }); n++; } catch { /* skip solved */ } }
    toast(`${n} case${n === 1 ? '' : 's'} updated`); setSel(new Set()); reload();
  };

  const rows = data?.rows || [];
  const pages = data ? Math.ceil(data.total / data.pageSize) : 0;
  return (
    <>
      <div className="bar">
        <input className="grow" type="search" placeholder="Search case no., UTR, customer, officer, station, city" defaultValue={f.q || ''} onKeyDown={e => e.key === 'Enter' && set('q', e.target.value.trim())} aria-label="Search cases" />
        <div className="seg"><button className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}>Table</button><button className={view === 'board' ? 'on' : ''} onClick={() => setView('board')}>Board</button></div>
        <button className="btn ghost" onClick={exportCSV}>Export CSV</button>
        {can('case.ops') && <Link className="btn ghost" to="/import">Import</Link>}
        {can('case.create') ? <Link className="btn" to="/register">Register case</Link> : <Link className="btn" to="/pool">Pick a case</Link>}
      </div>
      <div className="filters">
        <select value={f.status || ''} onChange={e => set('status', e.target.value)} aria-label="Status"><option value="">All statuses</option>{STATUSES.map(s => <option key={s}>{s}</option>)}</select>
        {user.role !== 'lawyer' && <select value={f.lawyer || ''} onChange={e => set('lawyer', e.target.value)} aria-label="Lawyer"><option value="">All lawyers</option><option value="-">No lawyer</option>{(lawyers.data || []).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select>}
        {can('customer.view') && <select value={f.customer || ''} onChange={e => set('customer', e.target.value)} aria-label="Customer"><option value="">All customers</option>{(customers.data || []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
        <select value={f.reported || ''} onChange={e => set('reported', e.target.value)} aria-label="Reported to customer"><option value="">Reported: any</option><option value="yes">Reported to customer</option><option value="no">Not reported yet</option></select>
        <select value={f.solvedBy || ''} onChange={e => set('solvedBy', e.target.value)} aria-label="Solved by"><option value="">Solved by: any</option><option value="company">Solved by us</option><option value="customer">Solved by customer</option></select>
        <select value={f.bank || ''} onChange={e => set('bank', e.target.value)} aria-label="Bank"><option value="">All banks</option>{(facets.data?.banks || []).map(b => <option key={b}>{b}</option>)}</select>
        <select value={f.state || ''} onChange={e => set('state', e.target.value)} aria-label="State"><option value="">All states</option>{(facets.data?.states || []).map(b => <option key={b}>{b}</option>)}</select>
        <select value={f.level || ''} onChange={e => set('level', e.target.value)} aria-label="Level"><option value="">All levels</option>{LEVELS.map(b => <option key={b}>{b}</option>)}</select>
      </div>
      <div className="chips">
        <span className="muted" style={{ fontSize: 13 }}>My views:</span>
        {(views.data || []).map(v => <span key={v.id} className="vchip"><button className={`chip${sp.toString() === v.query ? ' on' : ''}`} onClick={() => setSp(new URLSearchParams(v.query))}>{v.name}</button><button className="vx" aria-label={`Delete view ${v.name}`} onClick={() => window.confirm(`Delete the view “${v.name}”?`) && api.del(`/views/${v.id}`).then(views.reload)}>×</button></span>)}
        {sp.toString() ? <button className="linkbtn" onClick={saveView}>+ Save current filters</button> : <span className="hint" style={{ margin: 0 }}>Set filters, then save them as a view.</span>}
      </div>
      <div className="chips">
        {QUICK.map(([k, l]) => <button key={k} className={`chip${f.quick === k ? ' on' : ''}`} aria-pressed={f.quick === k} onClick={() => set('quick', f.quick === k ? '' : k)}>{l}</button>)}
        {sp.toString() && <button className="linkbtn" onClick={() => setSp(new URLSearchParams())}>Clear all</button>}
      </div>
      {error && <ErrorBox error={error} />}
      {loading && !data ? <Loading /> : !rows.length ? <div className="panel"><Empty>{user.role === 'lawyer' ? 'No cases assigned to you match. Open Available cases to pick one.' : 'No cases match these filters.'}</Empty></div> : view === 'board' ? (
        <div className="board">{STATUSES.map(s => { const cs = rows.filter(c => c.status === s); return (
          <div className="bcol" key={s}><div className="bhead"><b>{s === 'Solved' ? 'Solved, removal pending' : s}</b><span>{cs.length}, {inr(cs.reduce((a, c) => a + c.disputeAmount, 0))}</span></div>
            {cs.map(c => <button key={c.id} className={`bcard${c.escalate ? ' hot' : ''}`} onClick={() => nav(`/cases/${c.id}`)}><Stamp>{c.caseNo}</Stamp><b>{inr(c.disputeAmount)}</b><span>{c.customerName}</span><small>{c.lawyerName || 'No lawyer'}, {c.ageDays} d</small><small>{actionText(c)}</small></button>)}
          </div>); })}</div>
      ) : (
        <>
          {bulk && sel.size > 0 && <div className="banner amber"><b>{sel.size} selected</b>
            <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select id="bl" style={{ width: 'auto' }}><option value="">Assign lawyer…</option>{(lawyers.data || []).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select><button className="btn sm" onClick={() => bulkApply('lawyer', document.getElementById('bl').value)}>Assign</button>
              <input id="bf" type="date" style={{ width: 'auto' }} /><button className="btn sm" onClick={() => bulkApply('fu', document.getElementById('bf').value)}>Set follow-up</button>
              <button className="linkbtn" onClick={() => setSel(new Set())}>Clear</button></span></div>}
          <div className="tablewrap"><table className="tight"><thead><tr>
            {bulk && <th><input type="checkbox" aria-label="Select all" checked={rows.every(c => sel.has(c.id))} onChange={e => setSel(e.target.checked ? new Set(rows.map(c => c.id)) : new Set())} /></th>}
            <Th k="caseNo">Case / ACK</Th><Th k="customerName">Customer and bank</Th><Th k="disputeAmount" n>Dispute</Th><th>Lien marked</th><th>Reported</th><Th k="status">Status</Th><Th k="age" n>Age</Th><Th k="lawyer">Lawyer</Th><th className="n">Docs</th><th>Priority</th>
          </tr></thead><tbody>
            {rows.map(c => <tr key={c.id} className="click" onClick={e => { if (e.target.type !== 'checkbox') nav(`/cases/${c.id}`); }}>
              {bulk && <td><input type="checkbox" aria-label={`Select ${c.caseNo}`} checked={sel.has(c.id)} onChange={e => { const n = new Set(sel); e.target.checked ? n.add(c.id) : n.delete(c.id); setSel(n); }} /></td>}
              <td style={{ whiteSpace: 'nowrap' }}><Stamp>{c.caseNo}</Stamp><div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{fmtD(c.caseDate)}</div></td><td style={{ minWidth: 160 }}>{c.customerName}<div className="muted" style={{ fontSize: 12.5 }}>{c.bankName}</div></td><td className="n">{inr(c.disputeAmount)}</td>
              <td>{c.lienMarked ? <>{c.accountAction === 'Debit freeze' ? 'Freeze' : 'Lien'}<div className="muted" style={{ fontSize: 12.5 }}>{inr(c.frozenAmount)}</div></> : <span className="muted">No</span>} <ReleasePill c={c} /></td>
              <td>{c.reportedToCustomer ? <span className="pill green">Yes</span> : <span className="pill amber">No</span>}</td>
              <td><StatusPill s={c.status} />{c.escalate && <> <span className="pill red">Escalate</span></>}{c.pendingApproval && <> <span className="pill amber">Approval</span></>}{c.incidentId && <> <span className="tag">Linked</span></>}{c.solvedByParty === 'customer' && <> <span className="tag">By customer</span></>}</td>
              <td className="n">{c.ageDays} d</td><td style={{ minWidth: 110 }}>{(c.lawyerName || '').replace(/^Adv\.\s*/, '')}</td><td className={`n ${c.docPct === 100 ? 'green' : ''}`}>{c.docPct}%</td><td><RiskPill risk={c.risk} /></td>
            </tr>)}
          </tbody></table></div>
          <div className="pager"><span className="muted">{data.total} cases, {inr(data.disputed)} disputed{pages > 1 ? `. Page ${data.page + 1} of ${pages}` : ''}</span>
            {pages > 1 && <span><button className="btn ghost sm" disabled={data.page === 0} onClick={() => set('page', data.page - 1)}>Previous</button> <button className="btn ghost sm" disabled={data.page >= pages - 1} onClick={() => set('page', data.page + 1)}>Next</button></span>}</div>
        </>
      )}
    </>
  );
}
