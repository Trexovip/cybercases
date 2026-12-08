import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadText } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, Empty, Stat, inr, fmtD, today, Stamp, StatusPill, ReleasePill, Field, useToast, escHtml, ago } from '../ui.jsx';

export const CUSTOMER_TYPES = ['End user', 'Reseller', 'API user', 'Other'];
const blank = { name: '', code: '', type: 'End user', contactPerson: '', phone: '', email: '', city: '', notes: '', active: true, notifyEmail: true, notifyWhatsapp: false, whatsapp: '' };
export const ALERT_LABEL = { reported: 'New case reported', lien: 'Lien marked', reply: 'Reply from your team', solved: 'Case solved', released: 'Hold removed', promise: 'Payment due', test: 'Test alert' };

function CustomerForm({ initial, onSaved, onCancel }) {
  const toast = useToast();
  const [v, setV] = useState({ ...blank, ...initial });
  const [err, setErr] = useState('');
  const on = (k, x) => setV(s => ({ ...s, [k]: x }));
  const save = async e => {
    e.preventDefault(); setErr('');
    try {
      const body = Object.fromEntries(Object.keys(blank).map(k => [k, v[k] ?? blank[k]]));
      const r = initial?.id ? await api.put(`/customers/${initial.id}`, body) : await api.post('/customers', body);
      toast(initial?.id ? 'Customer saved' : 'Customer added'); onSaved(initial?.id || r.id);
    } catch (x) { setErr(x.message); }
  };
  return (
    <form className="panel" onSubmit={save}>
      <h2>{initial?.id ? 'Edit customer' : 'Add customer'}</h2>
      <p className="hint">Cases are linked to a customer through the customer’s bank account. After adding a customer, the admin adds their bank accounts.</p>
      <div className="grid">
        <Field label="Customer name" req><input value={v.name} onChange={e => on('name', e.target.value)} required /></Field>
        <Field label="Customer code"><input value={v.code} onChange={e => on('code', e.target.value)} placeholder="For example: TRX-1042" /></Field>
        <Field label="Type"><select value={v.type} onChange={e => on('type', e.target.value)}>{CUSTOMER_TYPES.map(t => <option key={t}>{t}</option>)}</select></Field>
        <Field label="Contact person"><input value={v.contactPerson} onChange={e => on('contactPerson', e.target.value)} /></Field>
        <Field label="Phone"><input type="tel" value={v.phone} onChange={e => on('phone', e.target.value)} /></Field>
        <Field label="Email"><input type="email" value={v.email} onChange={e => on('email', e.target.value)} /></Field>
        <Field label="City"><input value={v.city} onChange={e => on('city', e.target.value)} /></Field>
        <Field label="Status"><select value={v.active ? 'yes' : 'no'} onChange={e => on('active', e.target.value === 'yes')}><option value="yes">Active</option><option value="no">Inactive</option></select></Field>
        <Field label="Email alerts"><select value={v.notifyEmail ? 'yes' : 'no'} onChange={e => on('notifyEmail', e.target.value === 'yes')}><option value="yes">On: to the email above and portal logins</option><option value="no">Off</option></select></Field>
        <Field label="WhatsApp alerts"><select value={v.notifyWhatsapp ? 'yes' : 'no'} onChange={e => on('notifyWhatsapp', e.target.value === 'yes')}><option value="no">Off</option><option value="yes">On</option></select></Field>
        {v.notifyWhatsapp && <Field label="WhatsApp number"><input type="tel" value={v.whatsapp} onChange={e => on('whatsapp', e.target.value)} placeholder={v.phone || '+91 98200 12345'} /></Field>}
        <Field label="Notes" wide><textarea value={v.notes} onChange={e => on('notes', e.target.value)} style={{ minHeight: 60 }} /></Field>
      </div>
      <div className="err" role="alert">{err}</div>
      <div className="actions"><button className="btn">{initial?.id ? 'Save changes' : 'Add customer'}</button><button type="button" className="btn ghost" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

export default function Customers() {
  const { can } = useAuth(); const nav = useNavigate();
  const { data, error, loading, reload } = useLoad(() => api.get('/customers'));
  const [q, setQ] = useState(''); const [type, setType] = useState(''); const [adding, setAdding] = useState(false);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const ql = q.trim().toLowerCase();
  const rows = data.filter(c => (!type || c.type === type) && (!ql || [c.name, c.code, c.contactPerson, c.city].some(x => String(x || '').toLowerCase().includes(ql))));
  return (
    <>
      {adding && <CustomerForm onSaved={id => nav(`/customers/${id}`)} onCancel={() => setAdding(false)} />}
      <div className="bar">
        <input className="grow" type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, code, contact or city" aria-label="Search customers" />
        <select value={type} onChange={e => setType(e.target.value)} style={{ width: 'auto' }} aria-label="Type"><option value="">All types</option>{CUSTOMER_TYPES.map(t => <option key={t}>{t}</option>)}</select>
        <Link className="btn ghost" to="/customer-report">Customer report</Link>
        {can('customer.manage') && !adding && <button className="btn" onClick={() => setAdding(true)}>Add customer</button>}
      </div>
      {!rows.length ? <div className="panel"><Empty>{data.length ? 'No customers match.' : 'No customers yet. Add the first one.'}</Empty></div> : (
        <div className="tablewrap"><table><thead><tr><th>Customer</th><th>Type</th><th>Contact</th><th className="n">Banks</th><th className="n">Cases</th><th className="n">Open</th><th className="n">Disputed</th><th className="n">Paid</th><th className="n">Recovered</th><th className="n">To recover</th><th className="n">Not reported</th><th /></tr></thead><tbody>
          {rows.map(c => <tr key={c.id} className="click" onClick={() => nav(`/customers/${c.id}`)}>
            <td style={{ minWidth: 160 }}><b>{c.name}</b>{c.code && <div className="muted" style={{ fontSize: 13 }}>{c.code}</div>}</td><td style={{ whiteSpace: 'nowrap' }}>{c.type}</td>
            <td style={{ minWidth: 150 }}>{c.contactPerson}{c.phone && <div className="muted" style={{ fontSize: 13, whiteSpace: 'nowrap' }}>{c.phone}</div>}</td>
            <td className="n">{c.accounts}</td><td className="n">{c.cases}</td><td className="n">{c.open}</td><td className="n">{inr(c.disputed)}</td>
            <td className="n red">{inr(c.paid)}</td><td className="n green">{inr(c.recovered)}</td><td className={`n ${c.balance > 0 ? 'amber' : ''}`}>{inr(c.balance)}</td>
            <td className={`n ${c.notReported ? 'amber' : ''}`}>{c.notReported}</td>
            <td>{!c.active && <span className="pill">Inactive</span>} {c.repeatFlag && <span className="pill red">Repeat complaints</span>}</td></tr>)}
        </tbody></table></div>)}
    </>
  );
}

export function CustomerDetail() {
  const { id } = useParams(); const { can, settings, user } = useAuth(); const toast = useToast(); const nav = useNavigate();
  const d = useLoad(() => api.get(`/customers/${id}`), [id]);
  const rec = useLoad(() => api.get(`/recoveries?customerId=${id}`), [id]);
  const pr = useLoad(() => api.get(`/recoveries/promises/list?customerId=${id}`), [id]);
  const [edit, setEdit] = useState(false);
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <><Link to="/customers">Back to customers</Link><ErrorBox error={d.error} /></>;
  const x = d.data;
  const statement = () => downloadText(`statement-${x.name.replace(/\W+/g, '-')}.doc`, `<html><body style="font-family:Calibri,Arial"><h2>Statement of account: ${escHtml(x.name)}${x.code ? ' (' + escHtml(x.code) + ')' : ''}</h2><p>${escHtml(settings.companyName)}. Date: ${fmtD(today())}</p>
    <table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>Case</th><th>Date</th><th>Solved by</th><th>Dispute paid</th><th>Lawyer fees</th><th>Other</th><th>Total</th></tr>
    ${x.caseList.filter(c => c.spent).map(c => `<tr><td>${escHtml(c.caseNo)}</td><td>${fmtD(c.caseDate)}</td><td>${c.solvedByParty === 'customer' ? 'Customer' : 'Us'}</td><td>${inr(c.disputePaid)}</td><td>${inr(c.lawyerFees)}</td><td>${inr(c.otherExp)}</td><td>${inr(c.spent)}</td></tr>`).join('')}</table>
    <p>Total paid: ${inr(x.paid)}. Received from you: ${inr(x.recovered)}.</p><h3>Balance payable: ${inr(Math.max(0, x.balance))}</h3></body></html>`, 'application/msword');
  const addPromise = async e => { e.preventDefault(); const f = e.target; try { await api.post('/recoveries/promises', { customerId: x.id, date: f.date.value, amount: f.amount.value, note: f.note.value }); f.reset(); pr.reload(); d.reload(); toast('Promise added'); } catch (er) { toast(er.message); } };
  if (edit) return <CustomerForm initial={x} onSaved={() => { setEdit(false); d.reload(); }} onCancel={() => setEdit(false)} />;
  return (
    <>
      <Link to="/customers">Back to customers</Link>
      <section className="panel" style={{ marginTop: 12 }}>
        <div className="casehead">
          <div><h2>{x.name} {x.code && <Stamp>{x.code}</Stamp>} <span className="pill brand">{x.type}</span> {!x.active && <span className="pill">Inactive</span>}</h2>
            <p className="hint" style={{ margin: '6px 0 0' }}>{[x.contactPerson, x.phone, x.email, x.city].filter(Boolean).join(', ') || 'No contact details yet.'}</p>
            {x.notes && <p className="hint" style={{ margin: '4px 0 0' }}>{x.notes}</p>}</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {can('case.create') && <Link className="btn sm" to={`/register?customer=${x.id}`}>Register a case</Link>}
            <button className="btn ghost sm" onClick={statement}>Download statement</button>
            {can('customer.manage') && <button className="btn ghost sm" onClick={() => setEdit(true)}>Edit</button>}
          </div>
        </div>
      </section>
      <div className="kpis">
        <Stat value={x.cases} label={`Cases (${x.open} open)`} />
        <Stat value={inr(x.disputed)} label="Total disputed" />
        <Stat tone="spent" value={inr(x.paid)} label="We paid" />
        <Stat tone="rec" value={inr(x.recovered)} label="Recovered from customer" />
        <Stat tone="due" value={inr(x.balance)} label="Still to recover" />
        <Stat value={x.solvedByCustomer} label="Solved by the customer" />
      </div>
      <div className="cols">
        <div className="panel"><h2>Where the money went</h2>
          <table className="tight"><tbody>
            <tr><td>Dispute amounts paid</td><td className="n">{inr(x.disputePaid)}</td></tr><tr><td>Lawyer fees</td><td className="n">{inr(x.fees)}</td></tr>
            <tr><td>Court and other expenses</td><td className="n">{inr(x.other)}</td></tr><tr><td><b>Total paid</b></td><td className="n red"><b>{inr(x.paid)}</b></td></tr>
            <tr><td>Recovered from the customer</td><td className="n green">{inr(x.recovered)}</td></tr><tr><td><b>Balance</b></td><td className="n amber"><b>{inr(x.balance)}</b></td></tr>
          </tbody></table></div>
        <div className="panel" style={x.repeatFlag ? { borderColor: 'var(--red)' } : {}}><h2>Risk signals</h2>
          <div className="figs"><div><span>Complaints, 180 days</span><b className={x.recentComplaints >= 3 ? 'red' : ''}>{x.recentComplaints}</b></div><div><span>States</span><b>{x.states}</b></div><div><span>Lien marked</span><b>{x.lienMarked}</b></div><div><span>Not reported yet</span><b className={x.notReported ? 'amber' : ''}>{x.notReported}</b></div></div>
          <p className="hint" style={{ marginTop: 10 }}>{x.repeatFlag ? `Repeated complaints${x.stateList.length >= 3 ? ` from ${x.stateList.join(', ')}` : ''}. Consider reviewing this customer in your FRM.` : 'No unusual pattern.'}</p></div>
      </div>
      <div className="panel"><div className="rhead"><h2>Cases</h2><Link to={`/cases?customer=${x.id}`}>Open in case list</Link></div>
        {x.caseList.length ? <div className="tablewrap" style={{ boxShadow: 'none' }}><table className="tight"><thead><tr><th>Case / ACK</th><th>Case date</th><th>Bank</th><th className="n">Disputed</th><th>Lien marked</th><th>Reported</th><th>Status</th><th>Solved by</th><th className="n">Paid</th></tr></thead><tbody>
          {x.caseList.map(c => <tr key={c.id} className="click" onClick={() => nav(`/cases/${c.id}`)}><td><Stamp>{c.caseNo}</Stamp></td><td>{fmtD(c.caseDate)}</td><td>{c.bankName}</td><td className="n">{inr(c.disputeAmount)}</td>
            <td>{c.lienMarked ? <span className="pill red">Yes</span> : <span className="pill">No</span>}</td><td>{c.reportedToCustomer ? <span className="pill green">Yes</span> : <span className="pill amber">No</span>}</td>
            <td><StatusPill s={c.status} /> <ReleasePill c={c} /></td><td>{c.solvedByParty === 'customer' ? 'Customer' : c.solvedByParty === 'company' ? 'Us' : ''}</td><td className="n red">{inr(c.spent)}</td></tr>)}
        </tbody></table></div> : <p className="hint">No cases for this customer yet.</p>}</div>
      <div className="cols">
        <div className="panel"><h2>Bank accounts</h2>{x.bankAccounts.length ? <table className="tight"><tbody>{x.bankAccounts.map(b => <tr key={b.id}><td>{b.bankName}</td><td>{b.accountNumber}</td><td>{b.ifsc}</td><td className="n">{b.cases} cases</td></tr>)}</tbody></table> : <p className="hint">No bank accounts yet.{user.role === 'admin' ? '' : ' The admin adds them under Bank accounts.'}</p>}
          {x.bankAccounts.length === 0 && user.role === 'admin' && <Link to="/banks">Add a bank account</Link>}</div>
        <div className="panel"><div className="rhead"><h2>Recoveries</h2>{can('recovery.add') && <Link to={`/recoveries?customer=${x.id}`}>Record a recovery</Link>}</div>
          {(rec.data || []).length ? <table className="tight"><tbody>{rec.data.map(r => <tr key={r.id}><td>{fmtD(r.date)}</td><td>{r.caseNo || 'General'}</td><td>{r.mode}</td><td className="n">{Number(r.amount).toLocaleString('en-IN')} {r.currency}</td><td className="n green">{inr(r.inrValue)}</td></tr>)}</tbody></table> : <p className="hint">Nothing recovered yet.</p>}</div>
      </div>
      {(x.paymentReports.length > 0 || user.role === 'admin') && <div className="cols">
        <div className="panel"><h2>Payments the customer reported</h2>
          <p className="hint">Sent from the customer’s portal. Check you received it, then record it as a recovery.</p>
          {x.paymentReports.length ? <table className="tight"><tbody>{x.paymentReports.map(p => <tr key={p.id}><td>{fmtD(p.paidOn)}</td><td>{p.mode}</td><td className="n">{Number(p.amount).toLocaleString('en-IN')}</td><td style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{p.reference}{p.text ? <span className="muted"> {p.text}</span> : ''}</td>
            <td>{p.handled ? <span className="pill green">Checked</span> : can('recovery.add') ? <span style={{ display: 'flex', gap: 8 }}>
              <Link className="btn sm" to={`/recoveries?${new URLSearchParams({ customer: x.id, report: p.id, amount: p.amount, mode: p.mode, ref: p.reference, date: p.paidOn?.slice(0, 10) || '' })}`}>Record</Link>
              <button className="btn ghost sm" onClick={() => window.confirm('Mark as checked without recording a recovery? For example if the payment never arrived.') && api.post(`/customers/${x.id}/payment-reports/${p.id}/done`).then(d.reload, e => toast(e.message))}>Dismiss</button></span> : <span className="pill amber">To check</span>}</td></tr>)}</tbody></table>
            : <p className="hint">None yet.</p>}</div>
        <div className="panel"><h2>Portal logins</h2>
          <p className="hint">People at this customer who can sign in to see their cases, balance and messages.</p>
          {x.portalLogins.length ? <table className="tight"><tbody>{x.portalLogins.map(u => <tr key={u.id}><td><b>{u.name}</b></td><td>{u.username}</td><td>{u.email}</td><td>{u.active ? <span className="pill green">Active</span> : <span className="pill">Disabled</span>}</td></tr>)}</tbody></table> : <p className="hint">No logins yet.</p>}
          {user.role === 'admin' && <Link to={`/staff?customer=${x.id}`}>Create a portal login</Link>}</div>
      </div>}
      <div className="panel"><h2>Payment promises</h2>
        {can('recovery.add') && <form className="bar" onSubmit={addPromise}><Field label="Promised date"><input name="date" type="date" required /></Field><Field label="Amount (₹)"><input name="amount" type="number" min="1" required /></Field><Field label="Note"><input name="note" /></Field><button className="btn" style={{ alignSelf: 'flex-end' }}>Add promise</button></form>}
        {(pr.data || []).length ? <table className="tight"><tbody>{pr.data.map(p => <tr key={p.id}><td>{fmtD(p.date)}</td><td className="n">{inr(p.amount)}</td><td>{p.status === 'Kept' ? <span className="pill green">Kept</span> : p.date < today() ? <span className="pill red">Missed</span> : <span className="pill amber">Due</span>}</td><td>{p.note}</td>
          <td>{can('recovery.add') && p.status !== 'Kept' && <button className="linkbtn" onClick={() => api.patch(`/recoveries/promises/${p.id}`, {}).then(pr.reload)}>Mark kept</button>}</td></tr>)}</tbody></table> : <p className="hint">No promises recorded.</p>}</div>
      <div className="panel"><div className="rhead"><h2 style={{ margin: 0 }}>Alerts to the customer</h2>
        {can('customer.manage') && <button className="btn ghost sm" onClick={() => api.post(`/customers/${x.id}/test-alert`).then(r => { toast(`Test sent${r.email ? ' by email' : ''}${r.whatsapp ? (r.email ? ' and' : '') + ' on WhatsApp' : ''}`); d.reload(); }, e => toast(e.message))}>Send a test alert</button>}</div>
        <p className="hint">Email {x.notifyEmail ? <b>on</b> : 'off'}{x.notifyEmail && x.email ? ` (${x.email}${x.portalLogins.length ? ' and portal logins' : ''})` : ''}. WhatsApp {x.notifyWhatsapp ? <b>on</b> : 'off'}{x.notifyWhatsapp ? ` (${x.whatsapp || x.phone || 'no number'})` : ''}. Sent when a case is reported to them, a lien is marked, your team replies, a case is solved, the bank removes a hold, and when a payment promise is due. The customer can change this in their portal.</p>
        {x.alertLog.length ? <table className="tight"><tbody>{x.alertLog.map(n => <tr key={n.id}><td>{fmtD(n.at)}<br /><span className="muted">{ago(n.at)}</span></td><td>{ALERT_LABEL[n.event] || n.event}{n.caseNo && <><br /><Link to={`/cases/${n.caseId}`}>{n.caseNo}</Link></>}</td><td>{n.channel === 'whatsapp' ? 'WhatsApp' : 'Email'}<br /><span className="muted" style={{ overflowWrap: 'anywhere' }}>{n.to}</span></td>
          <td>{n.status === 'sent' ? <span className="pill green">Sent</span> : n.status === 'failed' ? <span className="pill red" title={n.error}>Failed</span> : <span className="pill amber">Sending</span>}{n.status === 'failed' && n.error && <><br /><span className="muted">{n.error}</span></>}</td></tr>)}</tbody></table> : <p className="hint">No alerts sent yet.</p>}
      </div>
    </>
  );
}
