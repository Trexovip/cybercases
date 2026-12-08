import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, Stat, inr, fmtD, today, Stamp, StatusPill, RiskPill, actionText } from '../ui.jsx';

const CaseLink = ({ c }) => <Link to={`/cases/${c.id}`}><Stamp>{c.caseNo}</Stamp></Link>;

function MonthChart({ months }) {
  const max = Math.max(1, ...months.flatMap(m => [m.filed, m.solved]));
  const W = 560, gap = W / 6, bw = 26, y = v => 170 - v / max * 140;
  return (
    <svg viewBox={`0 0 ${W} 210`} width="100%" role="img" aria-label="Cases filed and solved, last six months" style={{ fontSize: 12 }}>
      <line x1="0" y1="170" x2={W} y2="170" stroke="var(--line)" />
      {months.map((m, i) => { const x = i * gap + gap / 2; return (
        <g key={m.month}>
          <rect x={x - bw - 2} y={y(m.filed)} width={bw} height={170 - y(m.filed)} rx="4" fill="var(--brand)" /><text x={x - bw / 2 - 2} y={y(m.filed) - 6} textAnchor="middle" fill="var(--ink)">{m.filed}</text>
          <rect x={x + 2} y={y(m.solved)} width={bw} height={170 - y(m.solved)} rx="4" fill="var(--green)" /><text x={x + bw / 2 + 2} y={y(m.solved) - 6} textAnchor="middle" fill="var(--ink)">{m.solved}</text>
          <text x={x} y="192" textAnchor="middle" fill="var(--muted)">{new Date(m.month + '-01T00:00:00').toLocaleDateString('en-GB', { month: 'short' })}</text>
        </g>); })}
    </svg>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const { data: d, error, loading } = useLoad(() => api.get('/reports/dashboard'));
  if (loading && !d) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  const t = today();
  const lawyer = user.role === 'lawyer';
  return (
    <>
      {lawyer && <div className="rhead" style={{ marginBottom: 18 }}><div><h2 style={{ fontSize: 22 }}>Hello, {user.lawyer_name}</h2><p className="hint" style={{ margin: 0 }}>{d.totals.open} open cases, {d.overdueFollowUps} follow-ups overdue.</p></div>{d.poolCount > 0 && <Link className="btn" to="/pool">See {d.poolCount} available cases</Link>}</div>}
      <div className="stats">
        <Stat value={d.totals.cases} label={lawyer ? 'My cases' : 'Cases'} />
        <Stat value={d.totals.open} label="Open" />
        <Stat value={inr(d.totals.disputed)} label="Total disputed" />
        <Stat value={inr(d.totals.held)} label="Held in open cases" />
        {!lawyer && <><Stat tone="spent" value={inr(d.totals.spent)} label="Spent to resolve" /><Stat tone="rec" value={inr(d.totals.recovered)} label="Recovered from clients" /><Stat tone="due" value={inr(d.totals.toRecover)} label="Still to recover" /><Stat tone="spent" value={d.escalations} label="Need escalation" /><Stat tone="due" value={d.totals.notReported} label={<Link to="/cases?quick=notrep">Not yet reported to customer</Link>} /><Stat value={d.totals.solvedByCustomer} label="Solved by the customer" /></>}
      </div>
      <div className="cols">
        <div className="panel"><h2>Filed vs solved</h2><p className="hint">Last six months. Blue filed, green solved.</p><MonthChart months={d.months} /></div>
        <div className="panel"><h2>Where cases stand</h2><table className="tight"><tbody>{Object.entries(d.statusCounts).map(([k, v]) => <tr key={k}><td><StatusPill s={k} /></td><td className="n"><b>{v}</b></td><td><span className="hbar"><i style={{ width: `${d.totals.cases ? v / d.totals.cases * 100 : 0}%` }} /></span></td></tr>)}</tbody></table></div>
      </div>
      <div className="cols">
        <div className="panel"><h2>Follow-ups due</h2><p className="hint">Overdue and due in the next 7 days.</p>
          {d.followUps.length ? <table className="tight"><tbody>{d.followUps.map(c => <tr key={c.id}><td><CaseLink c={c} /></td><td>{lawyer ? c.city : c.customerName}</td><td className={c.nextFollowUp < t ? 'red' : ''}>{c.nextFollowUp < t ? 'Overdue, ' : ''}{fmtD(c.nextFollowUp)}</td></tr>)}</tbody></table> : <p className="hint">Nothing due this week.</p>}</div>
        <div className="panel"><h2>Highest priority</h2><p className="hint">Scored on age, amount, escalation, missing lawyer, overdue follow-up and documents.</p>
          {d.priority.length ? <table className="tight"><tbody>{d.priority.map(c => <tr key={c.id}><td><CaseLink c={c} /></td><td><RiskPill risk={c.risk} /></td><td className="muted" style={{ whiteSpace: 'normal', fontSize: 13 }}>{c.risk.why.slice(0, 2).map(w => w.reason).join(', ')}</td></tr>)}</tbody></table> : <p className="hint">Nothing urgent.</p>}</div>
        {!lawyer && <>
          <div className="panel"><h2>Waiting for approval</h2>
            {d.approvals.length ? <table className="tight"><tbody>{d.approvals.map(a => <tr key={a.id}><td><Link to={`/cases/${a.case_id}`}><Stamp>{a.case_no}</Stamp></Link></td><td>{{ dispute_payment: 'Dispute payment', cost_change: 'Change to amounts', lawyer_fee: `Fee: ${a.lawyer_name || ''}` }[a.type]}</td><td className="n"><b>{inr(a.amount)}</b></td></tr>)}</tbody></table> : <p className="hint">Nothing waiting.</p>}</div>
          <div className="panel"><h2>Lien / freeze removal pending</h2>
            {d.removal.length ? <table className="tight"><tbody>{d.removal.slice(0, 8).map(c => <tr key={c.id}><td><CaseLink c={c} /> {c.escalate && <span className="pill red">Escalate</span>}</td><td>{c.bankName}</td><td>{actionText(c)}</td><td className="n">{c.daysWaiting} days</td></tr>)}</tbody></table> : <p className="hint">Nothing pending.</p>}</div>
          <div className="panel"><h2>Open case ageing</h2><table className="tight"><tbody>{d.ages.map(a => <tr key={a.label}><td>{a.label}</td><td className="n"><b>{a.count}</b></td><td className="n">{inr(a.disputed)}</td></tr>)}</tbody></table></div>
          <div className="panel"><h2>Waiting for a lawyer</h2>
            {d.noLawyer.length ? <table className="tight"><tbody>{d.noLawyer.map(c => <tr key={c.id}><td><CaseLink c={c} /></td><td>{c.customerName}</td><td className="n">{c.ageDays} days</td></tr>)}</tbody></table> : <p className="hint">Every open case has a lawyer.</p>}</div>
          {d.promises.length > 0 && <div className="panel"><h2>Client payments promised</h2><table className="tight"><tbody>{d.promises.map(p => <tr key={p.id}><td><Link to={`/customers/${p.customerId}`}>{p.customerName}</Link></td><td className={p.date < t ? 'red' : ''}>{p.date < t ? 'Missed, ' : ''}{fmtD(p.date)}</td><td className="n">{inr(p.amount)}</td></tr>)}</tbody></table></div>}
          {d.health && <div className="panel"><h2>Data health</h2><table className="tight"><tbody>{[
            ['Bank accounts without NOC emails', d.health.banks_without_emails, '/banks'], ['Open cases without officer contact', d.health.cases_without_officer, '/cases'],
            ['Cases over 30 days with no documents', d.health.old_cases_without_docs, '/cases?quick=docs'], ['Solved cases without proof', d.health.solved_without_proof, '/cases?status=Solved'],
            ['Open cases without a follow-up date', d.health.open_without_followup, '/cases'], ['Lawyers without a login', d.health.lawyers_without_login, '/staff']
          ].map(([l, n, to]) => <tr key={l}><td>{l}</td><td className={`n ${n ? 'amber' : 'green'}`}><b>{n}</b></td><td>{n ? <Link to={to}>Open</Link> : '✓'}</td></tr>)}</tbody></table></div>}
        </>}
      </div>
      {lawyer && <p className="hint">Status of your cases: <StatusPill s="Under legal" /> means you’re working on it.</p>}
    </>
  );
}
