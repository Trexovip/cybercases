/* Email setup: which mailboxes to read, which emails to pick up (rules), and the sending server. */
import { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, Empty, Field, Pill, useToast, ago, fmtD, inr } from '../ui.jsx';

const KINDS = { auto: 'Work it out', notice: 'Police notice', lien: 'Lien or freeze from bank', followup: 'About an existing case' };
const PLATFORMS = ['', 'NCRP (cybercrime.gov.in)', '1930 helpline', 'Police station', 'Bank complaint', 'Court notice'];
const IMAP_PRESETS = [['Zoho (India)', 'imap.zoho.in'], ['Zoho', 'imap.zoho.com'], ['Gmail / Google Workspace', 'imap.gmail.com'], ['Outlook / Microsoft 365', 'outlook.office365.com']];
const SMTP_PRESETS = [['Zoho (India)', 'smtp.zoho.in', 465, true], ['Zoho', 'smtp.zoho.com', 465, true], ['Gmail / Google Workspace', 'smtp.gmail.com', 465, true], ['Outlook / Microsoft 365', 'smtp.office365.com', 587, false]];
const LABEL_HINT = { caseNo: 'Acknowledgement No | Ack No', disputeAmount: 'Fraud Amount | Disputed Amount', accountNumber: 'Beneficiary A/c No.', utr: 'UTR No | RRN', caseDate: 'Date of complaint', frozenAmount: 'Lien Amount', officerName: 'Officer', policeStation: 'Police Station' };

/** Type and press Enter (or comma) to add. Pasting a list adds every line. */
function ChipInput({ value, onChange, placeholder, id }) {
  const [t, setT] = useState('');
  const add = raw => { const items = raw.split(/[,\n;]+/).map(s => s.trim()).filter(Boolean).filter(s => !value.some(v => v.toLowerCase() === s.toLowerCase())); if (items.length) onChange([...value, ...items]); setT(''); };
  return (
    <div className="chipin" onClick={e => e.currentTarget.querySelector('input')?.focus()}>
      {value.map((v, i) => <span key={v + i} className="cin">{v}<button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button></span>)}
      <input id={id} value={t} placeholder={value.length ? '' : placeholder} onChange={e => /[,\n;]/.test(e.target.value) ? add(e.target.value) : setT(e.target.value)}
        onKeyDown={e => { if ((e.key === 'Enter' || e.key === 'Tab') && t.trim()) { e.preventDefault(); add(t); } else if (e.key === 'Backspace' && !t && value.length) onChange(value.slice(0, -1)); }}
        onBlur={() => t.trim() && add(t)} onPaste={e => { const p = e.clipboardData.getData('text'); if (/[,\n;]/.test(p)) { e.preventDefault(); add(p); } }} />
    </div>
  );
}

export default function EmailSetup() {
  const { user } = useAuth();
  const [sp, setSp] = useSearchParams();
  const admin = user.role === 'admin';
  const tab = sp.get('tab') || 'rules';
  const tabs = [['rules', 'Which emails to read'], ['mailboxes', 'Mailboxes'], ...(admin ? [['smtp', 'Sending email']] : [])];
  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>Emails from the mailboxes below are read every few minutes. Only emails that match a rule (by sender and subject) are picked up; their details are filled in and they wait in the <Link to="/inbox">Inbox</Link> for someone to create or update the case.</p>
      <div className="seg tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} aria-checked={tab === k} className={tab === k ? 'on' : ''} onClick={() => setSp({ tab: k })}>{l}</button>)}</div>
      {tab === 'rules' && <Rules />}
      {tab === 'mailboxes' && <Mailboxes admin={admin} />}
      {tab === 'smtp' && admin && <Smtp />}
    </>
  );
}

