import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, downloadText, toCSV } from '../api.js';
import { inr, fmtD, useToast } from '../ui.jsx';

export default function Import() {
  const toast = useToast();
  const [csv, setCsv] = useState(''); const [rows, setRows] = useState([]); const [busy, setBusy] = useState(false);
  const check = async text => { setCsv(text); try { setRows((await api.post('/import/cases', { csv: text })).rows); } catch (e) { toast(e.message); } };
  const run = async () => { setBusy(true); try { const r = await api.post('/import/cases', { csv, commit: true }); toast(`${r.imported} cases imported`); setRows([]); setCsv(''); } catch (e) { toast(e.message); } setBusy(false); };
  const ready = rows.filter(r => r.status === 'Ready').length;
  return (
    <>
      <Link to="/cases">Back to cases</Link>
      <div className="panel" style={{ marginTop: 12 }}><h2>Import cases from a spreadsheet</h2>
        <p className="hint">Save your sheet as CSV. The first row needs column names such as Case/ACK, Case date, State, City, Platform, UTR, Transaction amount, Dispute amount, Account number, Officer, Debit freeze / lien. The account must already be in Bank accounts.</p>
        <div className="bar">
          <input type="file" accept=".csv,text/csv" onChange={e => { const f = e.target.files[0]; e.target.value = ''; if (f) f.text().then(check); }} aria-label="CSV file" style={{ width: 'auto' }} />
          <button className="btn ghost" onClick={() => downloadText('case-import-template.csv', toCSV(['Case/ACK', 'Case date', 'State', 'City', 'Platform', 'Police station', 'UTR', 'Transaction date', 'Transaction amount', 'Dispute amount', 'Account number', 'Debit freeze / lien', 'Frozen amount', 'Dispute level', 'Officer', 'Officer number', 'Officer email'], [['31612345678901', '02-12-2026', 'Maharashtra', 'Mumbai', 'NCRP (cybercrime.gov.in)', 'Cyber Police Station West', '412345678901', '28-11-2026', '50000', '50000', '50100234567812', 'Lien', '50000', 'Layer 1', 'SI Example', '+91 90000 00000', 'officer@example.in']]), 'text/csv')}>Download template</button>
          {ready > 0 && <button className="btn" disabled={busy} onClick={run}>Import {ready} cases</button>}
        </div></div>
      {rows.length > 0 && <div className="tablewrap"><table className="tight"><thead><tr><th>Row</th><th>Check</th><th>Case / ACK</th><th>Case date</th><th>UTR</th><th className="n">Dispute</th><th>City</th></tr></thead><tbody>
        {rows.map(r => <tr key={r.row}><td>{r.row}</td><td><span className={`pill ${r.status === 'Ready' ? 'green' : 'red'}`}>{r.status}</span></td><td>{r.caseNo}</td><td>{fmtD(r.caseDate)}</td><td>{r.utr}</td><td className="n">{inr(r.disputeAmount)}</td><td>{r.city}</td></tr>)}
      </tbody></table></div>}
    </>
  );
}
