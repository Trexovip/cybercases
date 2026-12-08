import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useLoad, useToast, today, PROOF_TYPES } from '../ui.jsx';
import CaseFields, { PAYLOAD_KEYS } from './CaseFields.jsx';

export default function RegisterCase() {
  const nav = useNavigate(); const toast = useToast();
  const banks = useLoad(() => api.get('/banks'));
  const customers = useLoad(() => api.get('/customers'));
  const [sp] = useSearchParams();
  const lawyers = useLoad(() => api.get('/lawyers'));
  const officers = useLoad(() => api.get('/cases/officers'));
  const [v, setV] = useState({ caseDate: today(), country: 'India', status: 'Open', level: 'Layer 1', accountAction: 'Debit freeze', customerId: sp.get('customer') || '', reportedToCustomer: false });
  // The notice reader and UTR lookup fill the bank account: keep the customer in step with it.
  useEffect(() => { const b = (banks.data || []).find(x => String(x.id) === String(v.bankAccountId)); if (b?.customerId && String(b.customerId) !== String(v.customerId)) setV(x => ({ ...x, customerId: String(b.customerId) })); }, [v.bankAccountId, banks.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const [files, setFiles] = useState([]);
  const [label, setLabel] = useState(PROOF_TYPES[0]);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [ai, setAi] = useState('');
  const on = (k, val) => setV(x => ({ ...x, [k]: val }));
  const [utrMsg, setUtrMsg] = useState('');
  // Opened from the Inbox (?inbox=) or from a bank hold check row (?recon=): fill in what was found.
  const inboxId = sp.get('inbox'); const reconId = sp.get('recon');
  const [source, setSource] = useState(null);
  useEffect(() => {
    if (inboxId) api.get(`/inbox/${inboxId}`).then(i => {
      const x = i.extracted || {};
      const keys = ['caseNo', 'caseDate', 'platform', 'state', 'city', 'area', 'policeStation', 'officerName', 'officerPhone', 'officerEmail', 'utr', 'txnDate', 'txnAmount', 'disputeAmount', 'accountAction', 'frozenAmount', 'actionDate', 'level'];
      setV(s => ({ ...s, ...Object.fromEntries(keys.filter(k => x[k]).map(k => [k, String(x[k])])), ...(i.bankAccountId ? { bankAccountId: String(i.bankAccountId), customerId: String(i.customerId) } : {}), reportedToCustomer: false }));
      setSource({ kind: 'inbox', text: `Filled from the email “${i.subject}” from ${i.fromName || i.from}.${i.fileCount ? ` Its ${i.fileCount} attachment${i.fileCount > 1 ? 's are' : ' is'} added to the case.` : ''}${i.bankAccountId ? '' : ' The account in the email isn’t in Bank accounts, so choose the customer and account.'}`, status: i.status });
    }).catch(e => setErr(e.message));
    if (reconId) api.get(`/recon/rows/${reconId}`).then(r => {
      setV(s => ({ ...s, caseNo: r.ref || '', utr: r.utr || '', accountAction: r.holdType || 'Lien', frozenAmount: r.amount ? String(r.amount) : '', disputeAmount: r.amount ? String(r.amount) : '', actionDate: r.markedOn || '', platform: 'Bank complaint',
        ...(r.bankAccountId ? { bankAccountId: String(r.bankAccountId) } : {}) }));
      setSource({ kind: 'recon', text: `Filled from the bank’s hold list: ${r.holdType || 'hold'}${r.amount ? ' of ₹' + Number(r.amount).toLocaleString('en-IN') : ''} on account ${r.accountNumber}. Ask the bank for the complaint details if they aren’t below.` });
    }).catch(e => setErr(e.message));
  }, [inboxId, reconId]); // eslint-disable-line react-hooks/exhaustive-deps
  const lookupUtr = async () => {
    if (!v.utr?.trim()) return setUtrMsg('Enter the UTR first.');
    setUtrMsg('Looking up…');
    try {
      const d = await api.get(`/cases/lookup/utr/${encodeURIComponent(v.utr.trim())}`);
      setV(x => ({ ...x, txnDate: d.txnDate || x.txnDate, txnAmount: d.txnAmount !== '' ? String(d.txnAmount) : x.txnAmount, disputeAmount: x.disputeAmount || (d.txnAmount !== '' ? String(d.txnAmount) : ''), bankAccountId: d.bankAccountId || x.bankAccountId }));
      setUtrMsg(`Found: ${d.customerName || 'transaction'}${d.bankAccountId ? '' : `. Account ${d.accountNumber ? '••' + d.accountNumber.slice(-4) : ''} isn’t in Bank accounts yet.`}`);
    } catch (e) { setUtrMsg(e.message); }
  };

  const readNotice = async file => {
    setAi('Reading the notice…');
    const fd = new FormData(); fd.append('image', file);
    try {
      const d = await api.upload('/ai/read-notice', fd);
      const keys = ['caseNo', 'caseDate', 'platform', 'state', 'city', 'area', 'policeStation', 'officerName', 'officerPhone', 'officerEmail', 'utr', 'txnDate', 'txnAmount', 'disputeAmount', 'accountAction', 'frozenAmount', 'level', 'bankAccountId'];
      const filled = keys.filter(k => d[k] !== '' && d[k] != null);
      setV(x => ({ ...x, ...Object.fromEntries(filled.map(k => [k, String(d[k])])) }));
      setFiles(f => [...f, { file, label: 'Police or court notice' }]);
      setAi(filled.length ? `Filled ${filled.length} fields. Check them before registering.${d.accountNumber && !d.bankAccountId ? ' The account in the notice isn’t in Bank accounts yet.' : ''}` : 'Couldn’t find case details in this image.');
    } catch (e) { setAi(e.message); }
  };

  const submit = async e => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const body = Object.fromEntries(PAYLOAD_KEYS.filter(k => v[k] !== undefined).map(k => [k, v[k]]));
      if (!v.customerId) throw new Error('Select the customer.');
      const { id } = await api.post('/cases', { ...body, customerId: v.customerId, reportedToCustomer: !!v.reportedToCustomer, ...(inboxId ? { inboxId: Number(inboxId) } : {}), ...(reconId ? { reconRowId: Number(reconId) } : {}) });
      for (const g of groupBy(files)) { const fd = new FormData(); fd.append('label', g.label); g.files.forEach(f => fd.append('files', f)); await api.upload(`/cases/${id}/attachments`, fd); }
      toast('Case registered'); nav(`/cases/${id}`);
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };

  return (
    <form className="panel" onSubmit={submit} noValidate>
      <h2>Register a new case</h2>
      {source && <div className={`banner ${source.status && source.status !== 'new' ? 'amber' : 'green'}`}><div>{source.status && source.status !== 'new' ? 'This email has already been handled. Open the Inbox to see the case.' : source.text} Check every field before registering.</div><Link className="btn ghost sm" to={source.kind === 'inbox' ? `/inbox?id=${inboxId}` : '/recon'}>Back</Link></div>}
      <div className="ai"><b>Fill this form from a police notice</b><p className="hint" style={{ margin: '2px 0 8px' }}>Upload a photo or screenshot of the notice, NCRP acknowledgement or bank letter. Claude fills in what it finds.</p>
        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={e => { const f = e.target.files[0]; e.target.value = ''; if (f) readNotice(f); }} aria-label="Notice image" /> <span className="muted">{ai}</span></div>
      {!banks.loading && !banks.data?.length && <div className="note">No bank accounts yet. The admin adds them under <Link to="/banks">Bank accounts</Link>.</div>}
      <div className="ai"><b>Fill from your transaction system</b><p className="hint" style={{ margin: '2px 0 8px' }}>Type the UTR below, then fetch the date, amount and account from your own transaction API.</p>
        <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><input value={v.utr || ''} onChange={e => on('utr', e.target.value)} placeholder="UTR" style={{ width: 220 }} aria-label="UTR to look up" /><button type="button" className="btn ghost sm" onClick={lookupUtr}>Fetch by UTR</button><span className="muted">{utrMsg}</span></span></div>
      <CaseFields v={v} on={on} customers={customers.data || []} banks={banks.data || []} lawyers={lawyers.data || []} officers={officers.data || []} ops legal isNew />
      <h3>Proof documents (optional)</h3>
      <div className="uploader">
        <select value={label} onChange={e => setLabel(e.target.value)} aria-label="Proof type">{PROOF_TYPES.map(t => <option key={t}>{t}</option>)}</select>
        <input type="file" multiple accept=".png,.jpg,.jpeg,.webp,.gif,.pdf,.txt,.csv" onChange={e => { setFiles(f => [...f, ...[...e.target.files].map(file => ({ file, label }))]); e.target.value = ''; }} aria-label="Choose files" />
      </div>
      {files.map((f, i) => <div className="row" key={i}><span><b>{f.file.name}</b> <span className="muted">{f.label}</span></span><button type="button" className="linkbtn" onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button></div>)}
      <div className="err" role="alert">{err}</div>
      <div className="actions"><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Register case'}</button></div>
    </form>
  );
}
function groupBy(files) { const m = new Map(); files.forEach(f => { if (!m.has(f.label)) m.set(f.label, { label: f.label, files: [] }); m.get(f.label).files.push(f.file); }); return [...m.values()]; }
