import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs, downloadText, toCSV } from '../api.js';
import { useLoad, Loading, ErrorBox, Stamp, fmtD, Field } from '../ui.jsx';

export default function Audit() {
  const [f, setF] = useState({ q: '', from: '', to: '' });
  const { data, error, loading } = useLoad(() => api.get('/reports/audit' + qs(f)), [f.q, f.from, f.to]);
  return (
    <>
      <div className="panel"><div className="filters">
        <Field label="Search"><input type="search" placeholder="Case or what changed" onKeyDown={e => e.key === 'Enter' && setF({ ...f, q: e.target.value })} /></Field>
        <Field label="From"><input type="date" value={f.from} onChange={e => setF({ ...f, from: e.target.value })} /></Field>
        <Field label="To"><input type="date" value={f.to} onChange={e => setF({ ...f, to: e.target.value })} /></Field>
        <div><button className="btn ghost" onClick={() => downloadText('audit-log.csv', toCSV(['When', 'Who', 'Case', 'What happened'], (data || []).map(x => [x.at, x.by || 'System', x.caseNo, x.text])), 'text/csv')}>Export CSV</button></div>
      </div></div>
      {loading && !data ? <Loading /> : error ? <ErrorBox error={error} /> : (
        <div className="tablewrap"><table className="tight"><thead><tr><th>When</th><th>Who</th><th>Case</th><th>What happened</th></tr></thead><tbody>
          {data.map(x => <tr key={x.id}><td>{fmtD(x.at)} <span className="muted">{new Date(x.at).toTimeString().slice(0, 5)}</span></td><td>{x.by || 'System'}</td><td><Link to={`/cases/${x.caseId}`}><Stamp>{x.caseNo}</Stamp></Link></td><td style={{ whiteSpace: 'normal' }}>{x.text}</td></tr>)}
        </tbody></table></div>)}
    </>
  );
}
