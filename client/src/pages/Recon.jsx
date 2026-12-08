/* Bank hold check: compare a bank's list of liens / debit freezes with our cases. */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, Empty, Field, Stamp, Pill, useToast, inr, fmtD, ago, today } from '../ui.jsx';

const ORDER = ['not_marked', 'still_held', 'no_case', 'missing', 'amount', 'unknown_account', 'awaiting', 'ok'];

export default function Recon() {
  const { can } = useAuth(); const toast = useToast(); const nav = useNavigate();
  const runs = useLoad(() => api.get('/recon/runs'));
  const banks = useLoad(() => api.get('/recon/banks'));
  const [busy, setBusy] = useState(false);
  if (runs.loading && !runs.data) return <Loading />;
  if (runs.error) return <ErrorBox error={runs.error} />;
  const cats = runs.data.categories;
  const submit = async e => {
    e.preventDefault(); setBusy(true);
    try { const r = await api.upload('/recon/runs', new FormData(e.target)); toast('Checked'); nav(`/recon/${r.id}`); } catch (x) { toast(x.message); }
    setBusy(false);
  };
  return (
    <>
      {can('case.legal') && <form className="panel" onSubmit={submit}>
        <h2>Check a bank’s hold list</h2>
        <p className="hint">Upload the list of liens and debit freezes the bank sends you (CSV or Excel). Every row is matched to our accounts and cases, and every case where we expect a hold is checked against the list. You’ll see holds we have no case for, cases we closed that the bank still holds, liens our cases don’t show, and holds the bank no longer lists.</p>
        <div className="grid">
          <Field label="Bank" req><select name="bankName" required defaultValue=""><option value="" disabled>Select</option>{(banks.data || []).map(b => <option key={b.name} value={b.name}>{b.name} ({b.accounts} account{b.accounts > 1 ? 's' : ''})</option>)}</select></Field>
          <Field label="List dated"><input name="asOf" type="date" defaultValue={today()} max={today()} /></Field>
          <Field label="File" req wide><input name="file" type="file" required accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" /></Field>
        </div>
        <p className="hint">Needs an account number column. Lien amount, date, type, complaint or ACK number and UTR are used when present; headings are recognised in most bank formats. <a href="/api/recon/template.csv">Download a template</a>.</p>
        <div className="actions"><button className="btn" disabled={busy}>{busy ? 'Checking…' : 'Check the list'}</button></div>
      </form>}
      <div className="panel"><h2>Past checks</h2>
        {runs.data.runs.length ? <div className="tablewrap" style={{ boxShadow: 'none' }}><table className="tight"><thead><tr><th>Bank</th><th>List dated</th><th>Rows</th><th>Still to sort out</th><th>Found</th><th>By</th></tr></thead><tbody>
          {runs.data.runs.map(r => { const total = Object.values(r.counts).reduce((a, b) => a + b, 0); return <tr key={r.id} className="click" onClick={() => nav(`/recon/${r.id}`)}>
            <td><Link to={`/recon/${r.id}`} onClick={e => e.stopPropagation()}><b>{r.bankName}</b></Link><br /><span className="muted">{r.fileName}</span></td><td>{fmtD(r.asOf)}</td><td className="n">{total}</td>
            <td>{r.openProblems ? <Pill tone="red">{r.openProblems} to sort out</Pill> : <Pill tone="green">All sorted</Pill>}</td>
            <td style={{ whiteSpace: 'normal' }}>{ORDER.filter(k => r.counts[k]).map(k => <span key={k} className={`pill ${cats[k].tone}`} style={{ margin: '0 4px 4px 0' }}>{r.counts[k]} {cats[k].label.toLowerCase()}</span>)}</td>
            <td>{r.by}<br /><span className="muted">{ago(r.at)}</span></td></tr>; })}
        </tbody></table></div> : <Empty>No checks yet.</Empty>}
      </div>
    </>
  );
}

