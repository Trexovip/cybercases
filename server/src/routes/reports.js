import express from 'express';
import { query } from '../db.js';
import { customerTotals } from './customers.js';
import { h, fail, can, getSettings, isOpen, isEscalated, ageOf, riskOf, caseDTO, caseContext, CASE_SELECT, accessClause, today, daysSince } from '../util.js';

const r = express.Router();

async function scopedCases(user) {
  const p = []; const w = accessClause(user, p);
  return (await query(`${CASE_SELECT} WHERE ${w}`, p)).rows;
}
const sum = (arr, f) => arr.reduce((a, x) => a + Number(f(x) || 0), 0);
const spent = c => Number(c.lawyer_fees) + Number(c.dispute_paid) + Number(c.other_exp);

/* ---------- dashboard (role-aware) ---------- */
r.get('/dashboard', h(async (req, res) => {
  const s = await getSettings();
  const cs = await scopedCases(req.user);
  const ctx = await caseContext(cs.map(c => c.id));
  const dto = c => caseDTO(c, req.user, s, ctx[c.id]);
  const open = cs.filter(c => isOpen(c.status));
  const in7 = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  const followUps = open.filter(c => c.next_follow_up && c.next_follow_up <= in7).sort((a, b) => a.next_follow_up.localeCompare(b.next_follow_up)).slice(0, 12).map(dto);
  const months = [];
  for (let i = 5; i >= 0; i--) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i); const k = d.toISOString().slice(0, 7); months.push({ month: k, filed: cs.filter(c => String(c.case_date).startsWith(k)).length, solved: cs.filter(c => String(c.resolved_date || '').startsWith(k)).length }); }
  const statusCounts = Object.fromEntries(['Open', 'Under legal', 'Solved', 'Closed'].map(k => [k, cs.filter(c => c.status === k).length]));
  const priority = cs.map(c => [c, riskOf(c, s, ctx[c.id])]).filter(([, rk]) => rk.score > 0).sort((a, b) => b[1].score - a[1].score).slice(0, 8).map(([c]) => dto(c));
  const base = {
    totals: { cases: cs.length, open: open.length, disputed: sum(cs, c => c.dispute_amount), held: sum(open, c => c.frozen_amount), spent: sum(cs, spent) },
    followUps, months, statusCounts, priority,
    overdueFollowUps: open.filter(c => c.next_follow_up && c.next_follow_up < today()).length
  };
  if (req.user.role === 'lawyer') {
    const pool = s.lawyerPick ? (await query(`SELECT count(*)::int AS n FROM cases WHERE lawyer_id IS NULL AND status IN ('Open','Under legal')`)).rows[0].n : 0;
    return res.json({ ...base, poolCount: pool });
  }
  const rec = (await query('SELECT coalesce(sum(inr_value),0) AS v FROM recoveries')).rows[0].v;
  const ages = [['0 to 30 days', 0, 30], ['31 to 60 days', 31, 60], ['61 to 90 days', 61, 90], ['Over 90 days', 91, 1e9]].map(([label, lo, hi]) => { const a = open.filter(c => ageOf(c) >= lo && ageOf(c) <= hi); return { label, count: a.length, disputed: sum(a, c => c.dispute_amount) }; });
  const removal = cs.filter(c => c.status === 'Solved' && c.bank_release === 'Pending').sort((a, b) => String(a.resolved_date).localeCompare(String(b.resolved_date))).map(c => ({ ...dto(c), daysWaiting: daysSince(c.resolved_date) }));
  const approvals = (await query(`SELECT a.id, a.type, a.amount, a.case_id, c.case_no, l.name AS lawyer_name FROM approvals a JOIN cases c ON c.id = a.case_id LEFT JOIN lawyers l ON l.id = c.lawyer_id WHERE a.status = 'Pending' ORDER BY a.requested_at`)).rows;
  const promises = (await query(`SELECT * FROM promises WHERE status = 'Due' AND date <= current_date + 7 ORDER BY date LIMIT 10`)).rows.map(p => ({ id: p.id, customerId: p.customer_id, customerName: p.customer_name, date: p.date, amount: p.amount }));
  const health = req.user.role === 'admin' ? (await query(`SELECT
      (SELECT count(*) FROM bank_accounts b WHERE NOT EXISTS (SELECT 1 FROM bank_emails e WHERE e.bank_account_id = b.id))::int AS banks_without_emails,
      (SELECT count(*) FROM cases WHERE status IN ('Open','Under legal') AND officer_phone = '' AND officer_email = '')::int AS cases_without_officer,
      (SELECT count(*) FROM cases c WHERE status IN ('Open','Under legal') AND case_date < current_date - 30 AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.case_id = c.id))::int AS old_cases_without_docs,
      (SELECT count(*) FROM cases c WHERE status = 'Solved' AND NOT EXISTS (SELECT 1 FROM attachments a WHERE a.case_id = c.id AND a.created_at >= c.solved_at))::int AS solved_without_proof,
      (SELECT count(*) FROM cases WHERE status IN ('Open','Under legal') AND next_follow_up IS NULL)::int AS open_without_followup,
      (SELECT count(*) FROM lawyers l WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.lawyer_id = l.id))::int AS lawyers_without_login`)).rows[0] : null;
  res.json({ ...base, totals: { ...base.totals, recovered: rec, toRecover: base.totals.spent - rec, notReported: cs.filter(c => !c.reported_to_customer).length, lienNotMarked: open.filter(c => c.account_action === 'Not marked yet').length, solvedByCustomer: cs.filter(c => c.solved_by_party === 'customer').length }, ages, removal, escalations: removal.filter(c => c.escalate).length,
    noLawyer: open.filter(c => !c.lawyer_id).sort((a, b) => ageOf(b) - ageOf(a)).slice(0, 8).map(dto), approvals, promises, health });
}));

