/* Inbox: emails read from the mailboxes. Nothing is applied until someone maps the email to a customer,
   checks the details, and (when approval is on) a second person approves it. Until then it is Unclaimed. */
import { useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, Empty, Field, Stamp, Pill, useToast, inr, fmtD, ago, ACTIONS, LEVELS } from '../ui.jsx';
import { LIEN_LABEL } from './CaseFields.jsx';

const KIND = { notice: ['Police notice', 'brand'], lien: ['Lien or freeze from bank', 'red'], followup: ['About an existing case', 'amber'], other: ['Other email', ''] };
const TABS = [['new', 'Unclaimed'], ['pending', 'Waiting approval'], ['applied', 'Applied'], ['ignored', 'Ignored'], ['all', 'All']];
const STATUS = { new: ['Unclaimed', 'amber'], pending: ['Waiting approval', 'brand'], converted: ['Case created', 'green'], linked: ['Added to case', 'green'], ignored: ['Ignored', ''] };
const PLATFORMS = ['NCRP (cybercrime.gov.in)', '1930 helpline', 'Police station', 'Bank complaint', 'Court notice'];
// The details that are checked before anything is applied, in the order they appear on the form.
const DETAILS = [
  ['caseNo', 'Case / ACK no.', 'text', true], ['caseDate', 'Case date', 'date', true], ['disputeAmount', 'Dispute amount (₹)', 'money', true], ['platform', 'Platform', 'platform'],
  ['utr', 'UTR', 'text'], ['txnDate', 'Transaction date', 'date'], ['txnAmount', 'Transaction amount (₹)', 'money'], ['level', 'Dispute level', 'level'],
  ['accountAction', 'Lien marked?', 'action'], ['frozenAmount', 'Held amount (₹)', 'money'], ['actionDate', 'Hold marked on', 'date'],
  ['officerName', 'Officer name', 'text'], ['officerPhone', 'Officer phone', 'text'], ['officerEmail', 'Officer email', 'text'], ['policeStation', 'Police station', 'text'],
  ['state', 'State', 'text'], ['city', 'City', 'text'], ['area', 'Area', 'text']
];
const LABEL = Object.fromEntries(DETAILS.map(([k, l]) => [k, l.replace(' (₹)', '')]));
const show = (k, v) => !v ? '' : DETAILS.find(d => d[0] === k)?.[2] === 'money' ? inr(v) : DETAILS.find(d => d[0] === k)?.[2] === 'date' ? fmtD(v) : k === 'accountAction' ? LIEN_LABEL[v] || v : v;