export function ReconRun() {
  const { id } = useParams(); const { can, user } = useAuth(); const toast = useToast(); const nav = useNavigate();
  const { data: d, error, loading, reload } = useLoad(() => api.get(`/recon/runs/${id}`), [id]);
  const [cat, setCat] = useState('problems');
  const [showDone, setShowDone] = useState(false);
  if (loading && !d) return <Loading />;
  if (error) return <><Link to="/recon">Back to bank hold checks</Link><ErrorBox error={error} /></>;
  const cats = d.categories; const edit = can('case.legal');
  const act = async (fn, msg) => { try { await fn(); toast(msg); reload(); } catch (x) { toast(x.message); } };
  const resolve = row => { const note = window.prompt('What did you do? This is saved with the row.', { still_held: 'Escalated to the bank', missing: 'Asked the bank for the removal letter', unknown_account: 'Not our account' }[row.category] || ''); if (note) act(() => api.post(`/recon/rows/${row.id}/resolve`, { note }), 'Marked as done'); };
  const rows = d.rows.filter(r => (showDone || !r.resolved || ['ok', 'awaiting'].includes(r.category)) && (cat === 'all' || (cat === 'problems' ? cats[r.category].problem : r.category === cat)));
  const open = k => d.rows.filter(r => r.category === k && !r.resolved).length;
  const problems = d.rows.filter(r => cats[r.category].problem && !r.resolved).length;
  return (
    <>
      <Link to="/recon">Back to bank hold checks</Link>
      <section className="panel" style={{ marginTop: 12 }}>
        <div className="rhead"><h2 style={{ margin: 0 }}>{d.bankName} hold list of {fmtD(d.asOf)}</h2>{user.role === 'admin' && <button className="btn ghost sm" onClick={() => window.confirm('Delete this check? Changes already made to cases stay.') && api.del(`/recon/runs/${d.id}`).then(() => nav('/recon'), x => toast(x.message))}>Delete check</button>}</div>
        <p className="muted" style={{ margin: '6px 0 12px' }}>{d.fileName}, checked by {d.by} {ago(d.at)}. Columns read: {Object.entries(d.columns).map(([k, v]) => `${v} (${{ account: 'account', amount: 'amount', date: 'date', ref: 'complaint no.', utr: 'UTR', type: 'type' }[k]})`).join(', ')}.</p>
        <div className="kpis">
          <button className={`stat red${cat === 'problems' ? ' on' : ''}`} onClick={() => setCat('problems')}><b>{problems}</b><span>To sort out</span></button>
          {ORDER.map(k => (d.counts[k] || 0) > 0 && <button key={k} className={`stat ${cats[k].tone === 'red' ? 'spent' : cats[k].tone === 'green' ? 'rec' : cats[k].tone === 'amber' ? 'due' : ''}${cat === k ? ' on' : ''}`} onClick={() => setCat(k)}><b>{cats[k].problem ? open(k) : d.counts[k]}{cats[k].problem && open(k) !== d.counts[k] ? <small> of {d.counts[k]}</small> : null}</b><span>{cats[k].label}</span></button>)}
        </div>
      </section>
      <div className="panel">
        <div className="rhead"><h2 style={{ margin: 0 }}>{cat === 'problems' ? 'To sort out' : cat === 'all' ? 'All rows' : cats[cat].label}</h2>
          <div className="bar" style={{ margin: 0 }}><label className="toggle" style={{ margin: 0 }}><input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} /> Show done</label><button className="btn ghost sm" onClick={() => setCat('all')}>Show all rows</button></div></div>
        {rows.length ? <div className="tablewrap" style={{ boxShadow: 'none' }}><table className="tight recon"><thead><tr><th>Bank’s list</th><th>Our case</th><th>What we found</th><th></th></tr></thead><tbody>
          {rows.map(r => <tr key={r.id} className={r.resolved ? 'done' : ''}>
            <td>{r.rowNo ? <span className="muted">Row {r.rowNo}. </span> : <span className="muted">Not on the list. </span>}<b>{r.accountNumber}</b>{r.customerName && <><br />{r.customerName}</>}
              {r.rowNo && <><br />{r.holdType || 'Hold'}{r.amount ? ` ${inr(r.amount)}` : ''}{r.markedOn ? `, ${fmtD(r.markedOn)}` : ''}</>}
              {(r.ref || r.utr) && r.rowNo && <><br /><span className="muted">{[r.ref && `Ref ${r.ref}`, r.utr && `UTR ${r.utr}`].filter(Boolean).join(', ')}</span></>}</td>
            <td>{r.caseId ? <><Link to={`/cases/${r.caseId}`}><Stamp>{r.caseNo}</Stamp></Link><br /><span className="muted">{r.caseStatus}{r.caseAction && r.caseAction !== 'Not marked yet' ? `, ${r.caseAction} ${inr(r.caseAmount)}` : ', no lien marked'}</span></> : <span className="muted">None</span>}</td>
            <td style={{ whiteSpace: 'normal', minWidth: 220 }}><Pill tone={cats[r.category].tone}>{cats[r.category].label}</Pill>{r.note && <div className="muted" style={{ marginTop: 4 }}>{r.note}</div>}
              {r.resolved && <div style={{ marginTop: 4 }}><b>Done:</b> {r.resolvedNote}{r.resolvedBy ? `, ${r.resolvedBy}` : ''} {ago(r.resolvedAt)}</div>}</td>
            <td>{edit && !r.resolved && <div className="rowacts">
              {r.category === 'not_marked' && <button className="btn sm" onClick={() => act(() => api.post(`/recon/rows/${r.id}/apply`), 'Lien marked on the case')}>Mark lien on case</button>}
              {r.category === 'amount' && <button className="btn sm" onClick={() => act(() => api.post(`/recon/rows/${r.id}/apply`), 'Held amount updated')}>Use bank’s amount</button>}
              {r.category === 'no_case' && <Link className="btn sm" to={`/register?recon=${r.id}`}>Create case</Link>}
              {r.category === 'still_held' && <Link className="btn sm" to={`/cases/${r.caseId}`}>Escalate from case</Link>}
              {r.category === 'unknown_account' && user.role === 'admin' && <Link className="btn ghost sm" to="/banks">Add account</Link>}
              {cats[r.category].problem && <button className="btn ghost sm" onClick={() => resolve(r)}>Mark done</button>}
            </div>}
              {edit && r.resolved && cats[r.category].problem && <button className="btn ghost sm" onClick={() => act(() => api.post(`/recon/rows/${r.id}/reopen`), 'Reopened')}>Undo</button>}</td>
          </tr>)}
        </tbody></table></div> : <Empty>{cat === 'problems' ? 'Nothing left to sort out. Everything on this list matches our cases.' : 'Nothing here.'}</Empty>}
      </div>
    </>
  );
}