/* ---------- calendar: follow-ups, hearings and client payment promises for a month ---------- */
r.get('/calendar', h(async (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : new Date().toISOString().slice(0, 7);
  const p = [month + '-01']; const acc = accessClause(req.user, p);
  const { rows } = await query(`SELECT c.id, c.case_no, c.next_follow_up, c.status, COALESCE(cu.name, b.customer_name) AS customer_name, l.name AS lawyer_name FROM cases c LEFT JOIN customers cu ON cu.id = c.customer_id
    JOIN bank_accounts b ON b.id = c.bank_account_id LEFT JOIN lawyers l ON l.id = c.lawyer_id
    WHERE c.status IN ('Open','Under legal') AND c.next_follow_up >= $1::date AND c.next_follow_up < ($1::date + interval '1 month') AND ${acc}`, p);
  const promises = req.user.role === 'lawyer' ? [] : (await query(`SELECT id, customer_id, customer_name, date, amount FROM promises WHERE status = 'Due' AND date >= $1::date AND date < ($1::date + interval '1 month')`, [month + '-01'])).rows;
  res.json({ month, events: [
    ...rows.map(c => ({ date: c.next_follow_up, kind: 'followup', caseId: c.id, caseNo: c.case_no, title: c.lawyer_name || 'No lawyer', customer: req.user.role === 'lawyer' ? '' : c.customer_name, overdue: c.next_follow_up < today() })),
    ...promises.map(p => ({ date: p.date, kind: 'promise', customerId: p.customer_id, customer: p.customer_name, amount: p.amount, title: p.customer_name, overdue: p.date < today() }))
  ] });
}));

/* ---------- customer ledger ---------- */
/* ---------- customer report: dispute, paid and recovered per customer ---------- */
r.get('/customers', h(async (req, res) => {
  if (!can(req.user, 'reports')) fail(403, 'Not available.');
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const from = DATE.test(req.query.from || '') ? req.query.from : null, to = DATE.test(req.query.to || '') ? req.query.to : null;
  let rows = await customerTotals({ from, to });
  if (req.query.type) rows = rows.filter(x => x.type === req.query.type);
  if (req.query.active !== 'all') rows = rows.filter(x => x.active || x.cases);
  const keys = ['cases', 'open', 'solvedByCustomer', 'solvedByUs', 'disputed', 'held', 'disputePaid', 'fees', 'other', 'paid', 'recovered', 'balance', 'notReported', 'lienMarked'];
  const totals = Object.fromEntries(keys.map(k => [k, rows.reduce((a, x) => a + Number(x[k] || 0), 0)]));
  res.json({ from, to, rows: rows.sort((a, b) => b.disputed - a.disputed), totals });
}));
// Kept for older screens: same data as the customer report without a date range.
r.get('/ledger', h(async (req, res) => {
  if (!can(req.user, 'reports')) fail(403, 'Not available.');
  res.json((await customerTotals()).map(x => ({ ...x, spent: x.paid, due: x.balance })).sort((a, b) => b.due - a.due));
}));