export default function Inbox() {
  const { user } = useAuth(); const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const status = sp.get('status') || 'new';
  const sel = sp.get('id');
  const list = useLoad(() => api.get(`/inbox?status=${status}`), [status]);
  const [adding, setAdding] = useState('');
  const canAct = ['admin', 'ops', 'legal'].includes(user.role);
  const set = (k, v) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); if (k === 'status') n.delete('id'); setSp(n, { replace: k === 'id' }); };
  if (list.loading && !list.data) return <Loading />;
  if (list.error) return <ErrorBox error={list.error} />;
  const d = list.data;
  const upload = async e => {
    const files = [...e.target.files]; e.target.value = ''; if (!files.length) return;
    const fd = new FormData(); files.forEach(f => fd.append('files', f));
    try { const r = await api.upload('/inbox/upload', fd); toast(r.added ? `${r.added} email${r.added > 1 ? 's' : ''} added${r.duplicates ? `, ${r.duplicates} already here` : ''}` : 'Already in the inbox'); list.reload(); } catch (x) { toast(x.message); }
  };
  const check = async () => { try { const r = await api.post('/inbox/check'); toast(r.errors?.length ? r.errors[0] : r.added ? `${r.added} new email${r.added > 1 ? 's' : ''}` : 'No new emails'); list.reload(); } catch (x) { toast(x.message); } };
  const paste = async e => {
    e.preventDefault(); const f = e.target;
    try { const r = await api.post('/inbox/paste', { from: f.from.value, subject: f.subject.value, body: f.body.value }); toast('Email added'); setAdding(''); list.reload(); set('id', String(r.id)); } catch (x) { toast(x.message); }
  };
  return (
    <>
      <div className="panel inboxbar">
        <div>
          <h2 style={{ margin: 0 }}>Emails read from your mailboxes</h2>
          <p className="hint" style={{ margin: '4px 0 0' }}>{d.mailbox.ready ? <>Reading <b>{d.mailbox.address}</b>{d.mailbox.rules ? <>, picking up emails that match your {d.mailbox.rules} rule{d.mailbox.rules > 1 ? 's' : ''}</> : ''}. <Link to="/email-setup">Email setup</Link>. </> : <>No mailbox is connected yet, so add emails by uploading them (.eml) or pasting the text. <Link to="/email-setup?tab=mailboxes">Connect a mailbox</Link>. </>}
            Nothing is applied until an email is mapped to a customer, checked{d.approval ? ', and approved by a second person' : ''}.</p>
        </div>
        {canAct && <div className="bar" style={{ margin: 0 }}>
          {d.mailbox.ready && <button className="btn" onClick={check}>Check mailboxes now</button>}
          <label className="btn ghost filebtn">Upload .eml<input type="file" accept=".eml,message/rfc822" multiple onChange={upload} /></label>
          <button className="btn ghost" onClick={() => setAdding(a => a ? '' : 'paste')}>Paste an email</button>
        </div>}
      </div>
      {adding && <form className="panel" onSubmit={paste}><h2>Paste an email</h2>
        <div className="grid"><Field label="From"><input name="from" placeholder="SI Kavita Rao <kavita.rao@police.gov.in>" /></Field><Field label="Subject"><input name="subject" /></Field>
          <Field label="Email text" req wide><textarea name="body" required minLength={20} style={{ minHeight: 160 }} placeholder="Paste the whole email, including the case number, UTR, account number and amounts" /></Field></div>
        <div className="actions"><button className="btn">Add to inbox</button><button type="button" className="btn ghost" onClick={() => setAdding('')}>Cancel</button></div></form>}
      {d.mailbox.errors?.length > 0 && <div className="banner red"><div><b>A mailbox couldn’t be read.</b> {d.mailbox.errors.join(' ')}</div><Link className="btn ghost sm" to="/email-setup?tab=mailboxes">Fix it</Link></div>}
      <div className="seg tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={status === k} aria-checked={status === k} className={status === k ? 'on' : ''} onClick={() => set('status', k)}>{l}{d.counts[k] ? ` (${d.counts[k]})` : ''}</button>)}</div>
      <div className="inbox">
        <div className="panel ilist">
          {d.items.length ? d.items.map(i => <button key={i.id} className={`irow${String(i.id) === sel ? ' on' : ''}`} onClick={() => set('id', String(i.id))}>
            <span className="itop"><b>{i.fromName || i.from}</b><span className="muted">{ago(i.status === 'pending' ? i.submittedAt : i.receivedAt)}</span></span>
            <span className="isub">{i.subject}</span>
            <span className="itags">{status === 'all' && <Pill tone={STATUS[i.status][1]}>{STATUS[i.status][0]}</Pill>}<Pill tone={KIND[i.kind][1]}>{KIND[i.kind][0]}</Pill>{i.caseNo && <Stamp>{i.caseNo}</Stamp>}</span>
            {i.status === 'pending' ? <span className="muted itags">→ {i.claimCustomerName}, checked by {i.submittedByMe ? 'you' : i.submittedBy}</span>
              : i.status === 'new' ? <span className="itags">{i.reviewNote ? <span className="pill red">Sent back</span> : i.customerName ? <span className="muted">Looks like {i.customerName}</span> : i.kind !== 'other' ? <span className="pill amber">Customer not found</span> : null}</span>
              : i.doneCaseNo ? <span className="muted itags">Case {i.doneCaseNo}</span> : null}
          </button>) : <Empty>{{ new: 'Nothing unclaimed. Emails that match your rules appear here.', pending: 'Nothing waiting for approval.' }[status] || 'Nothing here.'}</Empty>}
        </div>
        <div className="idetail">{sel ? <Detail key={sel} id={sel} canAct={canAct} approval={d.approval} onDone={() => { list.reload(); set('id', ''); }} /> : <div className="panel"><Empty>Choose an email to map it to a customer and check its details.</Empty></div>}</div>
      </div>
    </>
  );
}

