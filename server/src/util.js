import { query } from './db.js';

export const ROLES = ['admin', 'ops', 'legal', 'ceo', 'lawyer', 'customer'];
export const STATUSES = ['Open', 'Under legal', 'Solved', 'Closed'];
export const ACTIONS = ['Debit freeze', 'Lien', 'Not marked yet'];
export const LEVELS = ['Layer 1', 'Layer 2', 'Layer 3', 'Layer 4+'];
export const CHECKLIST = ['Complaint / NCRP acknowledgement', 'Police or court notice', 'ID or KYC document', 'Settlement / payment proof', 'Lien or freeze removal letter'];
export const PROOF_TYPES = [...CHECKLIST, 'Bank statement', 'Lien or freeze letter', 'Lawyer invoice', 'Court order', 'Dispute payment proof', 'Recovery receipt', 'Other'];

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new HttpError(status, message); };

// Wrap async route handlers so thrown errors reach the error middleware.
export const h = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** What each role may do. Admin may do everything. */
export function can(user, action, settings = {}) {
  const r = user?.role;
  if (!r) return false;
  if (r === 'admin') return true;
  if (r === 'customer') return false;   // customers use only the portal API
  switch (action) {
    case 'case.create': return r !== 'lawyer';
    case 'case.ops': return r === 'ops';
    case 'case.legal': return r === 'ops' || r === 'legal';
    case 'case.solve': return r === 'ops' || r === 'legal';
    case 'recovery.add': return r === 'ops';
    case 'customer.manage': return r === 'ops';
    case 'customer.view': return r !== 'lawyer';
    case 'account.full': return r === 'ops';
    case 'approve.money': return r === 'ceo';            // dispute payments, cost changes
    case 'approve.fee': return r === 'legal';            // lawyer fees
    case 'lawyer.add': return (r === 'ops' && settings.opsCanAddLawyers !== false) || (r === 'legal' && !!settings.legalCanAddLawyers);
    case 'reports': return r !== 'lawyer';
    case 'audit': return r === 'ceo';
    default: return false;
  }
}

export const isOpen = status => status === 'Open' || status === 'Under legal';
export const mask = acct => (acct ? '••••' + String(acct).slice(-4) : '');
export const today = () => new Date().toISOString().slice(0, 10);
export const daysSince = d => (d ? Math.floor((Date.now() - new Date(d).getTime()) / 86400000) : 0);
export const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });

