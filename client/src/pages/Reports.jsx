import { useState } from 'react';
import { api, qs, downloadText, toCSV } from '../api.js';
import { useLoad, Loading, ErrorBox, Stat, inr, Field, useToast } from '../ui.jsx';

const TITLES = { status: 'By status', state: 'By state', bank: 'By customer bank', platform: 'By platform', level: 'By dispute level', lawyer: 'By lawyer', action: 'Debit freeze vs lien' };

function GroupTable({ title, rows, k }) {
  const max = Math.max(1, ...rows.map(r => r.disputed));
  return (
    <div className="panel"><div className="rhead"><h2>{title}</h2><button className="btn ghost sm" onClick={() => downloadText(`${k}-report.csv`, toCSV(['Group', 'Cases', 'Open', 'Disputed', 'Held', 'Spent', 'Avg days to resolve'], rows.map(r => [r.key, r.cases, r.open, r.disputed, r.held, r.spent, r.avgDaysToResolve ?? ''])), 'text/csv')}>Export CSV</button></div>
      <table className="tight"><thead><tr><th /><th className="n">Cases</th><th className="n">Open</th><th className="n">Disputed</th><th className="n">Held</th><th className="n">Spent</th><th className="n">Avg days</th><th /></tr></thead><tbody>
        {rows.map(r => <tr key={r.key}><td>{r.key}</td><td className="n">{r.cases}</td><td className="n">{r.open}</td><td className="n">{inr(r.disputed)}</td><td className="n">{inr(r.held)}</td><td className="n">{inr(r.spent)}</td><td className="n">{r.avgDaysToResolve ?? '—'}</td><td><span className="hbar"><i style={{ width: `${r.disputed / max * 100}%` }} /></span></td></tr>)}
      </tbody></table></div>
  );
}

export default function Reports() {
  const toast = useToast();
  const [f, setF] = useState({ from: '', to: '' });
  const { data, error, loading } = useLoad(() => api.get('/reports/groups' + qs(f)), [f.from, f.to]);
  const pay = useLoad(() => api.get('/reports/payables'));
  const [report, setReport] = useState('');
  const write = async () => { setReport('Writing the report…'); try { setReport((await api.post('/ai/management-report')).text); } catch (e) { setReport(e.message); } };
  return (
    <>
      <div className="panel"><div className="rhead"><div><h2>Management report</h2><p className="hint" style={{ margin: 0 }}>Claude writes a one-page summary of the last 30 days for the CEO.</p></div><button className="btn" onClick={write}>✦ Write report</button></div>
        {report && <div className="ai"><div className="aiout">{report}</div><div className="actions"><button className="btn ghost sm" onClick={() => navigator.clipboard.writeText(report).then(() => toast('Copied'))}>Copy</button><button className="btn ghost sm" onClick={() => downloadText('management-report.txt', report)}>Download</button></div></div>}</div>
      <div className="panel"><div className="filters"><Field label="From (case date)"><input type="date" value={f.from} onChange={e => setF({ ...f, from: e.target.value })} /></Field><Field label="To"><input type="date" value={f.to} onChange={e => setF({ ...f, to: e.target.value })} /></Field></div></div>
      {loading && !data ? <Loading /> : error ? <ErrorBox error={error} /> : <>
        <div className="stats"><Stat value={data.summary.cases} label="Cases in range" /><Stat value={inr(data.summary.disputed)} label="Disputed" /><Stat tone="spent" value={inr(data.summary.spent)} label="Spent" /><Stat value={data.summary.avgDaysToResolve ? data.summary.avgDaysToResolve + ' days' : '—'} label="Average time to resolve" /><Stat value={data.summary.resolutionRate + '%'} label="Resolution rate" /></div>
        <div className="cols">{Object.entries(data.groups).map(([k, rows]) => <GroupTable key={k} k={k} title={TITLES[k]} rows={rows} />)}</div>
        <div className="panel"><h2>Lien and freeze removal by bank</h2><table className="tight"><thead><tr><th>Bank</th><th className="n">Solved</th><th className="n">Removed</th><th className="n">Pending</th><th className="n">Still held</th><th className="n">Avg days to remove</th></tr></thead><tbody>
          {data.release.map(r => <tr key={r.bank}><td>{r.bank}</td><td className="n">{r.solved}</td><td className="n">{r.removed}</td><td className="n amber">{r.pending}</td><td className="n">{inr(r.held)}</td><td className="n">{r.avgDaysToRemove ?? '—'}</td></tr>)}</tbody></table></div>
      </>}
      <div className="panel"><h2>Lawyer fees payable</h2><table className="tight"><thead><tr><th>Lawyer</th><th className="n">Waiting for approval</th><th className="n">Approved, unpaid</th><th className="n">Paid</th></tr></thead><tbody>
        {(pay.data || []).map(r => <tr key={r.lawyer}><td>{r.lawyer}</td><td className="n">{inr(r.pending)}</td><td className="n amber">{inr(r.unpaid)}</td><td className="n">{inr(r.paid)}</td></tr>)}</tbody></table></div>
    </>
  );
}
