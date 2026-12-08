import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useLoad, Loading, ErrorBox, Field, useToast } from '../ui.jsx';

const TAGS = ['Nodal officer', 'Grievance cell', 'Cyber cell desk', 'Branch', 'Legal team', 'Escalation'];
const blank = { customerId: '', bankName: '', accountNumber: '', ifsc: '', branch: '', nocEmails: [{ email: '', tag: '' }] };

export default function Banks() {
  const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => api.get('/banks'));
  const customers = useLoad(() => api.get('/customers'));
  const [v, setV] = useState(blank); const [editId, setEditId] = useState(null);
  const on = (k, x) => setV(s => ({ ...s, [k]: x }));
  const setEmail = (i, k, x) => setV(s => ({ ...s, nocEmails: s.nocEmails.map((e, j) => (j === i ? { ...e, [k]: x } : e)) }));
  const save = async e => {
    e.preventDefault();
    const body = { ...v, nocEmails: v.nocEmails.filter(x => x.email.trim()) };
    try { editId ? await api.put(`/banks/${editId}`, body) : await api.post('/banks', body); toast(editId ? 'Changes saved' : 'Account added'); setV(blank); setEditId(null); reload(); } catch (x) { toast(x.message); }
  };
  return (
    <>
      <form className="panel" onSubmit={save}><h2>{editId ? 'Edit bank account' : 'Add bank account'}</h2>
        <p className="hint">Each account belongs to a customer. Cases on this account count toward that customer. New customer? Add it under <Link to="/customers">Customers</Link> first.</p>
        <div className="grid">
          <Field label="Customer" req><select value={v.customerId || ''} onChange={e => on('customerId', e.target.value)} required><option value="">Select</option>{(customers.data || []).map(c => <option key={c.id} value={c.id}>{c.name}{c.code ? ` (${c.code})` : ''}</option>)}</select></Field>
          <Field label="Bank name" req><input value={v.bankName} onChange={e => on('bankName', e.target.value)} required /></Field>
          <Field label="Account number" req><input value={v.accountNumber} onChange={e => on('accountNumber', e.target.value)} required inputMode="numeric" /></Field>
          <Field label="IFSC"><input value={v.ifsc} onChange={e => on('ifsc', e.target.value)} /></Field>
          <Field label="Branch"><input value={v.branch} onChange={e => on('branch', e.target.value)} /></Field>
        </div>
        <h3>Emails for NOC letters</h3><p className="hint">Where the police should send the NOC letter. Everyone, including lawyers, sees these on the case page.</p>
        {v.nocEmails.map((x, i) => <div className="emrow" key={i}><input type="email" placeholder="name@bank.com" value={x.email} onChange={e => setEmail(i, 'email', e.target.value)} aria-label="Email" /><input list="tags" placeholder="Tag" value={x.tag} onChange={e => setEmail(i, 'tag', e.target.value)} aria-label="Tag" /><button type="button" className="linkbtn" onClick={() => on('nocEmails', v.nocEmails.length > 1 ? v.nocEmails.filter((_, j) => j !== i) : [{ email: '', tag: '' }])}>Remove</button></div>)}
        <datalist id="tags">{TAGS.map(t => <option key={t}>{t}</option>)}</datalist>
        <button type="button" className="linkbtn" onClick={() => on('nocEmails', [...v.nocEmails, { email: '', tag: '' }])}>+ Add another email</button>
        <div className="actions"><button className="btn">{editId ? 'Save changes' : 'Add account'}</button>{editId && <button type="button" className="btn ghost" onClick={() => { setV(blank); setEditId(null); }}>Cancel</button>}</div>
      </form>
      {loading && !data ? <Loading /> : error ? <ErrorBox error={error} /> : (
        <div className="tablewrap"><table><thead><tr><th>Customer</th><th>Bank</th><th>Account number</th><th>IFSC</th><th>NOC emails</th><th className="n">Cases</th><th /></tr></thead><tbody>
          {data.map(b => <tr key={b.id}><td><b>{b.customerName}</b>{b.customerCode && <div className="muted" style={{ fontSize: 13 }}>{b.customerCode}</div>}{!b.customerId && <span className="pill red">No customer</span>}</td><td>{b.bankName}</td><td>{b.accountNumber}</td><td>{b.ifsc}</td><td>{b.nocEmails.length ? b.nocEmails.map(e => <span key={e.email} className="tag" title={e.email} style={{ marginRight: 4 }}>{e.tag || 'Email'}</span>) : <span className="pill amber">None yet</span>}</td><td className="n">{b.caseCount}</td>
            <td><button className="btn ghost sm" onClick={() => { setEditId(b.id); setV({ ...b, customerId: b.customerId ? String(b.customerId) : '', nocEmails: b.nocEmails.length ? b.nocEmails : [{ email: '', tag: '' }] }); window.scrollTo(0, 0); }}>Edit</button> <button className="btn danger sm" disabled={b.caseCount > 0} onClick={() => window.confirm('Remove this account?') && api.del(`/banks/${b.id}`).then(reload, e => toast(e.message))}>Remove</button></td></tr>)}
        </tbody></table></div>)}
    </>
  );
}
