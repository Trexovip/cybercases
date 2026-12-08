import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, downloadText } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, useToast, inr, fmtD, ago, today, Stamp, StatusPill, ReleasePill, RiskPill, Field, PROOF_TYPES, RELEASE } from '../ui.jsx';
import CaseFields, { PAYLOAD_KEYS, LIEN_LABEL } from './CaseFields.jsx';

const copy = async (text, toast) => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy didn’t work. Select the text and copy it.'); } };

export default function CaseDetail() {
  const { id } = useParams();
  const { user, can, settings } = useAuth();
  const toast = useToast(); const nav = useNavigate();
  const { data: c, error, loading, reload } = useLoad(() => api.get(`/cases/${id}`), [id]);
  const banks = useLoad(() => (user.role === 'lawyer' ? Promise.resolve([]) : api.get('/banks')));
  const lawyers = useLoad(() => api.get('/lawyers'));
  const customers = useLoad(() => (can('customer.view') ? api.get('/customers') : Promise.resolve([])));
  const [edit, setEdit] = useState(null);
  const [aiText, setAiText] = useState('');
  if (loading && !c) return <Loading />;
  if (error) return <><Link to="/cases">Back to cases</Link><ErrorBox error={error} /></>;

  const act = async (fn, msg) => { try { await fn(); if (msg) toast(msg); reload(); return true; } catch (e) { toast(e.message); return false; } };
  const open = c.status === 'Open' || c.status === 'Under legal';
  const canEdit = can('case.ops') || can('case.legal');
  const mine = user.role === 'lawyer' && c.lawyerId === user.lawyer_id && open;
  const proofs = c.attachments.filter(a => a.afterSolve);
  const disputeAppr = c.approvals.find(a => a.type === 'dispute_payment' && a.status === 'Pending');
  const costAppr = c.approvals.find(a => a.type === 'cost_change' && a.status === 'Pending');
  const fee = c.approvals.find(a => a.type === 'lawyer_fee' && a.status !== 'Rejected');
  const stages = [['Registered', true], ['Lawyer assigned', !!c.lawyerId], [c.solvedByParty === 'customer' ? 'Solved by customer' : 'Solved', !open], ['Proof attached', !open && (proofs.length > 0 || c.bankRelease === 'Removed')], [c.accountAction === 'Lien' ? 'Lien removed' : c.accountAction === 'Debit freeze' ? 'Freeze removed' : 'Closed', c.status === 'Closed']];
  const nowIdx = stages.findIndex(s => !s[1]);
  const settledClaim = open && [...(c.messages || [])].reverse().find(m => m.fromCustomer && m.kind === 'settled');

  const summarise = async () => { setAiText('Thinking…'); try { setAiText((await api.post(`/ai/case-summary/${c.id}`)).text); } catch (e) { setAiText(e.message); } };
  const saveEdit = async e => {
    e.preventDefault();
    const body = Object.fromEntries(PAYLOAD_KEYS.filter(k => edit[k] !== undefined && edit[k] !== null).map(k => [k, edit[k]]));
    if (!open) delete body.status;
    if (await act(() => api.patch(`/cases/${c.id}`, body), 'Changes saved')) setEdit(null);
  };

  return (
    <>
      <Link className="no-print" to="/cases">Back to {user.role === 'lawyer' ? 'my cases' : 'cases'}</Link>
      <section className="panel" style={{ marginTop: 12 }}>
        <div className="casehead">
          <div><h2>Case <Stamp>{c.caseNo}</Stamp> <StatusPill s={c.status} /> <ReleasePill c={c} /> <RiskPill risk={c.risk} /></h2>
            <p className="hint" style={{ margin: '6px 0 0' }}>{can('customer.view') ? <Link to={`/customers/${c.customerId}`}>{c.customerName}</Link> : c.customerName}{c.customerCode ? ` (${c.customerCode})` : ''}, {c.bankName}{c.city ? ', ' + c.city : ''}.{c.lawyerName ? ` Lawyer: ${c.lawyerName}.` : ''}{c.incidentId ? ` Incident ${c.incidentId}.` : ''}</p></div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn ghost sm" onClick={summarise}>✦ Summarise with Claude</button>
            <button className="btn ghost sm" onClick={() => window.print()}>Print</button>
            {mine && <button className="btn ghost sm" onClick={() => window.confirm('Return this case to available cases?') && act(() => api.post(`/cases/${c.id}/return`), 'Case returned').then(ok => ok && nav('/cases'))}>Return to available cases</button>}
            {user.role === 'admin' && <button className="btn danger sm" onClick={() => window.confirm('Delete this case? This can’t be undone.') && api.del(`/cases/${c.id}`).then(() => { toast('Case deleted'); nav('/cases'); }, e => toast(e.message))}>Delete</button>}
          </div>
        </div>
        {aiText && <div className="ai"><b>Claude’s summary</b><div className="aiout">{aiText}</div><p className="hint" style={{ margin: '6px 0 0' }}>Based only on this case’s data. Check before acting.</p></div>}
        <div className="figs">
          <div><span>Dispute amount</span><b>{inr(c.disputeAmount)}</b></div>
          <div><span>{c.accountAction !== 'Not marked yet' ? c.accountAction : 'Held'}</span><b>{inr(c.frozenAmount)}</b></div>
          <div><span>Spent</span><b className="red">{inr(c.spent)}</b></div>
          <div><span>Age</span><b>{c.ageDays} days</b></div>
          {c.nextFollowUp && open && <div><span>Next follow-up</span><b className={c.nextFollowUp < today() ? 'red' : ''}>{fmtD(c.nextFollowUp)}</b></div>}
        </div>
        {c.risk.why.length > 0 && <p className="hint" style={{ marginTop: 10 }}>Priority because: {c.risk.why.slice(0, 4).map(w => `${w.reason} (+${w.points})`).join(', ')}</p>}
        <div className="track">{stages.map(([l, d], i) => <div key={l} className={`tk ${d ? 'done' : i === nowIdx ? 'now' : ''}`}>{l}</div>)}</div>
      </section>

      <QuickUpdates c={c} act={act} canEdit={can('case.legal')} open={open} />
      {c.escalate && <div className="banner red"><div><b>Escalate:</b> lien / freeze still not removed {c.resolvedDate ? Math.floor((Date.now() - new Date(c.resolvedDate)) / 86400000) : ''} days after solving (rule: {settings.escalationDays} days). {c.nocEmails.filter(e => /escal|nodal/i.test(e.tag)).map(e => `${e.tag}: ${e.email}`).join(', ')}</div><a className="btn sm" href="#letters">Draft escalation letter</a></div>}
      {settledClaim && <div className="banner green"><div><b>{c.customerName} says they settled this case</b> ({ago(settledClaim.at)}): “{settledClaim.text}” Check their proof below, then under Solve the case choose Solved by the customer.</div><a className="btn sm" href="#solve">Solve the case</a></div>}
      {disputeAppr && <ApprovalBanner a={disputeAppr} label="Waiting for CEO approval of the dispute payment" canDecide={can('approve.money')} act={act} />}

      <NocPanel c={c} toast={toast} />

      <div className="cols">
        <div className="panel"><h2>Documents</h2><ul className="checks">{c.checklist.map(x => <li key={x.label} className={x.done ? 'ok' : ''}><span className="ck">{x.done ? '✓' : ''}</span>{x.label}</li>)}</ul></div>
        <div className="panel"><div className="rhead"><h2>Related complaints</h2>{c.related.length > 0 && can('case.ops') && <button className="btn ghost sm" onClick={() => act(() => api.post(`/cases/${c.id}/link`), 'Complaints linked')}>Link as one incident</button>}</div>
          {c.related.length ? <table className="tight"><tbody>{c.related.map(r => <tr key={r.id}><td><Link to={`/cases/${r.id}`}><Stamp>{r.caseNo}</Stamp></Link></td><td><span className="tag">{r.why}</span></td><td><StatusPill s={r.status} /></td><td className="n">{inr(r.disputeAmount)}</td></tr>)}</tbody></table> : <p className="hint">No other complaints share this UTR or account.</p>}</div>
      </div>

      <form className="panel" onSubmit={saveEdit}>
        <div className="rhead"><h2>Case details</h2>{!edit && canEdit && <button type="button" className="btn sm" onClick={() => setEdit({ ...c, customerId: String(c.customerId || ''), bankAccountId: c.bankAccountId, lawyerId: c.lawyerId || '' })}>Edit case</button>}{edit && <span className="pill amber">Editing</span>}</div>
        {!edit && <p className="hint">{canEdit ? 'View only. Select Edit case to change these details.' : user.role === 'lawyer' ? 'Case details are managed by the operations team. Add notes and hearing dates under Updates.' : 'View only.'}</p>}
        <CaseFields v={edit || { ...c, customerId: String(c.customerId || '') }} on={(k, val) => setEdit(x => ({ ...x, [k]: val }))} customers={customers.data || []} banks={banks.data?.length ? banks.data : [{ id: c.bankAccountId, customerId: c.customerId, customerName: c.customerName, bankName: c.bankName, accountNumber: c.accountNumber }]} lawyers={lawyers.data || []} ops={!!edit && can('case.ops')} legal={!!edit && can('case.legal')} />
        {edit && <div className="actions"><button className="btn">Save changes</button><button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button></div>}
      </form>

      {user.role !== 'lawyer' && <CustomerMessages c={c} act={act} canReply={can('case.legal')} />}
      <SolvePanel settledClaim={!!settledClaim} c={c} open={open} proofs={proofs} costAppr={costAppr} fee={fee} act={act} can={can} user={user} />
      <FeePanel c={c} fee={fee} act={act} can={can} user={user} />
      <Attachments c={c} act={act} />
      <Updates c={c} act={act} open={open} />
      <Letters c={c} toast={toast} />
    </>
  );
}