/* ---------- rules ---------- */
const blankRule = { name: '', active: true, mailboxId: null, fromList: [], subjectList: [], bodyList: [], kind: 'auto', platform: '', labels: {}, autoOthers: false, priority: 100 };
const USUAL = { caseNo: ['Acknowledgement No', 'Ack No', 'Complaint No'], caseDate: ['Complaint Date', 'Date of complaint'], utr: ['UTR No', 'UTR', 'RRN'], accountNumber: ['Account No', 'A/c No', 'Beneficiary Account'], disputeAmount: ['Fraud Amount', 'Disputed Amount', 'Amount'] };

function Rules() {
  const toast = useToast();
  const d = useLoad(() => Promise.all([api.get('/mail/rules'), api.get('/mail/mailboxes')]).then(([r, m]) => ({ ...r, mailboxes: m.mailboxes })));
  const [edit, setEdit] = useState(null);
  const [draft, setDraft] = useState(null);
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <ErrorBox error={d.error} />;
  const { rules, fields, mailboxes } = d.data;
  const del = x => window.confirm(`Delete the rule “${x.name}”? Emails already picked up stay in the Inbox.`) && api.del(`/mail/rules/${x.id}`).then(() => { toast('Rule deleted'); d.reload(); }, e => toast(e.message));
  const toggle = x => api.put(`/mail/rules/${x.id}`, { ...x, active: !x.active }).then(() => { toast(x.active ? 'Rule switched off' : 'Rule switched on'); d.reload(); }, e => toast(e.message));
  return (
    <>
      {edit ? <RuleForm init={edit} fields={fields} mailboxes={mailboxes} onDraft={setDraft} onDone={() => { setEdit(null); setDraft(null); d.reload(); }} />
        : <div className="panel"><div className="rhead"><h2 style={{ margin: 0 }}>Rules</h2><button className="btn" onClick={() => setEdit(blankRule)}>Add a rule</button></div>
          <p className="hint">An email is picked up when it matches a rule: the sender is one of the addresses or domains, and the subject contains one of the words. Rules are tried in order; the first match decides how the email is read.</p>
          {rules.length ? <div className="tablewrap" style={{ boxShadow: 'none' }}><table className="tight rules"><thead><tr><th>Rule</th><th>From</th><th>Subject contains</th><th>Picked up</th><th></th></tr></thead><tbody>
            {rules.map(x => <tr key={x.id} className={x.active ? '' : 'done'}>
              <td><b>{x.name}</b><br /><span className="muted">{KINDS[x.kind]}{x.mailboxName ? `, ${x.mailboxName} only` : ''}</span><div className="muted" style={{ marginTop: 4 }}>{Object.keys(x.labels || {}).length ? <>Reads: {Object.keys(x.labels).map(k => fields[k]).join(', ')}{x.autoOthers ? ', and other details automatically' : ' only'}</> : 'Reads every detail automatically'}</div>{!x.active && <><br /><Pill>Off</Pill></>}</td>
              <td>{x.fromList.length ? x.fromList.map(v => <span key={v} className="cin sm">{v}</span>) : <span className="muted">Anyone</span>}</td>
              <td>{x.subjectList.length ? x.subjectList.map(v => <span key={v} className="cin sm">{v}</span>) : <span className="muted">Any subject</span>}{x.bodyList.length > 0 && <div className="muted">and text has: {x.bodyList.join(', ')}</div>}</td>
              <td className="n">{x.matchedCount}{x.lastMatchedAt && <><br /><span className="muted">{ago(x.lastMatchedAt)}</span></>}</td>
              <td><div className="rowacts"><button className="btn sm" onClick={() => setEdit(x)}>Edit</button><button className="btn ghost sm" onClick={() => toggle(x)}>{x.active ? 'Switch off' : 'Switch on'}</button><button className="btn ghost sm" onClick={() => del(x)}>Delete</button></div></td>
            </tr>)}</tbody></table></div> : <Empty>No rules yet. Add one for each kind of email you want read, for example police notices from @police.gov.in with “Notice” in the subject.</Empty>}
        </div>}
      <Tester draft={edit ? draft : null} />
    </>
  );
}