const DEFAULT_SETTINGS = {
  approvalLimit: 50000, escalationDays: 15, companyName: 'Trexo Global',
  autoAssign: 'off', stateMap: [], stateFallback: false,
  lawyerPick: true, opsCanAddLawyers: true, legalCanAddLawyers: false,
  digestEnabled: false, webhookUrl: '', webhookEvents: [], portalShowUnreported: false,
  inboxApproval: true,          // an email needs a second person to approve before it is applied
  customerAlerts: { reported: true, lien: true, reply: true, solved: true, released: true, promise: true }
};
export async function getSettings() {
  const { rows } = await query('SELECT value FROM settings WHERE key = $1', ['app']);
  return { ...DEFAULT_SETTINGS, ...(rows[0]?.value || {}) };
}
export async function saveSettings(value) {
  await query(`INSERT INTO settings(key, value) VALUES ('app', $1)
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [value]);
}

export async function addHistory(db, caseId, userId, text, type = 'edit', mentions = []) {
  await db.query('INSERT INTO case_history(case_id, user_id, type, text, mentions) VALUES ($1,$2,$3,$4,$5)', [caseId, userId, type, text, mentions]);
}

/** SQL fragment limiting which cases a user can see. Lawyers see only their own. */
export function accessClause(user, params, alias = 'c') {
  if (user.role !== 'lawyer') return 'TRUE';
  params.push(user.lawyer_id || -1);
  return `${alias}.lawyer_id = $${params.length}`;
}

export const isEscalated = (c, s) => c.status === 'Solved' && c.bank_release === 'Pending' && c.resolved_date && daysSince(c.resolved_date) > s.escalationDays;
export const ageOf = c => {
  const end = !isOpen(c.status) && c.resolved_date ? new Date(c.resolved_date) : new Date();
  return c.case_date ? Math.max(0, Math.floor((end - new Date(c.case_date)) / 86400000)) : 0;
};
export const spentOf = c => Number(c.lawyer_fees || 0) + Number(c.dispute_paid || 0) + Number(c.other_exp || 0);

/** Priority score 0-100 with the reasons behind it. */
export function riskOf(c, s, ctx = {}) {
  const why = [];
  const add = (n, t) => { if (n > 0) why.push([n, t]); };
  if (!isOpen(c.status) && c.bank_release !== 'Pending') return { score: 0, level: 'None', why };
  if (isOpen(c.status)) add(Math.min(30, Math.round(ageOf(c) / 3)), `${ageOf(c)} days old`);
  const d = Number(c.dispute_amount || 0);
  add(d >= 200000 ? 20 : d >= 50000 ? 12 : d >= 10000 ? 5 : 0, `${inr(d)} disputed`);
  if (isEscalated(c, s)) add(25, 'lien removal overdue');
  else if (c.status === 'Solved' && c.bank_release === 'Pending') add(10, 'lien removal pending');
  if (isOpen(c.status) && !c.lawyer_id) add(15, 'no lawyer');
  if (isOpen(c.status) && c.next_follow_up && c.next_follow_up < today()) add(15, 'follow-up overdue');
  if (isOpen(c.status) && !c.next_follow_up) add(5, 'no follow-up date');
  if (ctx.docPct !== undefined && ctx.docPct < 50) add(10, 'documents missing');
  if (ctx.pendingApproval) add(5, 'waiting for approval');
  if (ctx.repeatCount >= 3) add(10, 'customer has repeat complaints');
  const score = Math.min(100, why.reduce((a, [n]) => a + n, 0));
  return { score, level: score >= 60 ? 'High' : score >= 30 ? 'Medium' : 'Low', why: why.sort((a, b) => b[0] - a[0]).map(([n, t]) => ({ points: n, reason: t })) };
}

/** Convert a cases row (joined with bank + lawyer) into the API shape, masking the account where needed. */
export function caseDTO(c, user, s, ctx = {}) {
  return {
    id: c.id, caseNo: c.case_no, caseDate: c.case_date, platform: c.platform, country: c.country, state: c.state, city: c.city, area: c.area,
    policeStation: c.police_station, bankAccountId: c.bank_account_id, customerId: c.customer_id, customerName: c.customer_name, customerCode: c.customer_code || '', bankName: c.bank_name,
    accountNumber: can(user, 'account.full') ? c.account_number : mask(c.account_number), ifsc: c.ifsc,
    utr: c.utr, txnDate: c.txn_date, txnAmount: c.txn_amount, disputeAmount: c.dispute_amount,
    accountAction: c.account_action, lienMarked: !!c.account_action && c.account_action !== 'Not marked yet', frozenAmount: c.frozen_amount, actionDate: c.action_date,
    reportedToCustomer: !!c.reported_to_customer, reportedAt: c.reported_at, customerSeenAt: c.customer_seen_at || null, solvedByParty: c.solved_by_party || null,
    officerName: c.officer_name, officerPhone: c.officer_phone, officerEmail: c.officer_email,
    level: c.level, status: c.status, lawyerId: c.lawyer_id, lawyerName: c.lawyer_name || '', nextFollowUp: c.next_follow_up, notes: c.notes, incidentId: c.incident_id,
    lawyerFees: c.lawyer_fees, disputePaid: c.dispute_paid, otherExp: c.other_exp, otherExpNote: c.other_exp_note, settlementNote: c.settlement_note,
    resolvedDate: c.resolved_date, solvedAt: c.solved_at, bankRelease: c.bank_release, releaseDate: c.release_date, releaseNote: c.release_note,
    createdAt: c.created_at, updatedAt: c.updated_at,
    ageDays: ageOf(c), spent: spentOf(c), escalate: isEscalated(c, s), risk: riskOf(c, s, ctx),
    docPct: ctx.docPct, pendingApproval: !!ctx.pendingApproval
  };
}

export const CASE_SELECT = `
  SELECT c.*, COALESCE(cu.name, b.customer_name) AS customer_name, cu.code AS customer_code, cu.type AS customer_type,
         b.bank_name, b.account_number, b.ifsc, b.branch, l.name AS lawyer_name
  FROM cases c
  JOIN bank_accounts b ON b.id = c.bank_account_id
  LEFT JOIN customers cu ON cu.id = c.customer_id
  LEFT JOIN lawyers l ON l.id = c.lawyer_id`;

/** Extra per-case facts used by the list and detail views. */
export async function caseContext(ids) {
  if (!ids.length) return {};
  const [docs, appr, rep] = await Promise.all([
    query(`SELECT case_id, array_agg(DISTINCT label) AS labels FROM attachments WHERE case_id = ANY($1) GROUP BY case_id`, [ids]),
    query(`SELECT DISTINCT case_id FROM approvals WHERE case_id = ANY($1) AND status = 'Pending'`, [ids]),
    query(`SELECT c.id, (SELECT count(*) FROM cases x WHERE x.bank_account_id IN (SELECT id FROM bank_accounts WHERE lower(customer_name) = lower(b.customer_name))
              AND x.case_date >= current_date - 180)::int AS n
           FROM cases c JOIN bank_accounts b ON b.id = c.bank_account_id WHERE c.id = ANY($1)`, [ids])
  ]);
  const out = {};
  ids.forEach(id => { out[id] = { docPct: 0, pendingApproval: false, repeatCount: 0 }; });
  docs.rows.forEach(r => { out[r.case_id].docPct = Math.round(CHECKLIST.filter(l => r.labels.includes(l)).length / CHECKLIST.length * 100); });
  appr.rows.forEach(r => { out[r.case_id].pendingApproval = true; });
  rep.rows.forEach(r => { out[r.id].repeatCount = r.n; });
  return out;
}

export function parseMentionsText(text) {
  return [...new Set((String(text).match(/@([a-z0-9._-]{3,30})/gi) || []).map(x => x.slice(1).toLowerCase()))];
}