function ApprovalBanner({ a, label, canDecide, act }) {
  return (
    <div className="banner amber"><div><b>{label}</b>: {inr(a.amount)}. Requested by {a.requestedBy}, {ago(a.requestedAt)}.{a.reason ? ` Reason: ${a.reason}` : ''}</div>
      {canDecide && (a.requestedByMe ? <span>You requested this, so another approver must decide it.</span> : <span style={{ display: 'flex', gap: 8 }}>
        <button className="btn sm" onClick={() => act(() => api.post(`/approvals/${a.id}/decide`, { decision: 'approve' }), 'Approved')}>Approve</button>
        <button className="btn danger sm" onClick={() => { const note = window.prompt('Reason for rejecting'); if (note) act(() => api.post(`/approvals/${a.id}/decide`, { decision: 'reject', note }), 'Rejected'); }}>Reject</button></span>)}
    </div>
  );
}

function NocPanel({ c, toast }) {
  const all = [`Case / ACK number: ${c.caseNo}`, `Bank name: ${c.bankName}`, `Account name: ${c.customerName}`, `Account number: ${c.accountNumber}`, `IFSC code: ${c.ifsc || ''}`, '', 'Send the NOC letter to:', ...c.nocEmails.map(e => `${e.tag || 'Email'}: ${e.email}`)].join('\n');
  return (
    <section className="panel"><div className="rhead"><h2>Where the police should send the NOC letter</h2><button className="btn ghost sm" onClick={() => copy(all, toast)}>Copy all details with emails</button></div>
      <div className="kv">{[['Bank name', c.bankName], ['Account name', c.customerName], ['Account number', c.accountNumber], ['IFSC code', c.ifsc]].map(([k, v]) => <div className="kvi" key={k}><span>{k}</span><b>{v || '—'}</b>{v && <button className="linkbtn" onClick={() => copy(v, toast)}>Copy</button>}</div>)}</div>
      {c.nocEmails.length ? c.nocEmails.map(e => <div className="em" key={e.email}><span className="tag">{e.tag || 'Email'}</span><b>{e.email}</b><span className="acts"><button className="linkbtn" onClick={() => copy(e.email, toast)}>Copy</button><a className="linkbtn" href={`mailto:${e.email}?subject=${encodeURIComponent(`NOC request: Case ${c.caseNo}, ${c.bankName} account ${c.accountNumber}`)}`}>Email</a></span></div>)
        : <p className="hint">No NOC emails for this bank account yet. The admin adds them under Bank accounts.</p>}
    </section>
  );
}

