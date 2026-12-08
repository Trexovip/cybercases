import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, qs, downloadText, toCSV } from '../api.js';
import { useLoad, Loading, ErrorBox, Empty, Stat, inr, Field } from '../ui.jsx';
import { CUSTOMER_TYPES } from './Customers.jsx';

const COLS = [
  ['name', 'Customer'], ['cases', 'Cases', 1], ['solvedByCustomer', 'By customer', 1], ['disputed', 'Disputed', 1, 1], ['disputePaid', 'Dispute paid', 1, 1], ['fees', 'Lawyer fees', 1, 1], ['other', 'Other', 1, 1], ['paid', 'Total paid', 1, 1], ['recovered', 'Recovered', 1, 1], ['balance', 'To recover', 1, 1], ['notReported', 'Unreported', 1]
];

export default function CustomerReport() {
  const nav = useNavigate();
  const [f, setF] = useState({ from: '', to: '', type: '' });
  const [sort, setSort] = useState({ k: 'disputed', d: -1 });
  const { data, error, loading } = useLoad(() => api.get('/reports/customers' + qs(f)), [f.from, f.to, f.type]);
  if (error) return <ErrorBox error={error} />;
  const rows = (data?.rows || []).slice().sort((a, b) => { const x = a[sort.k], y = b[sort.k]; return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sort.d; });
  const t = data?.totals || {};
  const sortBy = k => setSort(s => ({ k, d: s.k === k ? -s.d : (k === 'name' || k === 'type' ? 1 : -1) }));
  const exportCSV = () => downloadText(`customer-report${f.from ? '-' + f.from : ''}${f.to ? '-to-' + f.to : ''}.csv`,
    toCSV([...COLS.map(c => c[1]), 'Code', 'Type', 'Open', 'Solved by us', 'Still held', 'Lien marked'], [...rows.map(r => [...COLS.map(c => r[c[0]]), r.code, r.type, r.open, r.solvedByUs, r.held, r.lienMarked]), ['Total', ...COLS.slice(1).map(c => t[c[0]])]]), 'text/csv');
  return (
    <>
      <div className="panel"><div className="filters">
        <Field label="Cases from (case date)"><input type="date" value={f.from} onChange={e => setF({ ...f, from: e.target.value })} /></Field>
        <Field label="To"><input type="date" value={f.to} onChange={e => setF({ ...f, to: e.target.value })} /></Field>
        <Field label="Customer type"><select value={f.type} onChange={e => setF({ ...f, type: e.target.value })}><option value="">All types</option>{CUSTOMER_TYPES.map(x => <option key={x}>{x}</option>)}</select></Field>
        <div style={{ display: 'flex', gap: 8 }}>{(f.from || f.to || f.type) && <button className="btn ghost" onClick={() => setF({ from: '', to: '', type: '' })}>Clear</button>}<button className="btn ghost" onClick={exportCSV} disabled={!rows.length}>Export CSV</button></div>
      </div>
      <p className="hint" style={{ margin: '10px 0 0' }}>Dispute and paid amounts count cases filed in the date range. Recovered counts money received in the same range.</p></div>
      {loading && !data ? <Loading /> : <>
        <div className="kpis">
          <Stat value={rows.length} label="Customers" />
          <Stat value={inr(t.disputed)} label={`Disputed across ${t.cases} cases`} />
          <Stat tone="spent" value={inr(t.paid)} label="We paid" />
          <Stat tone="rec" value={inr(t.recovered)} label="Recovered from customers" />
          <Stat tone="due" value={inr(t.balance)} label="Still to recover" />
          <Stat value={`${t.solvedByCustomer} of ${t.solvedByCustomer + t.solvedByUs}`} label="Solved cases settled by the customer" />
        </div>
        {!rows.length ? <div className="panel"><Empty>No customers with cases in this range.</Empty></div> : <>
          <div className="tablewrap"><table className="tight"><thead><tr>
            {COLS.map(([k, l, n]) => <th key={k} className={n ? 'n' : ''}><button className="sortbtn" onClick={() => sortBy(k)}>{l}{sort.k === k ? (sort.d > 0 ? ' ▲' : ' ▼') : ''}</button></th>)}</tr></thead><tbody>
            {rows.map(r => <tr key={r.id} className="click" onClick={() => nav(`/customers/${r.id}`)}>
              {COLS.map(([k, , n, money]) => <td key={k} style={k === 'name' ? { minWidth: 170 } : undefined} className={`${n ? 'n' : ''} ${k === 'paid' ? 'red' : k === 'recovered' ? 'green' : k === 'balance' && r.balance > 0 ? 'amber' : k === 'notReported' && r.notReported ? 'amber' : ''}`}>
                {k === 'name' ? <><b>{r.name}</b><div className="muted" style={{ fontSize: 12.5 }}>{[r.code, r.type].filter(Boolean).join(', ')}</div></> : money ? inr(r[k]) : r[k]}</td>)}
            </tr>)}
            <tr><td><b>Total</b></td>{COLS.slice(1).map(([k, , , money]) => <td key={k} className="n"><b>{money ? inr(t[k]) : t[k]}</b></td>)}</tr>
          </tbody></table></div></>}
      </>}
    </>
  );
}
