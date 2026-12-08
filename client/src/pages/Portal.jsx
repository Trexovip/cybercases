/* Customer portal: what a customer sees when they sign in. Uses only /api/portal/*. */
import { useState } from 'react';
import { Routes, Route, Navigate, NavLink, Link, useParams, useNavigate } from 'react-router-dom';
import { api, downloadText } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, Field, Stat, Stamp, Empty, useToast, inr, fmtD, ago, today, escHtml } from '../ui.jsx';
import Account from './Account.jsx';

const STAGE_TONE = { Open: 'amber', 'Under legal': 'brand', Solved: 'green', Closed: '' };
const num = n => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export default function Portal() {
  const { user, settings, logout } = useAuth();
  return (
    <div className="portal">
      <header className="portal-top">
        <div className="seal" aria-hidden="true">CC</div>
        <h1>{settings.companyName} customer portal<small>{user.customer?.name}{user.customer?.code ? ` (${user.customer.code})` : ''}</small></h1>
        {settings.demoMode && <span className="demobanner" title="Sample data. It resets when the demo is reloaded.">Demo data</span>}
        <nav aria-label="Portal">
          <NavLink to="/" end>My cases</NavLink>
          <NavLink to="/payments">Balance and payments</NavLink>
          <NavLink to="/account">Alerts and password</NavLink>
          <button onClick={logout}>Log out</button>
        </nav>
      </header>
      <main className="portal-main">
        <Routes>
          <Route index element={<Home />} />
          <Route path="cases/:id" element={<PortalCase />} />
          <Route path="payments" element={<Payments />} />
          <Route path="account" element={<><AlertPrefs /><Account /></>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
  );
}

function Home() {
  const { user } = useAuth(); const nav = useNavigate();
  const { data, error, loading } = useLoad(() => api.get('/portal/summary'));
  const [show, setShow] = useState('all');
  const [q, setQ] = useState('');
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const t = data.totals;
  const term = q.trim().toLowerCase();
  const rows = data.cases.filter(c => (show === 'all' || (show === 'open' ? c.open : !c.open)) && (!term || [c.caseNo, c.utr, c.bankName].some(v => String(v || '').toLowerCase().includes(term))));
  return (
    <>
      <div className="portal-hello">
        <div><h2>Hello {user.name.split(' ')[0]}</h2><p>Cyber complaints on your accounts, what we’re doing about them, and what has been paid.</p></div>
        <Link className="btn ghost" to="/payments">Tell us about a payment</Link>
      </div>
      {t.unread > 0 && <div className="banner amber"><div><b>{t.unread} new {t.unread === 1 ? 'reply' : 'replies'} from our team.</b> Open the case marked with a red number to read {t.unread === 1 ? 'it' : 'them'}.</div></div>}
      <div className="kpis">
        <Stat value={t.cases} label={`Cases (${t.open} open)`} />
        <Stat value={inr(t.disputed)} label="Total disputed" />
        <Stat tone="due" value={inr(t.held)} label="Held on your accounts now" />
        <Stat tone="spent" value={inr(t.paid)} label="We paid to settle" />
        <Stat tone="rec" value={inr(t.recovered)} label="You have paid back" />
        <Stat tone="due" value={inr(Math.max(0, t.balance))} label="Balance to pay" />
      </div>
      <div className="panel">
        <div className="rhead"><h2>Your cases</h2>
          <div className="bar" style={{ margin: 0 }}>
            <div className="seg" role="radiogroup" aria-label="Show">{[['all', 'All'], ['open', 'Open'], ['done', 'Solved and closed']].map(([k, l]) => <button key={k} type="button" role="radio" aria-checked={show === k} className={show === k ? 'on' : ''} onClick={() => setShow(k)}>{l}</button>)}</div>
            <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Case no., UTR or bank" aria-label="Search your cases" style={{ maxWidth: 240 }} />
          </div></div>
        {rows.length ? <div className="tablewrap" style={{ boxShadow: 'none' }}><table className="tight"><thead><tr><th>Case / ACK</th><th>Bank account</th><th className="n">Disputed</th><th>Hold on account</th><th>Where it stands</th><th className="n">Our costs</th><th></th></tr></thead><tbody>
          {rows.map(c => <tr key={c.id} className="click" onClick={() => nav(`/cases/${c.id}`)}>
            <td><Link to={`/cases/${c.id}`} onClick={e => e.stopPropagation()}><Stamp>{c.caseNo}</Stamp></Link><br /><span className="muted">{fmtD(c.caseDate)}</span></td>
            <td>{c.bankName}<br /><span className="muted">{c.accountNumber}</span></td>
            <td className="n">{inr(c.disputeAmount)}</td>
            <td>{c.lienMarked ? <><span className="pill red">{c.lienType}</span><br /><span className="muted">{inr(c.frozenAmount)}</span></> : <span className="pill">None</span>}</td>
            <td><span className={`pill ${STAGE_TONE[c.status]}`}>{c.stage}</span>{c.solvedBy === 'customer' && <><br /><span className="muted">Settled by you</span></>}{c.bankRelease === 'Pending' && <><br /><span className="muted">Bank still to remove the hold</span></>}</td>
            <td className="n">{c.costs.total ? inr(c.costs.total) : <span className="muted">—</span>}</td>
            <td>{c.unread > 0 && <span className="unread" title={`${c.unread} new ${c.unread === 1 ? 'reply' : 'replies'}`}>{c.unread}</span>}</td></tr>)}
        </tbody></table></div> : <Empty>{data.cases.length ? 'No cases match.' : 'There are no cases on your accounts.'}</Empty>}
      </div>
    </>
  );
}

function PortalCase() {
  const { id } = useParams(); const toast = useToast(); const { settings } = useAuth();
  const { data: c, error, loading, reload } = useLoad(() => api.get(`/portal/cases/${id}`), [id]);
  const [settle, setSettle] = useState(false);
  const [label, setLabel] = useState('Settlement / payment proof');
  if (loading && !c) return <Loading />;
  if (error) return <><Link to="/">Back to my cases</Link><ErrorBox error={error} /></>;
  const act = async (fn, msg) => { try { await fn(); toast(msg); reload(); return true; } catch (e) { toast(e.message); return false; } };
  const send = e => { e.preventDefault(); const f = e.target; act(() => api.post(`/portal/cases/${c.id}/messages`, { text: f.text.value, kind: settle ? 'settled' : 'message' }), settle ? 'Sent. Our team will check and update the case.' : 'Message sent').then(ok => { if (ok) { f.reset(); setSettle(false); } }); };
  const upload = e => { const files = [...e.target.files]; e.target.value = ''; if (!files.length) return; const fd = new FormData(); fd.append('label', label); files.forEach(f => fd.append('files', f)); act(() => api.upload(`/portal/cases/${c.id}/files`, fd), 'File uploaded'); };
  const holdWord = c.lienType === 'Debit freeze' ? 'Freeze' : 'Lien';
  const stages = [['Registered', true], ['With our legal team', c.status !== 'Open'], [c.solvedBy === 'customer' ? 'Settled by you' : 'Solved', !c.open], [c.lienMarked ? `${holdWord} removed` : 'Closed', c.status === 'Closed']];
  const nowIdx = stages.findIndex(s => !s[1]);
  const kv = [['Case date', fmtD(c.caseDate)], ['Platform', c.platform], ['Location', [c.city, c.state].filter(Boolean).join(', ')], ['Police station', c.policeStation], ['Investigating officer', c.officerName],
    ['Officer phone', c.officerPhone], ['Officer email', c.officerEmail], ['UTR', c.utr], ['Transaction date', fmtD(c.txnDate)], ['Transaction amount', c.txnAmount ? inr(c.txnAmount) : '']].filter(([, v]) => v);
  return (
    <>
      <Link to="/">Back to my cases</Link>
      <section className="panel" style={{ marginTop: 12 }}>
        <h2>Case <Stamp>{c.caseNo}</Stamp> <span className={`pill ${STAGE_TONE[c.status]}`}>{c.stage}</span></h2>
        <div className="figs">
          <div><span>Dispute amount</span><b>{inr(c.disputeAmount)}</b></div>
          <div><span>{c.lienMarked ? `${c.lienType} on your account` : 'Hold on your account'}</span><b className={c.lienMarked && (c.open || c.bankRelease === 'Pending') ? 'red' : ''}>{c.lienMarked ? inr(c.frozenAmount) : 'None'}</b></div>
          <div><span>{c.open ? 'Open for' : 'Took'}</span><b>{c.ageDays} days</b></div>
          {c.costs.total > 0 && <div><span>Our costs on this case</span><b>{inr(c.costs.total)}</b></div>}
        </div>
        <div className="track">{stages.map(([l, d], i) => <div key={l} className={`tk ${d ? 'done' : i === nowIdx ? 'now' : ''}`}>{l}</div>)}</div>
      </section>

      <div className="cols">
        <section className="panel"><h2>Complaint</h2><dl className="pkv">{kv.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></section>
        <section className="panel"><h2>Your bank account</h2>
          <dl className="pkv">
            <div><dt>Bank</dt><dd>{c.bankName}</dd></div><div><dt>Account number</dt><dd>{c.accountNumber}</dd></div>{c.ifsc && <div><dt>IFSC</dt><dd>{c.ifsc}</dd></div>}
            <div><dt>Lien or freeze marked?</dt><dd>{c.lienMarked ? `Yes, ${c.lienType.toLowerCase()} of ${inr(c.frozenAmount)}${c.actionDate ? ` since ${fmtD(c.actionDate)}` : ''}` : 'No'}</dd></div>
            {c.bankReleaseLabel && <div><dt>Bank</dt><dd>{c.bankReleaseLabel}{c.releaseDate ? ` on ${fmtD(c.releaseDate)}` : ''}</dd></div>}
          </dl>
          {!c.open && <><h3>Outcome</h3><p className="hint" style={{ marginTop: 0 }}>{c.solvedBy === 'customer' ? `Settled by you${c.resolvedDate ? ' on ' + fmtD(c.resolvedDate) : ''}. No legal fees.` : `Solved by our team${c.resolvedDate ? ' on ' + fmtD(c.resolvedDate) : ''}.`}{c.settlementNote ? ` ${c.settlementNote}` : ''}</p>
            {c.costs.total > 0 && <table className="tight"><tbody><tr><td>Paid to settle the dispute</td><td className="n">{inr(c.costs.disputePaid)}</td></tr><tr><td>Lawyer fees</td><td className="n">{inr(c.costs.lawyerFees)}</td></tr><tr><td>Court and other expenses</td><td className="n">{inr(c.costs.other)}</td></tr><tr><td><b>Total, added to your balance</b></td><td className="n"><b>{inr(c.costs.total)}</b></td></tr></tbody></table>}</>}
        </section>
      </div>

      <section className="panel"><h2>Messages with {settings.companyName}</h2>
        {c.messages.length ? <ul className="thread">{c.messages.map(m => <li key={m.id} className={m.fromCustomer ? 'us' : 'them'}>{m.kind === 'settled' && <span className="pill green">Settled</span>} {m.text}<small>{m.fromCustomer ? 'You' : m.by}, {ago(m.at)}</small></li>)}</ul>
          : <p className="hint">No messages yet. Ask us anything about this case.</p>}
        <form onSubmit={send}>
          {settle && <p className="hint">Tell us how you settled it: who you paid, how much, and the refund reference. Upload the proof below. Our team checks it with the police and the bank, then marks the case solved.</p>}
          <div className="bar"><input className="grow" name="text" required minLength={2} maxLength={3000} placeholder={settle ? 'For example: refunded ₹48,000 to the complainant, UTR 1234…' : 'Write a message'} aria-label="Message" />
            <button className="btn">{settle ? 'Send to our team' : 'Send'}</button>
            {c.open && <button type="button" className="btn ghost" onClick={() => setSettle(v => !v)}>{settle ? 'Cancel' : 'I have settled this case'}</button>}</div>
        </form>
      </section>

      <section className="panel"><h2>Documents</h2><p className="hint">Papers we have shared with you, and files you uploaded. Photos, PDFs and text files up to 20 MB each.</p>
        {c.files.length ? <table className="tight"><tbody>{c.files.map(f => <tr key={f.id}><td><a href={`/api/portal/files/${f.id}`} target="_blank" rel="noreferrer">{f.name}</a></td><td>{f.label}</td><td className="muted">{f.mine ? 'You uploaded' : 'Shared by us'}, {ago(f.at)}</td><td><a href={`/api/portal/files/${f.id}?download=1`}>Download</a></td></tr>)}</tbody></table> : <p className="hint">No documents yet.</p>}
        <div className="uploader"><select value={label} onChange={e => setLabel(e.target.value)} aria-label="Document type">{c.labels.map(l => <option key={l}>{l}</option>)}</select><input type="file" multiple accept=".png,.jpg,.jpeg,.webp,.gif,.pdf,.txt,.csv" onChange={upload} aria-label="Upload files" /></div>
      </section>
    </>
  );
}

function Payments() {
  const { user, settings } = useAuth(); const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => api.get('/portal/summary'));
  const [mode, setMode] = useState('USDT');
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const t = data.totals;
  const costly = data.cases.filter(c => c.costs.total > 0);
  const report = async e => { e.preventDefault(); const f = e.target;
    try { await api.post('/portal/payments', { amount: f.amount.value, mode, paidOn: f.paidOn.value, reference: f.reference.value, text: f.text.value }); f.reset(); toast('Thanks. We’ll check it and update your balance.'); reload(); } catch (x) { toast(x.message); } };
  const cu = user.customer || {};
  const statement = () => downloadText(`statement-${(cu.name || 'account').replace(/\W+/g, '-')}.doc`, `<html><body style="font-family:Calibri,Arial"><h2>Statement of account: ${escHtml(cu.name)}${cu.code ? ' (' + escHtml(cu.code) + ')' : ''}</h2><p>${escHtml(settings.companyName)}. Date: ${fmtD(today())}</p>
    <h3>Costs on your cases</h3><table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>Case</th><th>Date</th><th>Settled by</th><th>Dispute paid</th><th>Lawyer fees</th><th>Other</th><th>Total</th></tr>
    ${costly.map(c => `<tr><td>${escHtml(c.caseNo)}</td><td>${fmtD(c.caseDate)}</td><td>${c.solvedBy === 'customer' ? 'You' : 'Us'}</td><td>${inr(c.costs.disputePaid)}</td><td>${inr(c.costs.lawyerFees)}</td><td>${inr(c.costs.other)}</td><td>${inr(c.costs.total)}</td></tr>`).join('')}</table>
    <h3>Payments received from you</h3><table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>Date</th><th>Mode</th><th>Amount</th><th>In rupees</th><th>Reference</th></tr>
    ${data.payments.map(p => `<tr><td>${fmtD(p.date)}</td><td>${escHtml(p.mode)}</td><td>${num(p.amount)} ${escHtml(p.currency)}</td><td>${inr(p.inrValue)}</td><td>${escHtml(p.reference)}</td></tr>`).join('')}</table>
    <p>Total costs: ${inr(t.paid)}. Received from you: ${inr(t.recovered)}.</p><h3>Balance payable: ${inr(Math.max(0, t.balance))}</h3></body></html>`, 'application/msword');
  return (
    <>
      <div className="portal-hello"><div><h2>Balance and payments</h2><p>What we paid to settle complaints on your accounts, and what you have paid back.</p></div>
        <button className="btn ghost" onClick={statement}>Download statement</button></div>
      <div className="kpis">
        <Stat tone="spent" value={inr(t.paid)} label="We paid to settle" />
        <Stat tone="rec" value={inr(t.recovered)} label="You have paid back" />
        <Stat tone="due" value={inr(Math.max(0, t.balance))} label="Balance to pay" />
      </div>
      <form className="panel" onSubmit={report}><h2>Tell us about a payment</h2><p className="hint">Paid us in USDT, cash or by bank transfer? Send the details here. Your balance updates once our team confirms it arrived.</p>
        <div className="grid">
          <Field label="Paid on" req><input name="paidOn" type="date" required max={today()} defaultValue={today()} /></Field>
          <Field label="How you paid"><select value={mode} onChange={e => setMode(e.target.value)}>{data.payModes.map(m => <option key={m}>{m}</option>)}</select></Field>
          <Field label={`Amount (${mode === 'USDT' ? 'USDT' : mode === 'Cash (AED)' ? 'AED' : '₹'})`} req><input name="amount" type="number" min="0.01" step="0.01" required /></Field>
          <Field label={mode === 'USDT' ? 'Wallet TXID' : 'Reference or receipt no.'}><input name="reference" maxLength={200} /></Field>
          <Field label="Note" wide><input name="text" maxLength={1000} placeholder="For example: towards the HDFC case costs" /></Field>
        </div>
        <div className="actions"><button className="btn">Send payment details</button></div>
        {data.reportedPayments.length > 0 && <><h3>Payments you told us about</h3><table className="tight"><tbody>{data.reportedPayments.map(p => <tr key={p.id}><td>{fmtD(p.paidOn)}</td><td>{p.mode}</td><td className="n">{num(p.amount)}</td><td style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{p.reference}</td><td>{p.handled ? <span className="pill green">Checked</span> : <span className="pill amber">Being checked</span>}</td></tr>)}</tbody></table></>}
      </form>
      <div className="cols">
        <section className="panel"><h2>Payments received from you</h2>
          {data.payments.length ? <table className="tight"><tbody>{data.payments.map(p => <tr key={p.id}><td>{fmtD(p.date)}</td><td>{p.mode}{p.caseNo ? <><br /><span className="muted">Case {p.caseNo}</span></> : ''}</td><td className="n">{num(p.amount)} {p.currency}</td><td className="n green">{inr(p.inrValue)}</td></tr>)}</tbody></table> : <p className="hint">Nothing received yet.</p>}</section>
        <section className="panel"><h2>Payment promises</h2>
          {data.promises.length ? <table className="tight"><tbody>{data.promises.map(p => <tr key={p.id}><td>{fmtD(p.date)}</td><td className="n">{inr(p.amount)}</td><td>{p.status === 'Kept' ? <span className="pill green">Paid</span> : p.date < today() ? <span className="pill red">Overdue</span> : <span className="pill amber">Due</span>}</td><td className="muted">{p.note}</td></tr>)}</tbody></table> : <p className="hint">No promises recorded.</p>}</section>
      </div>
      <section className="panel"><h2>Costs on your cases</h2>
        {costly.length ? <div className="tablewrap" style={{ boxShadow: 'none' }}><table className="tight"><thead><tr><th>Case</th><th>Settled by</th><th className="n">Dispute paid</th><th className="n">Lawyer fees</th><th className="n">Other</th><th className="n">Total</th></tr></thead><tbody>
          {costly.map(c => <tr key={c.id}><td><Link to={`/cases/${c.id}`}><Stamp>{c.caseNo}</Stamp></Link></td><td>{c.solvedBy === 'customer' ? 'You' : 'Us'}</td><td className="n">{inr(c.costs.disputePaid)}</td><td className="n">{inr(c.costs.lawyerFees)}</td><td className="n">{inr(c.costs.other)}</td><td className="n"><b>{inr(c.costs.total)}</b></td></tr>)}
        </tbody></table></div> : <p className="hint">No costs yet.</p>}
      </section>
    </>
  );
}

function AlertPrefs() {
  const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => api.get('/portal/me'));
  const [v, setV] = useState(null);
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const a = v || data.alerts;
  const save = async e => { e.preventDefault(); try { await api.put('/portal/alerts', { notifyEmail: a.notifyEmail, notifyWhatsapp: a.notifyWhatsapp, whatsapp: a.whatsapp || '' }); toast('Alert settings saved'); setV(null); reload(); } catch (x) { toast(x.message); } };
  return (
    <form className="panel" onSubmit={save}><h2>How we tell you about your cases</h2>
      <p className="hint">You get a message when a new complaint on your account is reported to you, when a lien or freeze is marked, when our team replies, when a case is solved, when the bank removes a hold, and when a payment you promised is due. Messages never include full account numbers.</p>
      {a.channels.email && <label className="toggle"><input type="checkbox" checked={a.notifyEmail} onChange={e => setV({ ...a, notifyEmail: e.target.checked })} /> Email{a.emailTo ? ` to ${a.emailTo} and your login’s email` : ' to your login’s email'}</label>}
      {a.channels.whatsapp && <><label className="toggle"><input type="checkbox" checked={a.notifyWhatsapp} onChange={e => setV({ ...a, notifyWhatsapp: e.target.checked })} /> WhatsApp</label>
        {a.notifyWhatsapp && <Field label="WhatsApp number, with country code"><input type="tel" value={a.whatsapp || ''} onChange={e => setV({ ...a, whatsapp: e.target.value })} placeholder="+91 98200 12345" style={{ maxWidth: 260 }} /></Field>}</>}
      {!a.channels.email && !a.channels.whatsapp && <p className="hint">Alerts aren’t switched on yet. Please check this page for updates.</p>}
      {(a.channels.email || a.channels.whatsapp) && <div className="actions"><button className="btn">Save</button></div>}
    </form>
  );
}
