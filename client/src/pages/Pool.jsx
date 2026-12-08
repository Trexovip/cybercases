import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useLoad, Loading, ErrorBox, Empty, inr, fmtD, Stamp, useToast, actionText } from '../ui.jsx';

export default function Pool() {
  const nav = useNavigate(); const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => api.get('/cases/pool/list'));
  const pick = async id => {
    if (!window.confirm('Pick this case? It will be assigned to you.')) return;
    try { await api.post(`/cases/${id}/pick`); toast('Case picked. It’s now in My cases.'); nav(`/cases/${id}`); } catch (e) { toast(e.message); reload(); }
  };
  if (loading && !data) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  return (
    <>
      <p className="hint">Open cases with no lawyer yet. Pick one and it moves to My cases with the full details.</p>
      {!data.length ? <div className="panel"><Empty>No cases are waiting for a lawyer right now.</Empty></div> : (
        <div className="tablewrap"><table><thead><tr><th>Case / ACK</th><th>Case date</th><th>Location</th><th>Platform</th><th>Customer bank</th><th>Debit freeze / lien</th><th>Level</th><th className="n">Dispute</th><th /></tr></thead><tbody>
          {data.map(c => <tr key={c.id}><td><Stamp>{c.caseNo}</Stamp></td><td>{fmtD(c.caseDate)}</td><td>{[c.city, c.state].filter(Boolean).join(', ')}</td><td>{c.platform}</td><td>{c.bankName}</td><td>{actionText(c)}</td><td>{c.level}</td><td className="n"><b>{inr(c.disputeAmount)}</b></td><td><button className="btn sm" onClick={() => pick(c.id)}>Pick case</button></td></tr>)}
        </tbody></table></div>)}
    </>
  );
}
