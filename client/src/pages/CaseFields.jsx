import { cloneElement } from 'react';
import { Field, ACTIONS, LEVELS } from '../ui.jsx';

/**
 * The case form fields. `v` is the values object, `on(name, value)` updates it.
 * `ops` / `legal` say which groups this user may edit.
 */
export const LIEN_LABEL = { 'Not marked yet': 'No, not marked', Lien: 'Yes, lien', 'Debit freeze': 'Yes, debit freeze' };

export default function CaseFields({ v, on, banks, lawyers, officers = [], customers = [], ops, legal, isNew }) {
  const custBanks = v.customerId ? banks.filter(b => String(b.customerId) === String(v.customerId)) : banks;
  const pickCustomer = id => {
    on('customerId', id);
    const mine = banks.filter(b => String(b.customerId) === String(id));
    if (!mine.some(b => String(b.id) === String(v.bankAccountId))) on('bankAccountId', mine.length === 1 ? String(mine[0].id) : '');
  };
  const pickBank = id => { on('bankAccountId', id); const b = banks.find(x => String(x.id) === String(id)); if (b?.customerId) on('customerId', String(b.customerId)); };
  const marked = v.accountAction && v.accountAction !== 'Not marked yet';
  const inp = (k, type = 'text', extra = {}) => <input type={type} value={v[k] ?? ''} disabled={!ops} onChange={e => on(k, e.target.value)} {...(type === 'number' ? { min: 0, step: '0.01', inputMode: 'decimal' } : {})} {...extra} />;
  const lg = (k, el) => cloneElement(el, { disabled: !legal });
  const onOfficer = val => {
    on('officerName', val);
    const o = officers.find(x => x.name.toLowerCase() === val.trim().toLowerCase());
    if (o) { if (!v.officerPhone && o.phone) on('officerPhone', o.phone); if (!v.officerEmail && o.email) on('officerEmail', o.email); if (!v.policeStation && o.station) on('policeStation', o.station); }
  };
  const solved = v.status === 'Solved' || v.status === 'Closed';
  return (
    <>
      <h3>Customer</h3>
      <div className="grid">
        <Field label="Customer" req>
          {customers.length ? <select value={v.customerId || ''} disabled={!ops} onChange={e => pickCustomer(e.target.value)} required>
            <option value="">Select</option>{customers.filter(c => c.active || String(c.id) === String(v.customerId)).map(c => <option key={c.id} value={c.id}>{c.name}{c.code ? ` (${c.code})` : ''}</option>)}
          </select> : <input value={v.customerName || ''} disabled />}</Field>
        <Field label="Customer's bank account" req>
          <select value={v.bankAccountId || ''} disabled={!ops} onChange={e => pickBank(e.target.value)} required>
            <option value="">{v.customerId && !custBanks.length ? 'No bank account for this customer yet' : 'Select'}</option>
            {custBanks.map(b => <option key={b.id} value={b.id}>{v.customerId ? '' : b.customerName + ' — '}{b.bankName} {b.accountNumber}</option>)}
          </select></Field>
        {isNew && <Field label="Reported to customer?"><select value={v.reportedToCustomer ? 'yes' : 'no'} onChange={e => on('reportedToCustomer', e.target.value === 'yes')}><option value="no">No, not yet</option><option value="yes">Yes, today</option></select></Field>}
      </div>
      {ops && v.customerId && !custBanks.length && <p className="hint">This customer has no bank account yet. The admin adds it under Bank accounts.</p>}
      <h3>Complaint</h3>
      <div className="grid">
        <Field label="Case / ACK number" req>{inp('caseNo', 'text', { required: true })}</Field>
        <Field label="Case date" req>{inp('caseDate', 'date', { required: true })}</Field>
        <Field label="Platform">{inp('platform', 'text', { list: 'platforms' })}</Field>
        <Field label="Dispute level">{lg('level', <select value={v.level || 'Layer 1'} onChange={e => on('level', e.target.value)}>{LEVELS.map(l => <option key={l}>{l}</option>)}</select>)}</Field>
        <Field label="Status">{solved ? <input value={v.status} disabled /> : lg('status', <select value={v.status || 'Open'} onChange={e => on('status', e.target.value)}><option>Open</option><option>Under legal</option></select>)}</Field>
      </div>
      <datalist id="platforms"><option>NCRP (cybercrime.gov.in)</option><option>1930 helpline</option><option>Police station</option><option>Bank complaint</option><option>Court notice</option></datalist>
      <h3>Location</h3>
      <div className="grid">
        <Field label="Country">{inp('country')}</Field><Field label="State">{inp('state')}</Field><Field label="City">{inp('city')}</Field><Field label="Area">{inp('area')}</Field>
      </div>
      <h3>Transaction</h3>
      <div className="grid">
        <Field label="UTR">{inp('utr')}</Field>
        <Field label="Transaction date">{inp('txnDate', 'date')}</Field>
        <Field label="Transaction amount (₹)">{inp('txnAmount', 'number')}</Field>
        <Field label="Dispute amount (₹)" req>{inp('disputeAmount', 'number', { required: true })}</Field>
      </div>
      <h3>Lien or debit freeze on the account</h3>
      <div className="grid">
        <Field label="Lien marked?"><select value={v.accountAction || 'Not marked yet'} disabled={!ops} onChange={e => on('accountAction', e.target.value)}>{ACTIONS.map(a => <option key={a} value={a}>{LIEN_LABEL[a]}</option>)}</select></Field>
        {marked && <Field label="Lien / freeze amount (₹)">{inp('frozenAmount', 'number')}</Field>}
        {marked && <Field label="Marked on">{inp('actionDate', 'date')}</Field>}
      </div>
      <h3>Investigating officer</h3>
      <div className="grid">
        <Field label="Officer name"><input value={v.officerName || ''} disabled={!ops} list="officers" onChange={e => onOfficer(e.target.value)} /></Field>
        <Field label="Police station">{inp('policeStation')}</Field>
        <Field label="Officer number">{inp('officerPhone', 'tel')}</Field>
        <Field label="Officer email">{inp('officerEmail', 'email')}</Field>
      </div>
      <datalist id="officers">{officers.map(o => <option key={o.name} value={o.name}>{o.station || o.phone}</option>)}</datalist>
      <h3>Lawyer and follow-up{isNew ? ' (optional)' : ''}</h3>
      <div className="grid">
        <Field label="Lawyer">{lg('lawyerId', <select value={v.lawyerId || ''} onChange={e => on('lawyerId', e.target.value)}><option value="">None</option>{lawyers.map(l => <option key={l.id} value={l.id}>{l.name}{l.firm ? ' — ' + l.firm : ''}</option>)}</select>)}</Field>
        <Field label="Next follow-up or hearing">{lg('nextFollowUp', <input type="date" value={v.nextFollowUp || ''} onChange={e => on('nextFollowUp', e.target.value)} />)}</Field>
        <Field label="Notes" wide>{lg('notes', <textarea value={v.notes || ''} onChange={e => on('notes', e.target.value)} />)}</Field>
      </div>
      <p className="hint">Fees and settlement costs are entered when the case is marked solved.</p>
    </>
  );
}

export const PAYLOAD_KEYS = ['caseNo', 'caseDate', 'platform', 'country', 'state', 'city', 'area', 'policeStation', 'bankAccountId', 'utr', 'txnDate', 'txnAmount', 'disputeAmount', 'accountAction', 'frozenAmount', 'actionDate', 'officerName', 'officerPhone', 'officerEmail', 'level', 'status', 'lawyerId', 'nextFollowUp', 'notes'];