function CostFields({ c, byCustomer }) {
  return (
    <div className="grid">
      <Field label="Solved on" req><input name="resolvedDate" type="date" defaultValue={c.resolvedDate || today()} required /></Field>
      {byCustomer ? <Field label="Lawyer fees (₹)"><input name="lawyerFees" value="0" disabled title="No legal fees when the customer solves the case" /></Field>
        : <Field label="Lawyer fees paid (₹)"><input name="lawyerFees" type="number" min="0" step="0.01" defaultValue={c.lawyerFees || ''} /></Field>}
      <Field label={byCustomer ? 'Dispute amount we paid (₹), if any' : 'Dispute amount paid (₹)'}><input name="disputePaid" type="number" min="0" step="0.01" defaultValue={c.disputePaid || ''} /></Field>
      <Field label="Court and other expenses (₹)"><input name="otherExp" type="number" min="0" step="0.01" defaultValue={c.otherExp || ''} /></Field>
      <Field label="What the other expenses were for" wide><input name="otherExpNote" defaultValue={c.otherExpNote || ''} /></Field>
      <Field label="How the case was solved" wide><input name="settlementNote" defaultValue={c.settlementNote || ''} /></Field>
    </div>
  );
}
const readCosts = f => ({ resolvedDate: f.resolvedDate.value, lawyerFees: f.lawyerFees.value, disputePaid: f.disputePaid.value, otherExp: f.otherExp.value, otherExpNote: f.otherExpNote.value, settlementNote: f.settlementNote.value });