function Detail({ id, canAct, approval, onDone }) {
  const toast = useToast();
  const { data: i, error, loading, reload } = useLoad(() => api.get(`/inbox/${id}`), [id]);
  if (loading && !i) return <div className="panel"><Loading /></div>;
  if (error) return <ErrorBox error={error} />;
  const act = async (fn, msg, after = onDone) => { try { const r = await fn(); toast(typeof msg === 'function' ? msg(r) : msg); after(); } catch (x) { toast(x.message); } };
  return (
    <div className="panel">
      <div className="rhead"><h2 style={{ margin: 0 }}>{i.subject}</h2><span><Pill tone={STATUS[i.status][1]}>{STATUS[i.status][0]}</Pill> <Pill tone={KIND[i.kind][1]}>{KIND[i.kind][0]}</Pill></span></div>
      <p className="muted" style={{ margin: '6px 0 14px' }}>From {i.fromName ? `${i.fromName} <${i.from}>` : i.from || 'unknown'}, {fmtD(i.receivedAt)} ({ago(i.receivedAt)}).{i.mailboxName ? ` ${i.mailboxName}.` : ''}{i.ruleName ? <> Picked up by the rule <Link to="/email-setup">{i.ruleName}</Link>.</> : ''}</p>

      {i.status === 'new' && (canAct ? <ClaimForm i={i} approval={approval} onDone={onDone} /> : <p className="hint">Waiting for Operations or Legal to map it to a customer.</p>)}
      {i.status === 'pending' && <Pending i={i} canAct={canAct} approval={approval} act={act} />}
      {['converted', 'linked'].includes(i.status) && <div className="banner green"><div>{i.status === 'converted' ? 'Case ' : 'Added to case '}<Link to={`/cases/${i.caseId}`}>{i.doneCaseNo}</Link>. {i.submittedBy ? `Checked by ${i.submittedBy}${i.approvedBy && i.approvedBy !== i.submittedBy ? `, approved by ${i.approvedBy}` : ''}, ${ago(i.approvedAt || i.handledAt)}.` : `By ${i.handledBy}, ${ago(i.handledAt)}.`}</div></div>}
      {i.status === 'ignored' && <div className="banner"><div>Ignored by {i.handledBy}, {ago(i.handledAt)}{i.note ? `: ${i.note}` : '.'}</div>{canAct && <button className="btn ghost sm" onClick={() => act(() => api.post(`/inbox/${i.id}/restore`), 'Back in Unclaimed')}>Bring back</button>}</div>}

      {i.files.length > 0 && <><h3>Attachments</h3><ul className="flist">{i.files.map(f => <li key={f.n}><a href={`/api/inbox/${i.id}/files/${f.n}`} target="_blank" rel="noreferrer">{f.name}</a> <span className="muted">{Math.max(1, Math.round(f.size / 1024))} KB</span></li>)}</ul>
        {['new', 'pending'].includes(i.status) && <p className="hint">Added to the case when it’s applied.</p>}</>}
      <h3>Email</h3>
      <pre className="mailbody">{i.body || '(no text)'}</pre>
      {i.status === 'new' && canAct && <div className="actions" style={{ marginTop: 12 }}><button className="btn ghost" onClick={() => { const note = window.prompt('Why ignore it? (optional)', 'Not a case email'); if (note !== null) act(() => api.post(`/inbox/${i.id}/ignore`, { note }), 'Ignored'); }}>Ignore this email</button>
        <button className="btn ghost" onClick={() => act(() => api.post(`/inbox/${i.id}/reread`), 'Read again', reload)}>Read again</button></div>}
    </div>
  );
}