/* ---------- grouped reports ---------- */
const GROUPS = { status: c => c.status, state: c => c.state, bank: c => c.bank_name, platform: c => c.platform, level: c => c.level, lawyer: c => c.lawyer_name || 'No lawyer', action: c => c.account_action };
r.get('/groups', h(async (req, res) => {
  if (!can(req.user, 'reports')) fail(403, 'Not available.');
  const s = await getSettings();
  let cs = await scopedCases(req.user);
  const { from, to } = req.query;
  if (from) cs = cs.filter(c => c.case_date >= from);
  if (to) cs = cs.filter(c => c.case_date <= to);
  const out = {};
  for (const [k, fn] of Object.entries(GROUPS)) {
    const m = new Map();
    cs.forEach(c => { const key = fn(c) || 'Not set'; if (!m.has(key)) m.set(key, { key, cases: 0, open: 0, disputed: 0, held: 0, spent: 0, resolved: 0, resolveDays: 0 }); const x = m.get(key); x.cases++; x.disputed += Number(c.dispute_amount); x.spent += spent(c); if (isOpen(c.status)) { x.open++; x.held += Number(c.frozen_amount); } else { x.resolved++; x.resolveDays += ageOf(c); } });
    out[k] = [...m.values()].map(x => ({ ...x, avgDaysToResolve: x.resolved ? Math.round(x.resolveDays / x.resolved) : null })).sort((a, b) => b.disputed - a.disputed);
  }
  const removed = cs.filter(c => c.bank_release === 'Removed' && c.release_date && c.resolved_date);
  const byBankRelease = {};
  cs.filter(c => !isOpen(c.status) && c.bank_release !== 'NA').forEach(c => { const x = byBankRelease[c.bank_name] = byBankRelease[c.bank_name] || { bank: c.bank_name, solved: 0, removed: 0, pending: 0, held: 0, days: 0 }; x.solved++; if (c.bank_release === 'Removed') { x.removed++; if (c.release_date) x.days += daysSince(c.resolved_date) - daysSince(c.release_date); } else { x.pending++; x.held += Number(c.frozen_amount); } });
  const resolved = cs.filter(c => !isOpen(c.status));
  res.json({ groups: out, release: Object.values(byBankRelease).map(x => ({ ...x, avgDaysToRemove: x.removed ? Math.round(x.days / x.removed) : null })),
    summary: { cases: cs.length, disputed: sum(cs, c => c.dispute_amount), spent: sum(cs, spent), resolutionRate: cs.length ? Math.round(resolved.length / cs.length * 100) : 0, avgDaysToResolve: resolved.length ? Math.round(sum(resolved, ageOf) / resolved.length) : null, removedCount: removed.length } });
}));

r.get('/payables', h(async (req, res) => {
  if (!can(req.user, 'reports')) fail(403, 'Not available.');
  const { rows } = await query(`SELECT l.name, sum(a.amount) FILTER (WHERE a.status = 'Pending') AS pending, sum(a.amount) FILTER (WHERE a.status = 'Approved') AS unpaid,
      count(*) FILTER (WHERE a.status = 'Approved')::int AS unpaid_count, sum(a.amount) FILTER (WHERE a.status = 'Paid') AS paid
    FROM approvals a JOIN cases c ON c.id = a.case_id JOIN lawyers l ON l.id = c.lawyer_id WHERE a.type = 'lawyer_fee' GROUP BY l.name ORDER BY unpaid DESC NULLS LAST`);
  res.json(rows.map(x => ({ lawyer: x.name, pending: x.pending || 0, unpaid: x.unpaid || 0, unpaidCount: x.unpaid_count, paid: x.paid || 0 })));
}));

/* ---------- audit log ---------- */
r.get('/audit', h(async (req, res) => {
  if (!can(req.user, 'audit')) fail(403, 'Only Admin and CEO can see the audit log.');
  const p = []; const w = [];
  if (req.query.q) { p.push(`%${String(req.query.q).toLowerCase()}%`); w.push(`(lower(h.text) LIKE $${p.length} OR lower(c.case_no) LIKE $${p.length})`); }
  if (req.query.from) { p.push(req.query.from); w.push(`h.created_at >= $${p.length}::date`); }
  if (req.query.to) { p.push(req.query.to); w.push(`h.created_at < $${p.length}::date + 1`); }
  const { rows } = await query(`SELECT h.id, h.text, h.type, h.created_at, u.name AS user_name, c.id AS case_id, c.case_no FROM case_history h JOIN cases c ON c.id = h.case_id LEFT JOIN users u ON u.id = h.user_id
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY h.created_at DESC LIMIT 1000`, p);
  res.json(rows.map(x => ({ id: x.id, at: x.created_at, by: x.user_name, caseId: x.case_id, caseNo: x.case_no, text: x.text, type: x.type })));
}));

