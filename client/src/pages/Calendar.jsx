import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, today, inr } from '../ui.jsx';

const ym = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

export default function Calendar() {
  const { user } = useAuth();
  const [month, setMonth] = useState(ym(new Date()));
  const { data, error, loading } = useLoad(() => api.get(`/reports/calendar?month=${month}`), [month]);
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1); const days = new Date(y, m, 0).getDate(); const lead = (first.getDay() + 6) % 7;
  const move = k => setMonth(ym(new Date(y, m - 1 + k, 1)));
  const byDay = {};
  (data?.events || []).forEach(e => { (byDay[e.date] = byDay[e.date] || []).push(e); });
  const t = today();
  return (
    <div className="panel">
      <div className="rhead"><h2>{first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h2>
        <span style={{ display: 'flex', gap: 8 }}><button className="btn ghost sm" onClick={() => move(-1)}>Previous</button><button className="btn ghost sm" onClick={() => setMonth(ym(new Date()))}>Today</button><button className="btn ghost sm" onClick={() => move(1)}>Next</button></span></div>
      <p className="hint">Follow-ups and hearings on open cases{user.role === 'lawyer' ? ' assigned to you' : ', and client payment promises'}. Red means overdue.</p>
      {error && <ErrorBox error={error} />}
      {loading && !data ? <Loading /> : (
        <div className="calwrap"><div className="cal">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <div key={d} className="cw">{d}</div>)}
          {Array.from({ length: lead }, (_, i) => <div key={'x' + i} className="cd mute" />)}
          {Array.from({ length: days }, (_, i) => {
            const k = `${month}-${String(i + 1).padStart(2, '0')}`;
            return (
              <div key={k} className={`cd${k === t ? ' td' : ''}`}><span className="dn">{i + 1}</span>
                {(byDay[k] || []).map((e, j) => e.kind === 'followup'
                  ? <Link key={j} to={`/cases/${e.caseId}`} className={`ev${e.overdue ? ' od' : ''}`} title={e.customer}>{e.caseNo.slice(-6)} {e.title.replace(/^Adv\.\s*/, '')}</Link>
                  : <Link key={j} to={`/customers/${e.customerId}`} className="ev pr" title={`Promised ${inr(e.amount)}`}>₹ {e.customer}</Link>)}
              </div>);
          })}
        </div></div>)}
    </div>
  );
}