/** Step 1: map to a customer, choose what to do, check every detail. */
function ClaimForm({ i, approval, onDone }) {
  const toast = useToast();
  const sentBack = i.claimAction && i.reviewNote;
  const start = sentBack ? i.claim : Object.fromEntries(DETAILS.map(([k]) => [k, i.extracted?.[k] || '']));
  const [v, setV] = useState({ ...Object.fromEntries(DETAILS.map(([k]) => [k, ''])), ...start, accountAction: start.accountAction || 'Not marked yet', platform: start.platform || '' });
  const [customerId, setCustomerId] = useState(String((sentBack ? i.claimCustomerId : i.customerId) || ''));
  const [action, setAction] = useState(sentBack ? i.claimAction : i.matchCaseId ? 'link' : 'create');
  const [bankAccountId, setBank] = useState(String((sentBack ? i.claimBankAccountId : i.bankAccountId) || ''));
  const [caseId, setCaseId] = useState(String((sentBack ? i.claimCaseId : i.matchCaseId) || ''));
  const [busy, setBusy] = useState(false);
  const customers = useLoad(() => api.get('/customers'));
  const banks = useLoad(() => api.get('/banks'));
  const cases = useLoad(() => customerId ? api.get(`/cases?customer=${customerId}&pageSize=200`) : Promise.resolve({ rows: [] }), [customerId]);
  const myBanks = (banks.data || []).filter(b => String(b.customerId) === customerId);
  useEffect(() => { if (customerId && !myBanks.some(b => String(b.id) === bankAccountId)) setBank(myBanks.length === 1 ? String(myBanks[0].id) : ''); }, [customerId, banks.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const on = (k, x) => setV(s => ({ ...s, [k]: x }));
  const fromKw = i.fromKeywords || [];
  const tag = k => sentBack ? null : fromKw.includes(k) ? <span className="ftag kw">keyword</span> : i.extracted?.[k] ? <span className="ftag">found</span> : null;
  const submit = async e => {
    e.preventDefault(); setBusy(true);
    try {
      const r = await api.post(`/inbox/${i.id}/claim`, { customerId, action, bankAccountId: action === 'create' ? bankAccountId : undefined, caseId: action === 'link' ? caseId : undefined, fields: v });
      toast(r.applied ? (action === 'create' ? 'Case created' : 'Added to the case') : 'Sent for approval'); onDone();
    } catch (x) { toast(x.message); }
    setBusy(false);
  };
  const input = ([k, , type]) => type === 'date' ? <input type="date" value={v[k] || ''} onChange={e => on(k, e.target.value)} />
    : type === 'money' ? <input type="number" min="0" step="0.01" value={v[k] || ''} onChange={e => on(k, e.target.value)} />
    : type === 'action' ? <select value={v[k]} onChange={e => on(k, e.target.value)}>{ACTIONS.map(a => <option key={a} value={a}>{LIEN_LABEL[a]}</option>)}</select>
    : type === 'level' ? <select value={v[k] || ''} onChange={e => on(k, e.target.value)}><option value="">Select</option>{LEVELS.map(l => <option key={l}>{l}</option>)}</select>
    : type === 'platform' ? <select value={v[k] || ''} onChange={e => on(k, e.target.value)}><option value="">Select</option>{PLATFORMS.map(l => <option key={l}>{l}</option>)}</select>
    : <input value={v[k] || ''} onChange={e => on(k, e.target.value)} />;
  return (
    <form onSubmit={submit} className="claim">
      {sentBack && <div className="banner red"><div><b>Sent back.</b> {i.reviewNote}</div></div>}
      {!sentBack && i.matchCaseId && <div className="banner amber"><div><b>{i.matchReason}</b>: <Link to={`/cases/${i.matchCaseId}`}>{i.matchCaseNo}</Link> ({i.matchCaseStatus}). Probably a reminder or update, so “Add to an existing case” is chosen.</div></div>}
      <h3 className="step"><span>1</span>Map to a customer</h3>
      <div className="grid">
        <Field label="Customer" req><select value={customerId} onChange={e => setCustomerId(e.target.value)} required><option value="">Select the customer</option>{(customers.data || []).filter(c => c.active).map(c => <option key={c.id} value={c.id}>{c.name}{c.code ? ` (${c.code})` : ''}</option>)}</select></Field>
        <Field label="What to do"><div className="seg" role="radiogroup">{[['create', 'Create a new case'], ['link', 'Add to an existing case']].map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={action === k} className={action === k ? 'on' : ''} onClick={() => setAction(k)}>{l}</button>)}</div></Field>
        {action === 'create' ? <Field label="Bank account" req><select value={bankAccountId} onChange={e => setBank(e.target.value)} required disabled={!customerId}><option value="">{customerId ? (myBanks.length ? 'Select' : 'This customer has no bank accounts') : 'Choose the customer first'}</option>{myBanks.map(b => <option key={b.id} value={b.id}>{b.bankName}, {b.accountNumber}</option>)}</select></Field>
          : <Field label="Case" req><select value={caseId} onChange={e => setCaseId(e.target.value)} required disabled={!customerId}><option value="">{customerId ? 'Select the case' : 'Choose the customer first'}</option>{(cases.data?.rows || []).map(c => <option key={c.id} value={c.id}>{c.caseNo}, {c.status}, {inr(c.disputeAmount)}</option>)}</select></Field>}
      </div>
      {i.extracted?.accountNumber && !i.bankAccountId && <p className="hint">The email mentions account <b>{i.extracted.accountNumber}</b>, which isn’t in Bank accounts. If it belongs to this customer, ask an admin to add it first.</p>}

      <h3 className="step"><span>2</span>Check the details</h3>
      <p className="hint" style={{ marginTop: 0 }}>Compare each one with the email below and correct anything wrong. <span className="ftag kw">keyword</span> was read using your rule’s keywords; <span className="ftag">found</span> was found automatically; empty ones weren’t in the email.{action === 'link' ? ' When adding to a case, the details are recorded in its history; a lien is marked if the case doesn’t show one yet.' : ''}</p>
      <div className="grid four">{DETAILS.map(d => <Field key={d[0]} label={<>{d[1]} {tag(d[0])}</>} req={action === 'create' && d[3]}>{input(d)}</Field>)}</div>

      <div className="actions"><button className="btn" disabled={busy}>{busy ? 'Saving…' : approval ? 'Send for approval' : (action === 'create' ? 'Create the case' : 'Add to the case')}</button>
        {approval && <span className="hint">Someone else approves it, then it’s applied.</span>}</div>
    </form>
  );
}

/** Step 2: someone else checks and approves, or sends it back. */
function Pending({ i, canAct, approval, act }) {
  const c = i.claim || {};
  const norm = (k, x) => (k === 'accountAction' && x === 'Not marked yet' ? '' : String(x ?? ''));
  const changed = k => norm(k, i.extracted?.[k]) !== norm(k, c[k]);
  const rows = DETAILS.filter(([k]) => norm(k, c[k]) || norm(k, i.extracted?.[k]));
  return (
    <>
      <div className="banner brand"><div><b>Waiting for approval.</b> Checked by {i.submittedByMe ? 'you' : i.submittedBy} {ago(i.submittedAt)}.{i.submittedByMe && approval ? ' Someone else needs to approve it.' : ''}</div></div>
      <div className="found">
        <div className="fcard ok"><b>{i.claimCustomerName}</b><span>{i.claimAction === 'create' ? <>New case on {i.claimBankName}, account {i.claimAccount}</> : <>Add to case <Link to={`/cases/${i.claimCaseId}`}>{i.claimCaseNo}</Link></>}</span></div>
        <table className="tight cmp"><thead><tr><th>Detail</th><th>Checked value</th><th>In the email</th></tr></thead><tbody>
          {rows.map(([k]) => <tr key={k} className={changed(k) ? 'chg' : ''}><td>{LABEL[k]}</td><td><b>{show(k, c[k]) || <span className="muted">empty</span>}</b></td><td className="muted">{show(k, i.extracted?.[k]) ? <>{show(k, i.extracted?.[k])}{changed(k) ? ' (corrected)' : ''}</> : 'not in the email (added)'}</td></tr>)}
        </tbody></table>
      </div>
      {canAct && <div className="actions">
        {(!approval || !i.submittedByMe) && <button className="btn" onClick={() => act(() => api.post(`/inbox/${i.id}/approve`), r => i.claimAction === 'create' ? 'Approved. Case created' : 'Approved. Added to the case')}>Approve and apply</button>}
        {!i.submittedByMe && <button className="btn ghost" onClick={() => { const note = window.prompt('What needs fixing?'); if (note) act(() => api.post(`/inbox/${i.id}/send-back`, { note }), 'Sent back to Unclaimed'); }}>Send back</button>}
        {i.submittedByMe && <button className="btn ghost" onClick={() => act(() => api.post(`/inbox/${i.id}/send-back`, {}), 'Taken back to edit')}>Take back to edit</button>}
      </div>}
    </>
  );
}