/* ---------- notifications ---------- */
r.get('/notifications', h(async (req, res) => {
  const since = req.query.since || new Date(Date.now() - 7 * 86400000).toISOString();
  const p = [req.user.id, since]; const acc = accessClause(req.user, p);
  const [mentions, feed] = await Promise.all([
    query(`SELECT h.id, h.text, h.created_at, c.id AS case_id, c.case_no, u.name AS user_name FROM case_history h JOIN cases c ON c.id = h.case_id LEFT JOIN users u ON u.id = h.user_id WHERE $1 = ANY(h.mentions) AND h.created_at > $2 AND ${acc} ORDER BY h.created_at DESC LIMIT 20`, p),
    query(`SELECT h.id, h.text, h.created_at, c.id AS case_id, c.case_no, u.name AS user_name FROM case_history h JOIN cases c ON c.id = h.case_id LEFT JOIN users u ON u.id = h.user_id WHERE h.user_id IS DISTINCT FROM $1 AND h.user_id IS NOT NULL AND h.created_at > $2 AND ${acc} ORDER BY h.created_at DESC LIMIT 25`, p)
  ]);
  const action = mentions.rows.map(m => ({ caseId: m.case_id, caseNo: m.case_no, text: `${m.user_name || 'Someone'} mentioned you: ${m.text.slice(0, 90)}` }));
  const types = [can(req.user, 'approve.money') && "'dispute_payment','cost_change'", can(req.user, 'approve.fee') && "'lawyer_fee'"].filter(Boolean).join(',');
  if (types) (await query(`SELECT a.case_id, c.case_no, a.type, a.amount FROM approvals a JOIN cases c ON c.id = a.case_id WHERE a.status = 'Pending' AND a.type IN (${types}) AND a.requested_by IS DISTINCT FROM $1`, [req.user.id])).rows
    .forEach(a => action.push({ caseId: a.case_id, caseNo: a.case_no, text: `Approve ${a.type.replace('_', ' ')} of ₹${Number(a.amount).toLocaleString('en-IN')}` }));
  let inboxNew = 0;
  if (req.user.role !== 'lawyer') {
    const p2 = []; const acc2 = accessClause(req.user, p2);
    (await query(`SELECT m.case_id, c.case_no, m.kind, cu.name AS customer FROM case_messages m JOIN cases c ON c.id = m.case_id JOIN customers cu ON cu.id = m.customer_id
      WHERE m.from_customer AND m.read_at IS NULL AND ${acc2} ORDER BY m.created_at DESC LIMIT 20`, p2)).rows
      .forEach(m => action.push({ caseId: m.case_id, caseNo: m.case_no, text: m.kind === 'settled' ? `${m.customer} says they settled this case. Check and mark it solved by the customer` : `New message from ${m.customer}` }));
    const ib = (await query(`SELECT count(*) FILTER (WHERE status = 'new')::int AS unclaimed, count(*) FILTER (WHERE status = 'pending' AND submitted_by IS DISTINCT FROM $1)::int AS approve FROM inbox_items`, [req.user.id])).rows[0];
    inboxNew = ib.unclaimed + (['admin', 'ops', 'legal'].includes(req.user.role) ? ib.approve : 0);
    if (ib.unclaimed && req.user.role !== 'ceo') action.push({ path: '/inbox', text: `${ib.unclaimed} unclaimed email${ib.unclaimed > 1 ? 's' : ''}. Map ${ib.unclaimed > 1 ? 'them' : 'it'} to a customer and check the details` });
    if (ib.approve && ['admin', 'ops', 'legal'].includes(req.user.role)) action.push({ path: '/inbox?status=pending', text: `${ib.approve} email${ib.approve > 1 ? 's' : ''} waiting for your approval` });
    if (can(req.user, 'recovery.add')) (await query(`SELECT m.customer_id, m.amount, m.mode, cu.name AS customer FROM case_messages m JOIN customers cu ON cu.id = m.customer_id WHERE m.kind = 'payment' AND m.read_at IS NULL ORDER BY m.created_at DESC LIMIT 20`)).rows
      .forEach(m => action.push({ customerId: m.customer_id, text: `${m.customer} reported a payment of ${Number(m.amount).toLocaleString('en-IN')} ${m.mode === 'USDT' ? 'USDT' : 'by ' + m.mode}. Check it and record it under Recoveries` }));
  }
  res.json({ inboxNew, action, feed: feed.rows.map(f => ({ caseId: f.case_id, caseNo: f.case_no, text: f.text, at: f.created_at, by: f.user_name })) });
}));

export default r;
