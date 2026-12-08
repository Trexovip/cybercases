import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth, ROLE_LABEL } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, Field, useToast, ago } from '../ui.jsx';

const EVENT_LABEL = { 'case.created': 'Case registered', 'case.picked': 'Lawyer picked a case', 'case.solved': 'Case solved', 'case.closed': 'Case closed', 'approval.requested': 'Approval requested', 'approval.decided': 'Approval decided', 'escalation.due': 'Lien removal overdue (daily)', 'customer.repeat_complaints': 'Customer with repeat complaints' };

export default function Staff() {
  const { user, settings, setSettings } = useAuth(); const toast = useToast();
  const users = useLoad(() => api.get('/users'));
  const lawyers = useLoad(() => api.get('/lawyers'));
  const [sp] = useSearchParams();
  const customers = useLoad(() => api.get('/customers'));
  const [role, setRole] = useState(sp.get('customer') ? 'customer' : 'ops');
  const [s, setS] = useState(settings);
  const add = async e => {
    e.preventDefault(); const f = e.target;
    try { await api.post('/users', { name: f.name.value, username: f.username.value, email: f.email.value, password: f.password.value, role, lawyerId: role === 'lawyer' ? f.lawyerId.value : undefined, customerId: role === 'customer' ? f.customerId.value : undefined }); f.reset(); toast('Login created'); users.reload(); lawyers.reload(); } catch (x) { toast(x.message); }
  };
  const patch = (id, body, msg) => api.patch(`/users/${id}`, body).then(() => { toast(msg); users.reload(); }, e => toast(e.message));
  const saveSettings = async e => {
    e.preventDefault();
    try { const next = await api.put('/settings', { ...s, approvalLimit: Number(s.approvalLimit), escalationDays: Number(s.escalationDays), stateMap: (s.stateMap || []).filter(x => x.state && x.lawyerId) }); setSettings(next); setS(next); toast('Settings saved'); } catch (x) { toast(x.message); }
  };
  const map = s.stateMap || [];
  return (
    <>
      <Integrations s={s} setS={setS} saveSettings={saveSettings} toast={toast} />
      <form className="panel" onSubmit={add}><h2>Create a login</h2><p className="hint">Set a temporary password and give it to the person. They can change it after signing in. Lawyer logins see only their own cases and the unassigned ones they can pick. Customer logins open the customer portal: only that customer’s cases, balance, shared documents and messages.</p>
        <div className="grid">
          <Field label="Full name" req><input name="name" required /></Field>
          <Field label="Username" req><input name="username" required autoCapitalize="none" spellCheck="false" pattern="[A-Za-z0-9._\-]{3,30}" /></Field>
          <Field label="Email (for reminders)"><input name="email" type="email" /></Field>
          <Field label="Temporary password" req><input name="password" required minLength={8} /></Field>
          <Field label="Role"><select value={role} onChange={e => setRole(e.target.value)}>{Object.entries(ROLE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          {role === 'lawyer' && <Field label="Lawyer profile" req><select name="lawyerId" required><option value="">Select</option>{(lawyers.data || []).filter(l => !l.login).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>}
          {role === 'customer' && <Field label="Customer" req><select name="customerId" required defaultValue={sp.get('customer') || ''}><option value="">Select</option>{(customers.data || []).filter(c => c.active).map(c => <option key={c.id} value={c.id}>{c.name}{c.code ? ` (${c.code})` : ''}</option>)}</select></Field>}
        </div>
        <div className="actions"><button className="btn">Create login</button></div></form>
      <div className="panel"><h2>Logins</h2>
        {users.loading && !users.data ? <Loading /> : users.error ? <ErrorBox error={users.error} /> : users.data.map(u => (
          <div className="row" key={u.id}><span className="grow"><b>{u.name}</b> <span className="muted">{u.username}{u.lawyerName ? `, ${u.lawyerName}` : ''}{u.customerName ? `, ${u.customerName}` : ''}{u.email ? `, ${u.email}` : ''}</span> {!u.active && <span className="pill red">Disabled</span>} {u.locked && <span className="pill amber" title="Locked after 5 wrong passwords. Resetting the password unlocks it.">Locked</span>}</span>
            <button className="btn ghost sm" onClick={() => { const em = window.prompt('Email for reminders and copies (leave empty to remove)', u.email || ''); if (em !== null) patch(u.id, { email: em.trim() }, 'Email updated'); }}>{u.email ? 'Change email' : 'Add email'}</button>
            {u.role === 'customer' ? <span className="pill brand">Customer</span> : <select value={u.role} style={{ width: 'auto' }} disabled={u.id === user.id} onChange={e => patch(u.id, { role: e.target.value }, 'Role updated')} aria-label="Role">{Object.entries(ROLE_LABEL).filter(([k]) => k !== 'customer').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}
            <button className="btn ghost sm" onClick={() => { const pw = window.prompt('New temporary password (at least 8 characters)'); if (pw) api.post(`/users/${u.id}/reset-password`, { password: pw }).then(() => toast('Password reset'), e => toast(e.message)); }}>Reset password</button>
            {u.id !== user.id && <button className="btn ghost sm" onClick={() => patch(u.id, { active: !u.active }, u.active ? 'Login disabled' : 'Login enabled')}>{u.active ? 'Disable' : 'Enable'}</button>}
          </div>))}
      </div>
      <form className="panel" onSubmit={saveSettings}><h2>Rules</h2>
        <div className="grid">
          <Field label="Dispute payments above this need CEO approval (₹)"><input type="number" min="0" value={s.approvalLimit} onChange={e => setS({ ...s, approvalLimit: e.target.value })} /></Field>
          <Field label="Escalate lien removal after (days)"><input type="number" min="1" value={s.escalationDays} onChange={e => setS({ ...s, escalationDays: e.target.value })} /></Field>
          <Field label="Company name on letters"><input value={s.companyName} onChange={e => setS({ ...s, companyName: e.target.value })} /></Field>
        </div>
        <h3>Lawyers</h3>
        <label className="toggle"><input type="checkbox" checked={!!s.lawyerPick} onChange={e => setS({ ...s, lawyerPick: e.target.checked })} /> Lawyers can see and pick unassigned cases</label>
        <label className="toggle"><input type="checkbox" checked={s.opsCanAddLawyers !== false} onChange={e => setS({ ...s, opsCanAddLawyers: e.target.checked })} /> Operations can add lawyers</label>
        <label className="toggle"><input type="checkbox" checked={!!s.legalCanAddLawyers} onChange={e => setS({ ...s, legalCanAddLawyers: e.target.checked })} /> Legal can add lawyers</label>
        <h3>Customer portal</h3>
        <label className="toggle"><input type="checkbox" checked={!!s.portalShowUnreported} onChange={e => setS({ ...s, portalShowUnreported: e.target.checked })} /> Customers can see a case as soon as it’s registered (otherwise only after it’s marked reported to the customer)</label>
        <h3>Emails from the inbox</h3>
        <label className="toggle"><input type="checkbox" checked={s.inboxApproval !== false} onChange={e => setS({ ...s, inboxApproval: e.target.checked })} /> A second person approves each email before its case is created or updated (recommended)</label>
        <h3>Alerts to customers</h3>
        <p className="hint" style={{ marginTop: 0 }}>Email {s.alertChannels?.email ? 'is set up' : 'isn’t set up on the server'}. WhatsApp {s.alertChannels?.whatsapp ? `is set up (${s.alertChannels.whatsapp})` : 'isn’t set up on the server'}. Each customer can switch email or WhatsApp on or off on their page or in their portal.</p>
        {Object.entries(s.alertEvents || {}).map(([k, label]) => <label key={k} className="toggle"><input type="checkbox" checked={s.customerAlerts?.[k] !== false} onChange={e => setS({ ...s, customerAlerts: { ...s.customerAlerts, [k]: e.target.checked } })} /> {label}</label>)}
        <h3>Automatic lawyer assignment</h3>
        <div className="grid"><Field label="Rule"><select value={s.autoAssign} onChange={e => setS({ ...s, autoAssign: e.target.value })}><option value="off">Off</option><option value="balanced">Balanced: fewest open cases</option><option value="state">By state</option></select></Field>
          <label className="toggle" style={{ alignSelf: 'end' }}><input type="checkbox" checked={!!s.stateFallback} onChange={e => setS({ ...s, stateFallback: e.target.checked })} /> If no state matches, use Balanced</label></div>
        {s.autoAssign === 'state' && <>{map.map((m, i) => <div className="emrow" key={i}><input placeholder="State" value={m.state} onChange={e => setS({ ...s, stateMap: map.map((x, j) => (j === i ? { ...x, state: e.target.value } : x)) })} /><select value={m.lawyerId || ''} onChange={e => setS({ ...s, stateMap: map.map((x, j) => (j === i ? { ...x, lawyerId: Number(e.target.value) } : x)) })}><option value="">Lawyer</option>{(lawyers.data || []).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select><button type="button" className="linkbtn" onClick={() => setS({ ...s, stateMap: map.filter((_, j) => j !== i) })}>Remove</button></div>)}
          <button type="button" className="linkbtn" onClick={() => setS({ ...s, stateMap: [...map, { state: '', lawyerId: '' }] })}>+ Add a state</button></>}
        <div className="actions"><button className="btn">Save settings</button></div>
      </form>
    </>
  );
}

function Integrations({ s, setS, saveSettings, toast }) {
  const { data, error, loading, reload } = useLoad(() => api.get('/admin/integrations'));
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const Dot = ({ on }) => <span className={`okdot${on ? '' : ' off'}`} />;
  const run = async (fn, msg) => { try { const r = await fn(); toast(typeof msg === 'function' ? msg(r) : msg); setTimeout(reload, 800); } catch (e) { toast(e.message); } };
  const events = s.webhookEvents || [];
  return (
    <form className="panel" onSubmit={saveSettings}>
      <h2>Email, reminders and integrations</h2>
      <table className="tight" style={{ maxWidth: 640, marginBottom: 14 }}><tbody>
        <tr><td><Dot on={data.email.enabled} />Email</td><td>{data.email.enabled ? (data.email.mode === 'console' ? 'Test mode: emails print in the server log' : `Sending from ${data.email.from}`) : 'Not set up. Add SMTP settings to the server .env file.'}</td></tr>
        <tr><td><Dot on={data.txnLookup.enabled} />Transaction lookup by UTR</td><td>{data.txnLookup.enabled ? 'Connected' : 'Not set up. Add TXN_LOOKUP_URL to the server .env file.'}</td></tr>
        <tr><td><Dot on={data.claude.enabled} />Claude features</td><td>{data.claude.enabled ? 'On' : 'Off. Add ANTHROPIC_API_KEY to the server .env file.'}</td></tr>
      </tbody></table>
      {data.email.enabled && <div className="bar"><input id="testTo" type="email" placeholder="Send a test email to…" style={{ maxWidth: 280 }} /><button type="button" className="btn ghost sm" onClick={() => run(() => api.post('/admin/test-email', { to: document.getElementById('testTo').value }), 'Test email sent')}>Send test email</button></div>}
      <h3>Daily summary email</h3>
      <label className="toggle"><input type="checkbox" checked={!!s.digestEnabled} onChange={e => setS({ ...s, digestEnabled: e.target.checked })} disabled={!data.email.enabled} /> Every day at {data.digest.hour}:00, email each person their follow-ups due, escalations and approvals waiting for them</label>
      <p className="hint">Only people with an email on their login get it.{data.digest.lastRun ? ` Last run ${ago(data.digest.lastRun)}.` : ''}</p>
      {data.email.enabled && <button type="button" className="btn ghost sm" onClick={() => run(() => api.post('/admin/run-digest'), r => r.skipped || `Summary sent to ${r.sent} ${r.sent === 1 ? 'person' : 'people'}`)}>Send today’s summary now</button>}
      <h3>Webhook to your FRM / FinTick</h3>
      <p className="hint">Cyber Case Desk posts a signed JSON message to this URL when the events below happen. The signature is in the X-CCD-Signature header (HMAC-SHA256 of the body with WEBHOOK_SECRET).</p>
      <Field label="Webhook URL"><input value={s.webhookUrl || ''} onChange={e => setS({ ...s, webhookUrl: e.target.value })} placeholder="https://frm.example.com/hooks/cyber-cases" /></Field>
      <div className="recips">{data.webhookEvents.map(ev => <label key={ev}><input type="checkbox" checked={!events.length || events.includes(ev)} onChange={e => {
        const all = events.length ? events : data.webhookEvents; const next = e.target.checked ? [...new Set([...all, ev])] : all.filter(x => x !== ev);
        setS({ ...s, webhookEvents: next.length === data.webhookEvents.length ? [] : next }); }} />{EVENT_LABEL[ev] || ev}</label>)}</div>
      <div className="actions" style={{ marginTop: 4 }}><button className="btn">Save</button>{s.webhookUrl && <button type="button" className="btn ghost" onClick={() => run(() => api.post('/admin/test-webhook'), 'Test event sent')}>Send test event</button>}</div>
      {(data.emailLog.length > 0 || data.webhookLog.length > 0) && <div className="cols" style={{ marginTop: 18, marginBottom: 0 }}>
        <div><h3>Recent emails</h3><table className="tight"><tbody>{data.emailLog.slice(0, 10).map(e => <tr key={e.id}><td className="muted">{ago(e.at)}</td><td style={{ whiteSpace: 'normal' }}>{e.subject}</td><td>{e.status === 'sent' ? <span className="pill green">Sent</span> : <span className="pill red" title={e.error}>Failed</span>}</td></tr>)}</tbody></table></div>
        <div><h3>Recent webhook calls</h3><table className="tight"><tbody>{data.webhookLog.slice(0, 10).map(w => <tr key={w.id}><td className="muted">{ago(w.at)}</td><td>{EVENT_LABEL[w.event] || w.event}</td><td>{w.status && w.status < 300 ? <span className="pill green">{w.status}</span> : <span className="pill red" title={w.error}>{w.status || 'Failed'}</span>}</td></tr>)}</tbody></table></div>
      </div>}
    </form>
  );
}
