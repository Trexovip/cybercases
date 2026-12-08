import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, inr, fmtD, today, Field, useToast } from '../ui.jsx';

const MODES = { 'USDT': 'USDT', 'Cash (INR)': 'INR', 'Cash (AED)': 'AED', 'Bank transfer': 'INR', 'Other': 'INR' };

export default function Recoveries() {
  const { can, user } = useAuth(); const toast = useToast();
  const [sp] = useSearchParams();
  const { data, error, loading, reload } = useLoad(() => api.get('/recoveries'));
  const customers = useLoad(() => api.get('/customers'));
  const report = sp.get('report');   // set when recording a payment the customer reported in their portal
  const [mode, setMode] = useState(MODES[sp.get('mode')] ? sp.get('mode') : 'USDT');
  const [cust, setCust] = useState(sp.get('customer') || '');
  const detail = useLoad(() => (cust ? api.get(`/customers/${cust}`) : Promise.resolve({ caseList: [] })), [cust]);
  const cur = MODES[mode];
  const submit = async e => {
    e.preventDefault(); const f = e.target;
    try { await api.upload('/recoveries', new FormData(f)); if (report && cust) await api.post(`/customers/${cust}/payment-reports/${report}/done`).catch(() => {}); toast('Recovery saved'); f.reset(); setCust(''); reload(); } catch (x) { toast(x.message); }
  };
  const c = detail.data;
  return (
    <>
      {can('recovery.add') && <form className="panel" onSubmit={submit}>
        <h2>Record amount recovered from a customer</h2><p className="hint">USDT and AED are converted to rupees with the rate you enter.{report ? ' Filled in from the payment the customer reported. Check it against what you actually received.' : ''}</p>
        <div className="grid">
          <Field label="Customer" req><select name="customerId" required value={cust} onChange={e => setCust(e.target.value)}><option value="">Select</option>{(customers.data || []).map(r => <option key={r.id} value={r.id}>{r.name}{r.code ? ` (${r.code})` : ''}</option>)}</select></Field>
          <Field label="Against case"><select name="caseId"><option value="">General (not one case)</option>{(c?.caseList || []).map(k => <option key={k.id} value={k.id}>{k.caseNo}, {inr(k.disputeAmount)}</option>)}</select></Field>
          <Field label="Date"><input name="date" type="date" defaultValue={sp.get('date') || today()} max={today()} required /></Field>
          <Field label="Mode"><select name="mode" value={mode} onChange={e => setMode(e.target.value)}>{Object.keys(MODES).map(m => <option key={m}>{m}</option>)}</select></Field>
          <Field label={`Amount (${cur})`} req><input name="amount" type="number" min="0" step="0.01" required defaultValue={sp.get('amount') || ''} /></Field>
          {cur !== 'INR' && <Field label={`Rate (₹ per ${cur})`} req><input name="rate" type="number" min="0" step="0.0001" required /></Field>}
          <Field label="Reference / TXID"><input name="reference" defaultValue={sp.get('ref') || ''} /></Field>
          <Field label="Receipt or proof"><input name="proof" type="file" accept=".png,.jpg,.jpeg,.webp,.pdf" /></Field>
          <Field label="Note" wide><input name="note" defaultValue={report ? 'Reported by the customer in their portal' : ''} /></Field>
        </div>
        {c && cust && <p className="hint" style={{ marginTop: 10 }}>{c.name}: paid {inr(c.paid)}, recovered {inr(c.recovered)}, <b>{inr(c.balance)}</b> still to recover.</p>}
        <div className="actions"><button className="btn">Save recovery</button></div>
      </form>}
      {loading && !data ? <Loading /> : error ? <ErrorBox error={error} /> : (
        <div className="tablewrap"><table><thead><tr><th>Date</th><th>Customer</th><th>Case</th><th>Mode</th><th className="n">Amount</th><th className="n">Value (₹)</th><th>Reference</th><th>Proof</th><th>Entered by</th>{user.role === 'admin' && <th />}</tr></thead><tbody>
          {data.map(x => <tr key={x.id}><td>{fmtD(x.date)}</td><td>{x.customerId ? <Link to={`/customers/${x.customerId}`}>{x.customerName}</Link> : x.customerName}</td><td>{x.caseNo || 'General'}</td><td>{x.mode}</td><td className="n">{Number(x.amount).toLocaleString('en-IN')} {x.currency}</td><td className="n green">{inr(x.inrValue)}</td><td>{x.reference}</td><td>{x.proofId ? <a href={`/api/attachments/${x.proofId}`} target="_blank" rel="noreferrer">View</a> : ''}</td><td>{x.createdBy}</td>
            {user.role === 'admin' && <td><button className="btn danger sm" onClick={() => window.confirm('Delete this recovery?') && api.del(`/recoveries/${x.id}`).then(reload)}>Delete</button></td>}</tr>)}
          {!data.length && <tr><td colSpan="10" className="muted">No recoveries recorded yet.</td></tr>}
        </tbody></table></div>)}
    </>
  );
}