const Step = ({ n, done, title, children }) => <div className="step"><div className={`no${done ? ' ok' : ''}`}>{done ? '✓' : n}</div><div className="body"><h3>{title}</h3>{children}</div></div>;

function SolvePanel({ c, open, proofs, costAppr, fee, act, can, user, settledClaim }) {
  const { settings } = useAuth();
  const [change, setChange] = useState(false);
  const canDo = can('case.solve');
  const [by, setBy] = useState(settledClaim ? 'customer' : 'company');
  const solve = e => { e.preventDefault(); const x = { ...readCosts(e.target), solvedBy: by }; if (by === 'customer') x.lawyerFees = 0; else if (fee && !Number(x.lawyerFees)) x.lawyerFees = fee.amount;
    if (!Number(x.lawyerFees) && !Number(x.disputePaid) && !Number(x.otherExp) && !window.confirm('No costs entered. Mark solved with zero cost?')) return;
    act(() => api.post(`/cases/${c.id}/solve`, x), 'Saved. Attach the proof next.'); };
  const request = e => { e.preventDefault(); act(() => api.post(`/cases/${c.id}/cost-change`, { ...readCosts(e.target), reason: e.target.reason.value }), 'Change sent for approval').then(ok => ok && setChange(false)); };
  const release = e => { e.preventDefault(); const f = e.target; act(() => api.post(`/cases/${c.id}/release`, { bankRelease: f.bankRelease.value, releaseDate: f.releaseDate.value, releaseNote: f.releaseNote.value }), 'Bank status updated'); };
  const upload = async e => { const files = [...e.target.files]; e.target.value = ''; if (!files.length) return; const fd = new FormData(); fd.append('label', document.getElementById('solveLabel').value); files.forEach(f => fd.append('files', f)); act(() => api.upload(`/cases/${c.id}/attachments`, fd), 'Proof attached'); };
  return (
    <section className="panel" id="solve"><h2>Solve the case</h2><p className="hint">Mark the case solved with what it cost, attach the proof, then record whether the bank removed the hold. The case closes when it’s removed.</p>
      <Step n={1} done={!open} title="Mark solved and enter costs">
        {open ? (canDo ? <form onSubmit={solve}>
          <div className="seg" role="radiogroup" aria-label="Who solved the case" style={{ marginBottom: 12 }}>
            <button type="button" role="radio" aria-checked={by === 'company'} className={by === 'company' ? 'on' : ''} onClick={() => setBy('company')}>Solved by us</button>
            <button type="button" role="radio" aria-checked={by === 'customer'} className={by === 'customer' ? 'on' : ''} onClick={() => setBy('customer')}>Solved by the customer</button></div>
          {by === 'customer' && <p className="hint">The customer settled with the complainant themselves. No legal fees are recorded; enter only what we paid, if anything.</p>}
          <CostFields key={by} c={{ lawyerFees: fee?.amount }} byCustomer={by === 'customer'} /><p className="hint" style={{ marginTop: 8 }}>Dispute payments above {inr(settings.approvalLimit)} need CEO approval.</p><button className="btn">Mark case solved</button></form> : <p className="hint">Not solved yet.</p>) : (
          <>
            <p>{c.solvedByParty === 'customer' ? <><span className="pill brand">Solved by the customer</span> on </> : 'Solved on '}<b>{fmtD(c.resolvedDate)}</b>.{c.settlementNote ? ' ' + c.settlementNote.replace(/\.?\s*$/, '.') : ''}{c.solvedByParty === 'customer' ? ' No legal fees.' : ''}</p>
            <table className="tight" style={{ maxWidth: 420 }}><tbody><tr><td>Lawyer fees</td><td className="n">{inr(c.lawyerFees)}</td></tr><tr><td>Dispute paid</td><td className="n">{inr(c.disputePaid)}</td></tr><tr><td>Other expenses</td><td className="n">{inr(c.otherExp)}</td></tr><tr><td><b>Total spent</b></td><td className="n red"><b>{inr(c.spent)}</b></td></tr></tbody></table>
            {costAppr && <ApprovalBanner a={costAppr} label="Change to amounts waiting for approval" canDecide={can('approve.money')} act={act} />}
            {costAppr && <table className="tight" style={{ maxWidth: 520 }}><thead><tr><th /><th className="n">Now</th><th className="n">Requested</th></tr></thead><tbody>{['lawyerFees', 'disputePaid', 'otherExp'].map(k => <tr key={k}><td>{{ lawyerFees: 'Lawyer fees', disputePaid: 'Dispute paid', otherExp: 'Other expenses' }[k]}</td><td className="n">{inr(costAppr.payload.old[k])}</td><td className="n"><b>{inr(costAppr.payload.new[k])}</b></td></tr>)}</tbody></table>}
            {canDo && !costAppr && !change && <div className="actions"><button className="btn ghost sm" onClick={() => setChange(true)}>Request a change to amounts</button>{user.role === 'admin' && <button className="btn danger sm" onClick={() => window.confirm('Reopen this case?') && act(() => api.post(`/cases/${c.id}/reopen`), 'Case reopened')}>Reopen case</button>}</div>}
            {change && <form onSubmit={request} style={{ marginTop: 12 }}><div className="note">Changes to amounts after a case is solved go to the CEO or an admin for approval.</div><CostFields c={c} byCustomer={c.solvedByParty === 'customer'} /><Field label="Reason for the change" req><input name="reason" required /></Field><div className="actions"><button className="btn">Send change for approval</button><button type="button" className="btn ghost" onClick={() => setChange(false)}>Cancel</button></div></form>}
          </>)}
      </Step>
      <Step n={2} done={!open && proofs.length > 0} title="Attach proof">
        {open ? <p className="hint">After the case is marked solved, attach the settlement proof here.</p> : <>
          {proofs.length ? <p>{proofs.length} proof file{proofs.length > 1 ? 's' : ''} attached since solving: {proofs.map(p => p.label).join(', ')}.</p> : <p className="hint">No proof attached since the case was solved.</p>}
          <div className="uploader"><select id="solveLabel" aria-label="Proof type">{['Settlement / payment proof', 'Lien or freeze removal letter', 'Lawyer invoice', 'Court order', 'Other'].map(t => <option key={t}>{t}</option>)}</select><input type="file" multiple accept=".png,.jpg,.jpeg,.webp,.pdf,.txt" onChange={upload} aria-label="Choose proof files" /></div></>}
      </Step>
      <Step n={3} done={c.status === 'Closed'} title="Bank lien / freeze removal">
        {open ? <p className="hint">Recorded after the case is solved and proof is attached.</p> : (!proofs.length && !c.bankRelease?.match(/Removed|NA/)) ? <p className="hint">Attach the proof first.</p> : <>
          {c.bankRelease && <p>Current status: <ReleasePill c={c} />{c.releaseDate ? ` on ${fmtD(c.releaseDate)}` : ''} {c.releaseNote}</p>}
          {canDo && <form className="grid" onSubmit={release}>
            <Field label="Lien / freeze status"><select name="bankRelease" defaultValue={c.bankRelease || 'Pending'}>{Object.entries(RELEASE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Removed on"><input name="releaseDate" type="date" defaultValue={c.releaseDate || ''} /></Field>
            <Field label="Note" wide><input name="releaseNote" defaultValue={c.releaseNote || ''} /></Field>
            <div><button className="btn">Update bank status</button></div></form>}</>}
      </Step>
    </section>
  );
}

function FeePanel({ c, fee, act, can, user }) {
  if (!c.lawyerId) return null;
  const mine = user.role === 'lawyer' && c.lawyerId === user.lawyer_id;
  const propose = e => { e.preventDefault(); act(() => api.post(`/cases/${c.id}/fee`, { amount: e.target.amount.value, note: e.target.note.value }), mine ? 'Fee sent for approval' : 'Fee recorded'); };
  return (
    <section className="panel"><h2>Lawyer fee: {c.lawyerName}</h2>
      {fee ? <p><b>{inr(fee.amount)}</b> <span className={`pill ${fee.status === 'Pending' ? 'amber' : fee.status === 'Paid' ? 'green' : 'brand'}`}>{fee.status === 'Pending' ? 'Waiting for approval' : fee.status === 'Approved' ? 'Approved, unpaid' : 'Paid'}</span> {fee.payload?.note} {fee.paidDate && `Paid on ${fmtD(fee.paidDate)}.`}</p>
        : (mine || can('approve.fee')) ? <form className="bar" onSubmit={propose}><Field label="Fee (₹)"><input name="amount" type="number" min="1" required /></Field><Field label="Note"><input name="note" /></Field><button className="btn" style={{ alignSelf: 'flex-end' }}>{mine ? 'Propose fee' : 'Record agreed fee'}</button></form> : <p className="hint">The lawyer hasn’t proposed a fee yet.</p>}
      {fee?.status === 'Pending' && can('approve.fee') && !fee.requestedByMe && <div className="actions">
        <button className="btn sm" onClick={() => act(() => api.post(`/approvals/${fee.id}/decide`, { decision: 'approve' }), 'Fee approved')}>Approve fee</button>
        <button className="btn danger sm" onClick={() => { const note = window.prompt('Reason for rejecting'); if (note) act(() => api.post(`/approvals/${fee.id}/decide`, { decision: 'reject', note }), 'Fee rejected'); }}>Reject</button></div>}
      {fee?.status === 'Approved' && can('approve.fee') && <div className="actions"><button className="btn sm" onClick={() => { const d = window.prompt('Paid on (YYYY-MM-DD)', today()); if (d) act(() => api.post(`/approvals/${fee.id}/paid`, { paidDate: d }), 'Marked as paid'); }}>Mark as paid</button></div>}
    </section>
  );
}

function Attachments({ c, act }) {
  const { can } = useAuth(); const canShare = can('case.legal');
  const [label, setLabel] = useState(PROOF_TYPES[0]);
  const upload = e => { const files = [...e.target.files]; e.target.value = ''; if (!files.length) return; const fd = new FormData(); fd.append('label', label); files.forEach(f => fd.append('files', f)); act(() => api.upload(`/cases/${c.id}/attachments`, fd), 'File attached'); };
  return (
    <section className="panel"><h2>Proof and attachments</h2><p className="hint">Photos, PDFs and text files up to 20 MB each. Tick “Customer can see” to share a file in the customer’s portal.</p>
      <div className="atts">{c.attachments.map(a => (
        <div className="att" key={a.id}><a className="thumb" href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer">{a.mime.startsWith('image/') ? <img src={`/api/attachments/${a.id}`} alt="" loading="lazy" /> : a.mime === 'application/pdf' ? 'PDF' : 'TXT'}</a>
          <div className="ainfo"><b title={a.name}>{a.name}</b><span className="muted">{a.label}</span><br /><span className="muted">{a.by}, {ago(a.at)}</span>
            {a.fromCustomer ? <div><span className="tag">From the customer</span></div> : canShare ? <div><label className="sharetog"><input type="checkbox" checked={a.shared} onChange={e => act(() => api.patch(`/attachments/${a.id}`, { shared: e.target.checked }), e.target.checked ? 'Shared with the customer' : 'No longer shared')} /> Customer can see</label></div> : a.shared ? <div><span className="tag">Shared with customer</span></div> : null}
            {a.mine && <div><button className="linkbtn" style={{ color: 'var(--red)' }} onClick={() => window.confirm('Remove this file?') && act(() => api.del(`/attachments/${a.id}`), 'File removed')}>Remove</button></div>}</div></div>))}</div>
      <div className="uploader"><select value={label} onChange={e => setLabel(e.target.value)} aria-label="Proof type">{PROOF_TYPES.map(t => <option key={t}>{t}</option>)}</select><input type="file" multiple accept=".png,.jpg,.jpeg,.webp,.gif,.pdf,.txt,.csv" onChange={upload} aria-label="Choose files" /></div>
    </section>
  );
}

function Updates({ c, act, open }) {
  const add = e => { e.preventDefault(); const f = e.target; act(() => api.post(`/cases/${c.id}/notes`, { text: f.text.value, followUp: f.followUp?.value || '' }), 'Update added').then(ok => ok && f.reset()); };
  return (
    <section className="panel"><h2>Updates and history</h2><p className="hint">Type @username to notify someone.</p>
      <form className="bar" onSubmit={add}><input className="grow" name="text" maxLength={1000} placeholder="For example: Called SI, asked for release letter" aria-label="Update" />{open && <Field label="Next follow-up"><input name="followUp" type="date" /></Field>}<button className="btn" style={{ alignSelf: 'flex-end' }}>Add update</button></form>
      <ul className="tl">{c.history.map(h => <li key={h.id} className={h.type === 'note' ? 'note' : ''}>{h.text}<small>{h.by || 'System'}, {ago(h.at)}</small></li>)}</ul>
    </section>
  );
}

function Letters({ c, toast }) {
  const { user } = useAuth();
  const [type, setType] = useState(c.escalate ? 'escalation' : c.status === 'Solved' ? 'police_noc' : 'notice_reply');
  const [text, setText] = useState('');
  const [send, setSend] = useState(false);
  const emails = useLoad(() => api.get(`/cases/${c.id}/emails`), [c.id]);
  const load = async () => { try { setText((await api.get(`/cases/${c.id}/letters/${type}`)).text); setSend(false); } catch (e) { toast(e.message); } };
  const toBank = ['bank_release', 'escalation'].includes(type);
  const options = [...c.nocEmails.map(e => ({ email: e.email, label: `${e.tag || 'Bank'}: ${e.email}`, def: toBank && (type !== 'escalation' || /escal|nodal/i.test(e.tag)) })),
    ...(c.officerEmail ? [{ email: c.officerEmail, label: `Officer: ${c.officerEmail}`, def: !toBank }] : [])];
  const submit = async e => {
    e.preventDefault(); const f = e.target;
    const to = [...f.querySelectorAll('input[name=to]:checked')].map(x => x.value).concat(f.extra.value.split(/[,\s;]+/).filter(Boolean));
    try { await api.post(`/cases/${c.id}/email`, { to, subject: f.subject.value, text, ccMe: f.ccMe.checked }); toast('Email sent'); setSend(false); emails.reload(); }
    catch (x) { toast(x.message); }
  };
  const subject = `${c.letters[type]}: Case ${c.caseNo}, ${c.bankName} account ${c.accountNumber}`;
  return (
    <section className="panel" id="letters"><h2>Letters and email</h2><p className="hint">Drafts are filled from this case. Edit, then copy, download, or send by email.</p>
      <div className="bar"><select value={type} onChange={e => setType(e.target.value)} style={{ width: 'auto' }}>{Object.entries(c.letters).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select><button className="btn" onClick={load}>Draft letter</button></div>
      {text && <><textarea value={text} onChange={e => setText(e.target.value)} style={{ minHeight: 320 }} />
        <div className="actions">
          <button className="btn ghost sm" onClick={() => copy(text, toast)}>Copy</button>
          <button className="btn ghost sm" onClick={() => downloadText(`${type}-${c.caseNo}.doc`, `<html><body style="font-family:Calibri,Arial"><div style="white-space:pre-wrap">${text.replace(/[&<>]/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[s]))}</div></body></html>`, 'application/msword')}>Download Word file</button>
          {emails.data?.enabled && <button className="btn sm" onClick={() => setSend(v => !v)}>Send by email</button>}
        </div></>}
      {send && <form onSubmit={submit} className="ai" style={{ marginTop: 14 }}>
        <b>Send this letter</b>
        <div className="recips">{options.map(o => <label key={o.email}><input type="checkbox" name="to" value={o.email} defaultChecked={o.def} />{o.label}</label>)}</div>
        {!options.length && <p className="hint">No bank NOC emails or officer email on this case. Add recipients below.</p>}
        <Field label="Other recipients (comma separated)"><input name="extra" placeholder="name@example.com" /></Field>
        <Field label="Subject"><input name="subject" defaultValue={subject} required /></Field>
        <label className="toggle"><input type="checkbox" name="ccMe" defaultChecked={!!user.email} disabled={!user.email} /> Send me a copy{user.email ? ` (${user.email})` : ' (no email on your login)'}</label>
        <div className="actions"><button className="btn">Send email</button><button type="button" className="btn ghost" onClick={() => setSend(false)}>Cancel</button></div>
      </form>}
      {emails.data && !emails.data.enabled && <p className="hint" style={{ marginTop: 10 }}>Sending email isn’t set up on the server. Copy the letter or download it instead.</p>}
      {emails.data?.log.length > 0 && <><h3>Emails sent from this case</h3><table className="tight"><tbody>{emails.data.log.map(m => <tr key={m.id}><td>{fmtD(m.at)}</td><td style={{ whiteSpace: 'normal' }}>{m.subject}</td><td style={{ whiteSpace: 'normal' }} className="muted">{m.to}</td><td>{m.status === 'sent' ? <span className="pill green">Sent</span> : <span className="pill red">Failed</span>}</td><td className="muted">{m.by}</td></tr>)}</tbody></table></>}
    </section>
  );
}

/** Two quick Yes/No updates that don't need the Edit case button. Every change is logged in the case history. */
function QuickUpdates({ c, act, canEdit, open }) {
  const [lien, setLien] = useState(null);       // null = not editing
  const [rep, setRep] = useState(null);
  const saveLien = e => { e.preventDefault(); const f = e.target;
    const body = lien === 'no' ? { lienMarked: false } : { lienMarked: true, lienType: f.lienType.value, frozenAmount: f.frozenAmount.value, actionDate: f.actionDate.value };
    act(() => api.post(`/cases/${c.id}/flags`, body), 'Lien status updated').then(ok => ok && setLien(null)); };
  const saveRep = e => { e.preventDefault(); act(() => api.post(`/cases/${c.id}/flags`, { reportedToCustomer: rep === 'yes', reportedAt: e.target.reportedAt?.value || '' }), 'Updated').then(ok => ok && setRep(null)); };
  const YesNo = ({ value, on, label }) => <div className="seg" role="radiogroup" aria-label={label}>
    <button type="button" role="radio" aria-checked={value === 'yes'} className={value === 'yes' ? 'on' : ''} onClick={() => on('yes')}>Yes</button>
    <button type="button" role="radio" aria-checked={value === 'no'} className={value === 'no' ? 'on' : ''} onClick={() => on('no')}>No</button></div>;
  return (
    <section className="panel quick">
      <div className="qrow">
        <div className="qlabel"><b>Lien marked on the account?</b>
          <span>{c.lienMarked ? <><span className="pill red">Yes</span> {LIEN_LABEL[c.accountAction].replace('Yes, ', '')}{Number(c.frozenAmount) ? `, ${inr(c.frozenAmount)}` : ''}{c.actionDate ? `, since ${fmtD(c.actionDate)}` : ''}</> : <span className="pill">No</span>}</span></div>
        {canEdit && open && lien === null && <button className="btn ghost sm" onClick={() => setLien(c.lienMarked ? 'yes' : 'no')}>Update</button>}
        {canEdit && !open && <span className="hint" style={{ margin: 0 }}>Solved: record removal under Solve the case.</span>}
        {lien !== null && <form className="qform" onSubmit={saveLien}>
          <YesNo value={lien} on={setLien} label="Lien marked" />
          {lien === 'yes' && <><select name="lienType" defaultValue={c.accountAction === 'Debit freeze' ? 'Debit freeze' : 'Lien'} aria-label="Type"><option>Lien</option><option>Debit freeze</option></select>
            <input name="frozenAmount" type="number" min="0" step="0.01" defaultValue={c.frozenAmount || c.disputeAmount} aria-label="Amount held (₹)" placeholder="Amount held (₹)" />
            <input name="actionDate" type="date" defaultValue={c.actionDate || today()} aria-label="Marked on" /></>}
          <button className="btn sm">Save</button><button type="button" className="linkbtn" onClick={() => setLien(null)}>Cancel</button></form>}
      </div>
      <div className="qrow">
        <div className="qlabel"><b>Reported to customer?</b>
          <span>{c.reportedToCustomer ? <><span className="pill green">Yes</span>{c.reportedAt ? ` on ${fmtD(c.reportedAt)}` : ''}</> : <span className="pill amber">No</span>}</span>
          {c.portal && <span className="muted portalnote">{!c.portal.logins ? 'Customer has no portal login.' : !c.portal.visible ? 'Hidden from the customer’s portal until marked reported.' : c.portal.seenAt ? `Customer opened it in their portal ${ago(c.portal.seenAt)}.` : 'Visible in the customer’s portal, not opened yet.'}</span>}</div>
        {canEdit && rep === null && <button className="btn ghost sm" onClick={() => setRep(c.reportedToCustomer ? 'no' : 'yes')}>{c.reportedToCustomer ? 'Update' : 'Mark as reported'}</button>}
        {rep !== null && <form className="qform" onSubmit={saveRep}>
          <YesNo value={rep} on={setRep} label="Reported to customer" />
          {rep === 'yes' && <input name="reportedAt" type="date" defaultValue={c.reportedAt || today()} max={today()} aria-label="Reported on" />}
          <button className="btn sm">Save</button><button type="button" className="linkbtn" onClick={() => setRep(null)}>Cancel</button></form>}
      </div>
    </section>
  );
}

function CustomerMessages({ c, act, canReply }) {
  const msgs = c.messages || [];
  const send = e => { e.preventDefault(); const f = e.target; act(() => api.post(`/cases/${c.id}/messages`, { text: f.text.value }), 'Message sent to the customer').then(ok => ok && f.reset()); };
  const blocked = !c.portal?.visible;
  return (
    <section className="panel"><h2>Messages with the customer</h2>
      <p className="hint">{!c.portal?.logins ? `${c.customerName} has no portal login yet. An admin can create one under Staff & settings. Messages you send will be waiting when they sign in.` : `${c.customerName} reads and replies to these in their portal. They don’t see internal notes or history.`}</p>
      {msgs.length ? <ul className="thread">{msgs.map(m => <li key={m.id} className={m.fromCustomer ? 'them' : 'us'}>
        {m.kind === 'settled' && <span className="pill green">Says the case is settled</span>} {m.text}<small>{m.by}, {ago(m.at)}{!m.fromCustomer ? (m.readAt ? ', read by the customer' : ', not read yet') : ''}</small></li>)}</ul>
        : <p className="hint">No messages yet.</p>}
      {canReply && (blocked ? <p className="hint">Mark the case as reported to the customer to message them about it.</p>
        : <form className="bar" onSubmit={send}><input className="grow" name="text" maxLength={3000} required minLength={2} placeholder="Write to the customer" aria-label="Message to the customer" /><button className="btn">Send</button></form>)}
    </section>
  );
}