function RuleForm({ init, fields, mailboxes, onDone, onDraft }) {
  const toast = useToast();
  const [v, setV] = useState({ ...blankRule, ...init, labels: { ...(init.labels || {}) } });
  const on = (k, x) => setV(s => ({ ...s, [k]: x }));
  const save = async e => {
    e.preventDefault();
    try { if (v.id) await api.put(`/mail/rules/${v.id}`, v); else await api.post('/mail/rules', v); toast('Rule saved'); onDone(); } catch (x) { toast(x.message); }
  };
  useEffect(() => { onDraft?.(v); }, [v]); // eslint-disable-line react-hooks/exhaustive-deps   (the tester tries the rule before it's saved)
  return (
    <form className="panel" onSubmit={save}>
      <h2>{v.id ? `Edit rule: ${init.name}` : 'Add a rule'}</h2>
      <div className="grid">
        <Field label="Rule name" req><input value={v.name} onChange={e => on('name', e.target.value)} required placeholder="Police NCRP notices" /></Field>
        <Field label="Mailbox"><select value={v.mailboxId || ''} onChange={e => on('mailboxId', e.target.value ? Number(e.target.value) : null)}><option value="">Every mailbox</option>{mailboxes.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
        <Field label="Sender email IDs or domains" wide><ChipInput value={v.fromList} onChange={x => on('fromList', x)} placeholder="cybercell@police.gov.in, @mahapolice.gov.in, nodal@hdfcbank.com" /></Field>
        <p className="hint" style={{ gridColumn: '1 / -1', marginTop: -6 }}>A full address matches only that sender. <b>@police.gov.in</b> or <b>police.gov.in</b> matches everyone at that domain and its sub-domains. Leave empty to accept any sender (then subject words are required).</p>
        <Field label="Subject contains any of" wide><ChipInput value={v.subjectList} onChange={x => on('subjectList', x)} placeholder="NCRP, Notice u/s 94, Lien marked, Debit freeze" /></Field>
        <p className="hint" style={{ gridColumn: '1 / -1', marginTop: -6 }}>Not case-sensitive. <b>*</b> stands for anything, so <b>NCRP*Notice</b> matches “NCRP Complaint Notice”. Leave empty to accept any subject from the senders above.</p>
        <Field label="Email text also contains (optional)" wide><ChipInput value={v.bodyList} onChange={x => on('bodyList', x)} placeholder="Acknowledgement, UTR" /></Field>
        <Field label="Treat these emails as"><select value={v.kind} onChange={e => on('kind', e.target.value)}>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Platform for new cases"><select value={v.platform} onChange={e => on('platform', e.target.value)}>{PLATFORMS.map(p => <option key={p} value={p}>{p || 'Work it out'}</option>)}</select></Field>
        <Field label="Order (lower is tried first)"><input type="number" min="1" max="999" value={v.priority} onChange={e => on('priority', e.target.value)} /></Field>
        <Field label="Rule is"><select value={v.active ? 'on' : 'off'} onChange={e => on('active', e.target.value === 'on')}><option value="on">On</option><option value="off">Off</option></select></Field>
      </div>
      <div className="fieldmap">
        <h3>Fields to read, and the keywords to find them</h3>
        <p className="hint">Choose each detail to read from these emails and mark the keywords written before it, for example <b>Acknowledgement No</b> or <b>Ack No</b> for the case number. The value after the keyword, on the same line or the next, is taken. Add several keywords if different senders word it differently.</p>
        {Object.keys(v.labels).length > 0 && <table className="tight fmap"><thead><tr><th>Field</th><th>Keywords in the email</th><th></th></tr></thead><tbody>
          {Object.entries(v.labels).map(([k, kws]) => <tr key={k}><td><b>{fields[k]}</b></td>
            <td><ChipInput value={kws} onChange={x => setV(st => ({ ...st, labels: { ...st.labels, [k]: x } }))} placeholder="Type a keyword and press Enter" /></td>
            <td><button type="button" className="btn ghost sm" onClick={() => setV(st => { const l = { ...st.labels }; delete l[k]; return { ...st, labels: l }; })}>Remove</button></td></tr>)}
        </tbody></table>}
        <div className="bar">
          <select value="" onChange={e => { const k = e.target.value; if (k) setV(st => ({ ...st, labels: { ...st.labels, [k]: USUAL[k] || [] } })); }} aria-label="Add a field to read" style={{ maxWidth: 260 }}>
            <option value="">Add a field to read…</option>{Object.entries(fields).filter(([k]) => !(k in v.labels)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {!Object.keys(v.labels).length && <button type="button" className="btn ghost" onClick={() => setV(st => ({ ...st, labels: { ...USUAL } }))}>Add the usual five</button>}
        </div>
        <label className="toggle"><input type="checkbox" checked={!!v.autoOthers} onChange={e => on('autoOthers', e.target.checked)} /> Also fill in other details automatically (they’re still checked before anything is applied)</label>
        {!v.autoOthers && !Object.keys(v.labels).length && <p className="hint" style={{ color: 'var(--red)' }}>Choose at least one field, or tick the box above.</p>}
      </div>
      <div className="actions"><button className="btn">Save rule</button><button type="button" className="btn ghost" onClick={onDone}>Cancel</button></div>
    </form>
  );
}

function Tester({ draft }) {
  const toast = useToast();
  const [out, setOut] = useState(null);
  const test = async e => {
    e.preventDefault(); const f = e.target;
    try { setOut(await api.post('/mail/rules/test', { from: f.from.value, subject: f.subject.value, body: f.body.value, ...(draft ? { rule: draft } : {}) })); } catch (x) { toast(x.message); }
  };
  const F = { caseNo: 'Case / ACK no.', caseDate: 'Case date', platform: 'Platform', utr: 'UTR', txnDate: 'Transaction date', txnAmount: 'Transaction amount', disputeAmount: 'Dispute amount', accountNumber: 'Account no.', ifsc: 'IFSC',
    accountAction: 'Hold', frozenAmount: 'Held amount', actionDate: 'Hold marked on', officerName: 'Officer', officerPhone: 'Officer phone', officerEmail: 'Officer email', policeStation: 'Police station', state: 'State', city: 'City', area: 'Area', level: 'Level' };
  return (
    <form className="panel" onSubmit={test}>
      <h2>Try an email{draft ? ' against this rule' : ' against your rules'}</h2>
      <p className="hint">Paste a real email to see whether it would be picked up and what would be filled in. Nothing is saved.</p>
      <div className="grid"><Field label="From"><input name="from" placeholder="SI Kavita Rao <kavita.rao@police.gov.in>" /></Field><Field label="Subject"><input name="subject" /></Field>
        <Field label="Email text" wide><textarea name="body" style={{ minHeight: 120 }} /></Field></div>
      <div className="actions"><button className="btn ghost">Try it</button></div>
      {out && <div className="tresult">
        {out.matched ? <div className="banner green"><div><b>Picked up by “{out.matched}”.</b> {out.results.find(r => r.ok)?.why}.</div></div>
          : <div className="banner amber"><div><b>Not picked up.</b> {out.results.length ? out.results.map(r => `${r.name}: ${r.why}`).join(' ') : 'There are no rules yet.'}</div></div>}
        <dl className="pkv two">{Object.entries(F).filter(([k]) => out.found[k]).map(([k, l]) => <div key={k}><dt>{l}{out.fromLabels.includes(k) && <span className="tag" style={{ marginLeft: 6 }}>label</span>}</dt><dd>{['txnAmount', 'disputeAmount', 'frozenAmount'].includes(k) ? inr(out.found[k]) : ['caseDate', 'txnDate', 'actionDate'].includes(k) ? fmtD(out.found[k]) : out.found[k]}</dd></div>)}</dl>
        {out.notFound?.length > 0 && <p className="hint" style={{ color: 'var(--red)' }}>Not found with your keywords: {out.notFound.map(k => F[k]).join(', ')}. Check the keywords match the email’s wording.</p>}
        {!Object.values(out.found).some(Boolean) && <p className="hint">No details found.</p>}
      </div>}
    </form>
  );
}

/* ---------- mailboxes ---------- */
const blankMb = { name: '', host: '', port: 993, tls: true, username: '', password: '', folder: 'INBOX', pollMinutes: 5, backfillDays: 3, onlyRules: true, markRead: false, active: true };

function Mailboxes({ admin }) {
  const toast = useToast();
  const d = useLoad(() => api.get('/mail/mailboxes'));
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(0);
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <ErrorBox error={d.error} />;
  const check = async m => { setBusy(m.id); try { const r = await api.post(`/mail/mailboxes/${m.id}/check`); toast(r.added ? `${r.added} new email${r.added > 1 ? 's' : ''} in the Inbox` : `Checked: ${r.seen} new message${r.seen === 1 ? '' : 's'}, none matched a rule`); } catch (x) { toast(x.message); } setBusy(0); d.reload(); };
  const del = m => window.confirm(`Remove the mailbox “${m.name}”? Emails already in the Inbox stay.`) && api.del(`/mail/mailboxes/${m.id}`).then(() => { toast('Mailbox removed'); d.reload(); }, e => toast(e.message));
  return (
    <>
      {edit ? <MailboxForm init={edit} onDone={() => { setEdit(null); d.reload(); }} /> : <div className="panel">
        <div className="rhead"><h2 style={{ margin: 0 }}>Mailboxes</h2>{admin && <button className="btn" onClick={() => setEdit(blankMb)}>Add a mailbox</button>}</div>
        <p className="hint">Each mailbox is read over IMAP. Only new emails are read, picking up where the last check stopped. Passwords are stored encrypted and never shown again.</p>
        {d.data.envMailbox && <p className="hint">The server also reads <b>{d.data.envMailbox}</b> from its .env settings.</p>}
        {d.data.mailboxes.length ? <div className="mbs">{d.data.mailboxes.map(m => <div key={m.id} className={`mb${m.active ? '' : ' off'}`}>
          <div className="rhead"><div><b>{m.name}</b><br /><span className="muted">{m.username} on {m.host}:{m.port}{m.tls ? ' (SSL)' : ''}, folder {m.folder}</span></div>
            <div className="bar" style={{ margin: 0 }}><button className="btn sm" disabled={busy === m.id || !m.active} onClick={() => check(m)}>{busy === m.id ? 'Checking…' : 'Check now'}</button>
              {admin && <><button className="btn ghost sm" onClick={() => setEdit({ ...m, password: '' })}>Edit</button><button className="btn ghost sm" onClick={() => del(m)}>Remove</button></>}</div></div>
          <div className="mbstat">
            {!m.active ? <span className="pill">Off</span> : m.lastError ? <span className="pill red">Problem</span> : m.lastCheckedAt ? <span className="pill green">Working</span> : <span className="pill amber">Not checked yet</span>}
            <span>{!m.active ? 'Not being read. Edit it and switch it on.' : m.lastError || (m.lastCheckedAt ? `Checked ${ago(m.lastCheckedAt)}${m.lastCounts?.seen !== undefined ? `: ${m.lastCounts.seen} new, ${m.lastCounts.added || 0} picked up, ${m.lastCounts.skipped || 0} not matching a rule` : ''}.` : `First check within a minute, looking back ${m.backfillDays} day${m.backfillDays === 1 ? '' : 's'}.`)}</span>
          </div>
          <p className="muted" style={{ margin: '6px 0 0' }}>Every {m.pollMinutes} min. {m.onlyRules ? 'Only emails that match a rule.' : 'Every email (rules still fill in details).'} {m.markRead ? 'Picked-up emails are marked as read.' : 'Emails are left unread.'} {m.emails} email{m.emails === 1 ? '' : 's'} picked up so far.</p>
        </div>)}</div> : <Empty>{admin ? 'No mailbox yet. Add the mailbox where police notices and bank emails arrive.' : 'No mailbox yet. Ask an admin to add one.'}</Empty>}
      </div>}
    </>
  );
}

function MailboxForm({ init, onDone }) {
  const toast = useToast();
  const [v, setV] = useState({ ...blankMb, ...init });
  const [testing, setTesting] = useState(false);
  const on = (k, x) => setV(s => ({ ...s, [k]: x }));
  const body = () => ({ ...v, password: v.password || undefined });
  const test = async () => { setTesting(true); try { const r = await api.post('/mail/mailboxes/test', { ...body(), id: v.id }); toast(`Connected. ${r.messages} emails in ${v.folder}, ${r.unseen} unread.`); } catch (x) { toast(x.message); } setTesting(false); };
  const save = async e => { e.preventDefault(); try { if (v.id) await api.put(`/mail/mailboxes/${v.id}`, body()); else await api.post('/mail/mailboxes', body()); toast('Mailbox saved'); onDone(); } catch (x) { toast(x.message); } };
  return (
    <form className="panel" onSubmit={save}>
      <h2>{v.id ? `Edit mailbox: ${init.name}` : 'Add a mailbox'}</h2>
      <div className="chips">Quick fill: {IMAP_PRESETS.map(([l, h]) => <button key={h} type="button" className="chip" onClick={() => setV(s => ({ ...s, host: h, port: 993, tls: true }))}>{l}</button>)}</div>
      <div className="grid">
        <Field label="Name" req><input value={v.name} onChange={e => on('name', e.target.value)} required placeholder="NOC mailbox" /></Field>
        <Field label="IMAP server" req><input value={v.host} onChange={e => on('host', e.target.value.trim())} required placeholder="imap.zoho.in" /></Field>
        <Field label="Port"><input type="number" value={v.port} onChange={e => on('port', e.target.value)} /></Field>
        <Field label="Security"><select value={v.tls ? 'ssl' : 'none'} onChange={e => setV(s => ({ ...s, tls: e.target.value === 'ssl', port: e.target.value === 'ssl' ? 993 : 143 }))}><option value="ssl">SSL/TLS (port 993)</option><option value="none">None or STARTTLS (port 143)</option></select></Field>
        <Field label="Login (email address)" req><input value={v.username} onChange={e => on('username', e.target.value.trim())} required autoComplete="off" placeholder="noc@trexo.money" /></Field>
        <Field label={v.id ? 'Password (leave empty to keep)' : 'Password'} req={!v.id}><input type="password" value={v.password} onChange={e => on('password', e.target.value)} autoComplete="new-password" placeholder={v.id && init.passwordSet ? 'Saved' : 'App password'} required={!v.id} /></Field>
        <Field label="Folder"><input value={v.folder} onChange={e => on('folder', e.target.value)} placeholder="INBOX" /></Field>
        <Field label="Check every (minutes)"><input type="number" min="1" max="1440" value={v.pollMinutes} onChange={e => on('pollMinutes', e.target.value)} /></Field>
        <Field label="On first check, look back (days)"><input type="number" min="0" max="90" value={v.backfillDays} onChange={e => on('backfillDays', e.target.value)} /></Field>
        <Field label="Mailbox is"><select value={v.active ? 'on' : 'off'} onChange={e => on('active', e.target.value === 'on')}><option value="on">On</option><option value="off">Off</option></select></Field>
      </div>
      <label className="toggle"><input type="checkbox" checked={v.onlyRules} onChange={e => on('onlyRules', e.target.checked)} /> Only pick up emails that match a rule (recommended; everything else is left alone)</label>
      <label className="toggle"><input type="checkbox" checked={v.markRead} onChange={e => on('markRead', e.target.checked)} /> Mark picked-up emails as read in the mailbox</label>
      <p className="hint">Gmail and Zoho need an app password (created in the account’s security settings), and IMAP switched on. Changing the server, login or folder starts reading afresh.</p>
      <div className="actions"><button className="btn">Save mailbox</button><button type="button" className="btn ghost" disabled={testing} onClick={test}>{testing ? 'Testing…' : 'Test connection'}</button><button type="button" className="btn ghost" onClick={onDone}>Cancel</button></div>
    </form>
  );
}

/* ---------- sending ---------- */
function Smtp() {
  const toast = useToast(); const { user } = useAuth();
  const d = useLoad(() => api.get('/mail/smtp'));
  const [v, setV] = useState(null);
  const [to, setTo] = useState(user.email || '');
  if (d.loading && !d.data) return <Loading />;
  if (d.error) return <ErrorBox error={d.error} />;
  const s = v || { ...d.data, password: '' };
  const on = (k, x) => setV({ ...s, [k]: x });
  const save = async e => { e.preventDefault(); try { await api.put('/mail/smtp', { ...s, password: s.password || undefined }); toast('Sending server saved'); setV(null); d.reload(); } catch (x) { toast(x.message); } };
  const test = async () => { try { await api.post('/mail/smtp/test', { to }); toast(`Test email sent to ${to}`); } catch (x) { toast(x.message); } };
  const reset = () => window.confirm('Remove these settings and use the server’s .env settings instead?') && api.del('/mail/smtp').then(() => { toast('Removed'); setV(null); d.reload(); }, x => toast(x.message));
  return (
    <form className="panel" onSubmit={save}>
      <h2>Sending email (SMTP)</h2>
      <p className="hint">Used for letters to banks and police, customer alerts, the daily summary and password emails. {d.data.source === 'app' ? <b>Using the settings below.</b> : d.data.source === 'env' ? <>Now using the server’s .env settings ({d.data.envHost}). Saving here takes over.</> : <b>Not set up: no emails are sent.</b>}</p>
      <div className="chips">Quick fill: {SMTP_PRESETS.map(([l, h, p, sec]) => <button key={h} type="button" className="chip" onClick={() => setV({ ...s, host: h, port: p, secure: sec })}>{l}</button>)}</div>
      <div className="grid">
        <Field label="SMTP server" req><input value={s.host} onChange={e => on('host', e.target.value.trim())} required placeholder="smtp.zoho.in" /></Field>
        <Field label="Port"><input type="number" value={s.port} onChange={e => on('port', e.target.value)} /></Field>
        <Field label="Security"><select value={s.secure ? 'ssl' : 'starttls'} onChange={e => setV({ ...s, secure: e.target.value === 'ssl', port: e.target.value === 'ssl' ? 465 : 587 })}><option value="ssl">SSL/TLS (port 465)</option><option value="starttls">STARTTLS (port 587)</option></select></Field>
        <Field label="Login"><input value={s.username} onChange={e => on('username', e.target.value.trim())} autoComplete="off" placeholder="noc@trexo.money" /></Field>
        <Field label={d.data.passwordSet ? 'Password (leave empty to keep)' : 'Password'}><input type="password" value={s.password} onChange={e => on('password', e.target.value)} autoComplete="new-password" placeholder={d.data.passwordSet ? 'Saved' : 'App password'} /></Field>
        <Field label="From" wide><input value={s.fromAddr} onChange={e => on('fromAddr', e.target.value)} placeholder="Trexo Cyber Desk <noc@trexo.money>" /></Field>
      </div>
      <div className="actions"><button className="btn">Save</button>{d.data.source === 'app' && <button type="button" className="btn ghost" onClick={reset}>Use server settings instead</button>}</div>
      <h3>Send a test email</h3>
      <div className="bar"><input type="email" value={to} onChange={e => setTo(e.target.value)} placeholder="you@trexo.money" style={{ maxWidth: 280 }} aria-label="Send the test to" /><button type="button" className="btn ghost" onClick={test} disabled={!to}>Send test</button></div>
      <p className="hint">Save first; the test uses the saved settings.</p>
    </form>
  );
}
