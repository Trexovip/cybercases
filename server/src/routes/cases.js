import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { h, fail, can, isOpen, getSettings, addHistory, accessClause, caseDTO, CASE_SELECT, caseContext, ACTIONS, LEVELS, CHECKLIST, inr, parseMentionsText, isEscalated, today } from '../util.js';
import { letterText, LETTERS } from '../letters.js';
import { emit } from '../webhooks.js';
import { sendMail, emailEnabled } from '../mailer.js';
import { MSG_SELECT, msgDTO } from './portal.js';
import { alertCase, later } from '../notify.js';

const r = express.Router();

/* ---------- validation ---------- */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const optDate = z.preprocess(v => (v === '' || v == null ? null : v), z.string().regex(DATE, 'Use dates as YYYY-MM-DD.').nullable());
const str = (max = 300) => z.preprocess(v => (v == null ? '' : String(v).trim()), z.string().max(max));
const money = z.preprocess(v => (v === '' || v == null ? 0 : Number(String(v).replace(/[₹,\s]/g, ''))), z.number().min(0, 'Amounts can’t be negative.'));
const optId = z.preprocess(v => (v === '' || v == null ? null : Number(v)), z.number().int().positive().nullable());

const FIELDS = {
  caseNo: ['case_no', str(60)], caseDate: ['case_date', z.string().regex(DATE, 'Enter the case date.')], platform: ['platform', str()], country: ['country', str()],
  state: ['state', str()], city: ['city', str()], area: ['area', str()], policeStation: ['police_station', str()],
  bankAccountId: ['bank_account_id', z.coerce.number().int().positive('Select the bank account.')], utr: ['utr', str(60)], txnDate: ['txn_date', optDate],
  txnAmount: ['txn_amount', money], disputeAmount: ['dispute_amount', money], accountAction: ['account_action', z.enum(ACTIONS)], frozenAmount: ['frozen_amount', money],
  actionDate: ['action_date', optDate], officerName: ['officer_name', str()], officerPhone: ['officer_phone', str(40)],
  officerEmail: ['officer_email', z.preprocess(v => (v == null ? '' : String(v).trim()), z.string().email('Check the officer email address.').or(z.literal('')))],
  level: ['level', z.enum(LEVELS)], status: ['status', z.enum(['Open', 'Under legal'])], lawyerId: ['lawyer_id', optId], nextFollowUp: ['next_follow_up', optDate], notes: ['notes', str(5000)]
};
const OPS_FIELDS = ['caseNo', 'caseDate', 'platform', 'country', 'state', 'city', 'area', 'policeStation', 'bankAccountId', 'utr', 'txnDate', 'txnAmount', 'disputeAmount', 'accountAction', 'frozenAmount', 'actionDate', 'officerName', 'officerPhone', 'officerEmail'];
const LEGAL_FIELDS = ['level', 'status', 'lawyerId', 'nextFollowUp', 'notes'];
const LABELS = { caseNo: 'Case number', caseDate: 'Case date', platform: 'Platform', country: 'Country', state: 'State', city: 'City', area: 'Area', policeStation: 'Police station', bankAccountId: 'Bank account', utr: 'UTR', txnDate: 'Transaction date', txnAmount: 'Transaction amount', disputeAmount: 'Dispute amount', accountAction: 'Debit freeze / lien', frozenAmount: 'Held amount', actionDate: 'Marked on', officerName: 'Officer name', officerPhone: 'Officer number', officerEmail: 'Officer email', level: 'Dispute level', status: 'Status', lawyerId: 'Lawyer', nextFollowUp: 'Follow-up date', notes: 'Notes' };

function parseFields(body, keys, { partial }) {
  const out = {};
  for (const k of keys) {
    if (!(k in body)) { if (!partial && ['caseNo', 'caseDate', 'bankAccountId', 'disputeAmount'].includes(k)) fail(400, `${LABELS[k]} is required.`); continue; }
    out[k] = FIELDS[k][1].parse(body[k]);
  }
  if ('caseNo' in out && out.caseNo.length < 3) fail(400, 'Enter the case or ACK number.');
  if (!partial && !(out.disputeAmount > 0)) fail(400, 'Enter the dispute amount.');
  return out;
}
const costSchema = z.object({
  resolvedDate: z.string().regex(DATE, 'Enter the date the case was solved.'), lawyerFees: money, disputePaid: money, otherExp: money,
  otherExpNote: str(300).optional().default(''), settlementNote: str(500).optional().default(''),
  solvedBy: z.enum(['company', 'customer']).optional().default('company')
});
// When the customer solves the case themselves there are no legal fees.
const normaliseCosts = x => (x.solvedBy === 'customer' ? { ...x, lawyerFees: 0 } : x);
const yes = v => v === true || v === 'true' || v === 'yes' || v === 'Yes';

/* ---------- helpers ---------- */
async function loadCase(id, user, db = { query }) {
  const { rows } = await db.query(`${CASE_SELECT} WHERE c.id = $1`, [id]);
  const c = rows[0];
  if (!c) fail(404, 'Case not found.');
  if (user.role === 'lawyer' && c.lawyer_id !== user.lawyer_id) fail(403, 'This case isn’t assigned to you.');
  return c;
}
async function autoLawyer(c, s) {
  if (s.autoAssign === 'off' || c.lawyer_id) return null;
  if (s.autoAssign === 'state') {
    const m = (s.stateMap || []).find(x => x.state && x.state.toLowerCase() === String(c.state || '').toLowerCase());
    if (m) return Number(m.lawyerId);
    if (!s.stateFallback) return null;
  }
  const { rows } = await query(`SELECT l.id FROM lawyers l LEFT JOIN cases c ON c.lawyer_id = l.id AND c.status IN ('Open','Under legal')
                                GROUP BY l.id, l.name ORDER BY count(c.id), l.name LIMIT 1`);
  return rows[0]?.id || null;
}
async function applySolve(db, c, x, userId, note) {
  x = normaliseCosts({ solvedBy: 'company', ...x });
  const total = x.lawyerFees + x.disputePaid + x.otherExp;
  await db.query(`UPDATE cases SET status = 'Solved', resolved_date = $2, lawyer_fees = $3, dispute_paid = $4, other_exp = $5, other_exp_note = $6, settlement_note = $7,
                  solved_at = now(), solved_by = $8, next_follow_up = NULL, bank_release = $9, solved_by_party = $10, updated_at = now() WHERE id = $1`,
    [c.id, x.resolvedDate, x.lawyerFees, x.disputePaid, x.otherExp, x.otherExpNote, x.settlementNote, userId, c.account_action && c.account_action !== 'Not marked yet' ? 'Pending' : 'NA', x.solvedBy]);
  await addHistory(db, c.id, userId, `${note ? note + '. ' : ''}${x.solvedBy === 'customer' ? 'Case marked solved by the customer, no legal fees' : 'Case marked solved'}, total cost ${inr(total)}`);
  emit('case.solved', { caseId: c.id, caseNo: c.case_no, totalCost: total, disputePaid: x.disputePaid, solvedOn: x.resolvedDate });
}
export { applySolve };

/* ---------- list, facets, pool ---------- */
const SORTS = { caseNo: 'c.case_no', caseDate: 'c.case_date', customerName: 'cu.name', disputeAmount: 'c.dispute_amount', status: 'c.status', age: 'c.case_date', lawyer: 'l.name', createdAt: 'c.created_at' };

r.get('/', h(async (req, res) => {
  const s = await getSettings();
  const p = []; const where = [accessClause(req.user, p)];
  const add = (sql, v) => { p.push(v); where.push(sql.replace('?', `$${p.length}`)); };
  const { q, status, lawyer, bank, state, level, quick, customer, reported, solvedBy } = req.query;
  if (q) { p.push(`%${String(q).toLowerCase()}%`); const n = `$${p.length}`; where.push(`(lower(c.case_no) LIKE ${n} OR lower(c.utr) LIKE ${n} OR lower(cu.name) LIKE ${n} OR lower(cu.code) LIKE ${n} OR lower(c.officer_name) LIKE ${n} OR lower(c.city) LIKE ${n} OR lower(c.state) LIKE ${n} OR lower(c.police_station) LIKE ${n} OR lower(coalesce(c.incident_id,'')) LIKE ${n})`); }
  if (status) add('c.status = ?', status);
  if (lawyer === '-') where.push('c.lawyer_id IS NULL'); else if (lawyer) add('c.lawyer_id = ?', Number(lawyer));
  if (bank) add('b.bank_name = ?', bank);
  if (state) add('c.state = ?', state);
  if (level) add('c.level = ?', level);
  if (customer) add('c.customer_id = ?', Number(customer));
  if (reported === 'yes') where.push('c.reported_to_customer'); else if (reported === 'no') where.push('NOT c.reported_to_customer');
  if (solvedBy === 'customer' || solvedBy === 'company') add('c.solved_by_party = ?', solvedBy);
  const open = `c.status IN ('Open','Under legal')`;
  if (quick === 'due') where.push(`${open} AND c.next_follow_up <= current_date + 7`);
  if (quick === 'esc') add(`c.status = 'Solved' AND c.bank_release = 'Pending' AND c.resolved_date < current_date - ?::int`, s.escalationDays);
  if (quick === 'appr') where.push(`EXISTS (SELECT 1 FROM approvals a WHERE a.case_id = c.id AND a.status = 'Pending')`);
  if (quick === 'notrep') where.push('NOT c.reported_to_customer');
  if (quick === 'nolien') where.push(`${open} AND c.account_action = 'Not marked yet'`);
  if (quick === 'nolaw') where.push(`${open} AND c.lawyer_id IS NULL`);
  if (quick === 'rem') where.push(`c.status = 'Solved' AND c.bank_release = 'Pending'`);
  if (quick === 'docs') add(`(SELECT count(DISTINCT label) FROM attachments a WHERE a.case_id = c.id AND a.label = ANY(?)) < ${CHECKLIST.length}`, CHECKLIST);
  const sortCol = SORTS[req.query.sort] || 'c.case_date';
  let dir = req.query.dir === 'asc' ? 'ASC' : 'DESC';
  if (req.query.sort === 'age') dir = dir === 'ASC' ? 'DESC' : 'ASC';
  const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 25));
  const page = Math.max(0, Number(req.query.page) || 0);
  const base = `FROM cases c JOIN bank_accounts b ON b.id = c.bank_account_id LEFT JOIN customers cu ON cu.id = c.customer_id LEFT JOIN lawyers l ON l.id = c.lawyer_id WHERE ${where.join(' AND ')}`;
  const [{ rows: [agg] }, { rows }] = await Promise.all([
    query(`SELECT count(*)::int AS total, coalesce(sum(c.dispute_amount),0) AS disputed ${base}`, p),
    query(`SELECT c.*, COALESCE(cu.name, b.customer_name) AS customer_name, cu.code AS customer_code, b.bank_name, b.account_number, b.ifsc, l.name AS lawyer_name ${base} ORDER BY ${sortCol} ${dir} NULLS LAST, c.id DESC LIMIT ${pageSize} OFFSET ${page * pageSize}`, p)
  ]);
  const ctx = await caseContext(rows.map(x => x.id));
  res.json({ rows: rows.map(c => caseDTO(c, req.user, s, ctx[c.id])), total: agg.total, disputed: agg.disputed, page, pageSize });
}));

r.get('/facets', h(async (req, res) => {
  const p = []; const w = accessClause(req.user, p);
  const { rows } = await query(`SELECT array_agg(DISTINCT b.bank_name) AS banks, array_agg(DISTINCT c.state) FILTER (WHERE c.state <> '') AS states,
     array_agg(DISTINCT c.officer_name) FILTER (WHERE c.officer_name <> '') AS officers
     FROM cases c JOIN bank_accounts b ON b.id = c.bank_account_id WHERE ${w}`, p);
  res.json({ banks: (rows[0].banks || []).sort(), states: (rows[0].states || []).sort(), officers: (rows[0].officers || []).sort() });
}));

r.get('/officers', h(async (req, res) => {
  if (req.user.role === 'lawyer') return res.json([]);
  const { rows } = await query(`SELECT DISTINCT ON (lower(officer_name)) officer_name AS name, officer_phone AS phone, officer_email AS email, police_station AS station
                                FROM cases WHERE officer_name <> '' ORDER BY lower(officer_name), updated_at DESC`);
  res.json(rows);
}));

// Unassigned open cases for lawyers to pick. Customer name and account details are left out.
r.get('/pool/list', h(async (req, res) => {
  const s = await getSettings();
  if (!s.lawyerPick) return res.json([]);
  const { rows } = await query(`SELECT c.id, c.case_no, c.case_date, c.city, c.state, c.platform, c.level, c.dispute_amount, c.account_action, c.frozen_amount, b.bank_name
                                FROM cases c JOIN bank_accounts b ON b.id = c.bank_account_id
                                WHERE c.lawyer_id IS NULL AND c.status IN ('Open','Under legal') ORDER BY c.case_date DESC LIMIT 500`);
  res.json(rows.map(c => ({ id: c.id, caseNo: c.case_no, caseDate: c.case_date, city: c.city, state: c.state, platform: c.platform, level: c.level, disputeAmount: c.dispute_amount, accountAction: c.account_action, frozenAmount: c.frozen_amount, bankName: c.bank_name })));
}));

/* ---------- detail ---------- */
r.get('/:id', h(async (req, res) => {
  const s = await getSettings();
  const c = await loadCase(req.params.id, req.user);
  const p = [c.id, c.utr || '', c.incident_id, c.bank_account_id, isOpen(c.status)];
  const acc = accessClause(req.user, p);
  const [emails, hist, atts, appr, rel, msgs, logins] = await Promise.all([
    query('SELECT email, tag FROM bank_emails WHERE bank_account_id = $1 ORDER BY id', [c.bank_account_id]),
    query(`SELECT h.id, h.type, h.text, h.created_at, h.user_id, u.name AS user_name FROM case_history h LEFT JOIN users u ON u.id = h.user_id WHERE h.case_id = $1 ORDER BY h.created_at DESC, h.id DESC LIMIT 300`, [c.id]),
    query(`SELECT a.id, a.label, a.original_name, a.mime, a.size, a.created_at, a.uploaded_by, a.shared_with_customer, u.role AS uploaded_by_role, u.name AS uploaded_by_name FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by WHERE a.case_id = $1 ORDER BY a.created_at`, [c.id]),
    query(`SELECT a.*, ru.name AS requested_by_name, du.name AS decided_by_name FROM approvals a LEFT JOIN users ru ON ru.id = a.requested_by LEFT JOIN users du ON du.id = a.decided_by WHERE a.case_id = $1 ORDER BY a.requested_at DESC`, [c.id]),
    query(`SELECT c.id, c.case_no, c.status, c.level, c.dispute_amount, c.utr, c.incident_id FROM cases c
           WHERE c.id <> $1 AND (($2::text <> '' AND c.utr = $2) OR ($3::text IS NOT NULL AND c.incident_id = $3) OR ($5::boolean AND c.bank_account_id = $4 AND c.status IN ('Open','Under legal'))) AND ${acc} LIMIT 50`, p),
    query(`${MSG_SELECT} WHERE m.case_id = $1 ORDER BY m.created_at, m.id`, [c.id]),
    query(`SELECT count(*)::int AS n FROM users WHERE role = 'customer' AND active AND customer_id = $1`, [c.customer_id])
  ]);
  // Opening the case marks the customer's messages as read for the team.
  if (can(req.user, 'case.legal') && msgs.rows.some(m => m.from_customer && !m.read_at)) await query('UPDATE case_messages SET read_at = now(), handled_by = $2 WHERE case_id = $1 AND from_customer AND read_at IS NULL', [c.id, req.user.id]);
  const ctx = (await caseContext([c.id]))[c.id];
  const labels = new Set(atts.rows.map(a => a.label));
  res.json({
    ...caseDTO(c, req.user, s, ctx), branch: c.branch,
    nocEmails: emails.rows,
    history: hist.rows.map(x => ({ id: x.id, type: x.type, text: x.text, at: x.created_at, by: x.user_name || null })),
    attachments: atts.rows.map(a => ({ id: a.id, label: a.label, name: a.original_name, mime: a.mime, size: a.size, at: a.created_at, by: a.uploaded_by_name, mine: a.uploaded_by === req.user.id, fromCustomer: a.uploaded_by_role === 'customer', shared: a.shared_with_customer, afterSolve: !!(c.solved_at && a.created_at >= c.solved_at) })),
    checklist: CHECKLIST.map(l => ({ label: l, done: labels.has(l) })),
    approvals: appr.rows.map(a => ({ id: a.id, type: a.type, status: a.status, amount: a.amount, payload: a.payload, reason: a.reason, requestedBy: a.requested_by_name, requestedByMe: a.requested_by === req.user.id, requestedAt: a.requested_at, decidedBy: a.decided_by_name, decidedAt: a.decided_at, decisionNote: a.decision_note, paidDate: a.paid_date })),
    related: rel.rows.map(x => ({ id: x.id, caseNo: x.case_no, status: x.status, level: x.level, disputeAmount: x.dispute_amount, why: c.incident_id && x.incident_id === c.incident_id ? 'Linked' : c.utr && x.utr === c.utr ? 'Same UTR' : 'Same account, also open' })),
    letters: LETTERS,
    portal: { logins: logins.rows[0].n, visible: !!c.reported_to_customer || !!s.portalShowUnreported, seenAt: c.customer_seen_at },
    messages: msgs.rows.map(m => msgDTO(m, s.companyName))
  });
}));

/* ---------- messages with the customer ---------- */
r.post('/:id/messages', h(async (req, res) => {
  if (!can(req.user, 'case.legal')) fail(403, 'You can’t message customers.');
  const { text } = z.object({ text: z.string().trim().min(2, 'Write a message.').max(3000) }).parse(req.body);
  const c = await loadCase(req.params.id, req.user);
  const s = await getSettings();
  if (!c.reported_to_customer && !s.portalShowUnreported) fail(400, 'The customer can’t see this case yet. Mark it as reported to the customer first.');
  await tx(async db => {
    await db.query('INSERT INTO case_messages(customer_id, case_id, user_id, from_customer, text) VALUES ($1,$2,$3,false,$4)', [c.customer_id, c.id, req.user.id, text]);
    await db.query('UPDATE case_messages SET read_at = COALESCE(read_at, now()), handled_by = COALESCE(handled_by, $2) WHERE case_id = $1 AND from_customer', [c.id, req.user.id]);
    await addHistory(db, c.id, req.user.id, `Message to customer: ${text}`, 'note');
  });
  later(() => alertCase(c.id, 'reply'));
  res.status(201).json({ ok: true });
}));

/* ---------- create / edit ---------- */
/** Registers a case. Used by Register case and when an approved email is applied. `inside(db, id)` runs in the same transaction. */
export async function createCase(body, user, inside = null) {
  const req = { body, user };
  const s = await getSettings();
  if (!can(req.user, 'case.create')) fail(403, 'You can’t register cases.');
  const f = parseFields(req.body, [...OPS_FIELDS, ...LEGAL_FIELDS], { partial: false });
  const bank = (await query('SELECT id, customer_id FROM bank_accounts WHERE id = $1', [f.bankAccountId])).rows[0];
  if (!bank) fail(400, 'That bank account doesn’t exist.');
  if (!bank.customer_id) fail(400, 'That bank account isn’t linked to a customer. Ask the admin to link it under Bank accounts.');
  if (req.body.customerId && Number(req.body.customerId) !== bank.customer_id) fail(400, 'That bank account belongs to a different customer.');
  const reported = yes(req.body.reportedToCustomer);
  const id = await tx(async db => {
    const cols = Object.keys(f).map(k => FIELDS[k][0]);
    const vals = Object.values(f);
    const auto = f.lawyerId ? null : await autoLawyer({ state: f.state, lawyer_id: f.lawyerId }, s);
    if (auto) { cols.push('lawyer_id'); vals.push(auto); if (!f.status || f.status === 'Open') { const i = cols.indexOf('status'); if (i >= 0) vals[i] = 'Under legal'; else { cols.push('status'); vals.push('Under legal'); } } }
    cols.push('created_by', 'customer_id', 'reported_to_customer', 'reported_at'); vals.push(req.user.id, bank.customer_id, reported, reported ? today() : null);
    const { rows } = await db.query(`INSERT INTO cases(${cols.join(',')}) VALUES (${vals.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`, vals);
    await addHistory(db, rows[0].id, req.user.id, 'Case registered', 'created');
    if (inside) await inside(db, rows[0].id);
    if (req.body.reconRowId) {
      await db.query(`UPDATE recon_rows SET resolved = true, case_id = $2, resolved_by = $3, resolved_at = now(), resolved_note = 'Case created' WHERE id = $1 AND category = 'no_case' AND NOT resolved`, [req.body.reconRowId, rows[0].id, req.user.id]);
    }
    if (auto) { const { rows: [l] } = await db.query('SELECT name FROM lawyers WHERE id = $1', [auto]); await addHistory(db, rows[0].id, req.user.id, `Auto-assigned to ${l?.name} (${s.autoAssign === 'state' ? 'by state' : 'balanced load'})`); }
    return rows[0].id;
  });
  const { rows: [n] } = await query(`SELECT b.customer_name, c.case_no, (SELECT count(*)::int FROM cases x JOIN bank_accounts bb ON bb.id = x.bank_account_id
      WHERE lower(bb.customer_name) = lower(b.customer_name) AND x.case_date >= current_date - 180) AS recent
    FROM cases c JOIN bank_accounts b ON b.id = c.bank_account_id WHERE c.id = $1`, [id]);
  emit('case.created', { caseId: id, caseNo: n.case_no, customer: n.customer_name, disputeAmount: f.disputeAmount, state: f.state || '' });
  if (n.recent >= 3) emit('customer.repeat_complaints', { customer: n.customer_name, complaintsLast180Days: n.recent, latestCaseNo: n.case_no });
  if (reported) later(() => alertCase(id, 'reported'));
  return id;
}

r.post('/', h(async (req, res) => {
  const { inboxId, ...body } = req.body || {};   // emails become cases only through the Inbox approval
  res.status(201).json({ id: await createCase(body, req.user) });
}));

r.patch('/:id', h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  const keys = [...(can(req.user, 'case.ops') ? OPS_FIELDS : []), ...(can(req.user, 'case.legal') ? LEGAL_FIELDS : [])];
  if (!keys.length) fail(403, 'You can’t edit case details.');
  const f = parseFields(req.body, keys, { partial: true });
  if (!isOpen(c.status)) delete f.status;
  const changed = Object.keys(f).filter(k => String(c[FIELDS[k][0]] ?? '') !== String(f[k] ?? ''));
  if (!changed.length) return res.json({ ok: true, changed: [] });
  await tx(async db => {
    const sets = changed.map((k, i) => `${FIELDS[k][0]} = $${i + 2}`);
    await db.query(`UPDATE cases SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, [c.id, ...changed.map(k => f[k])]);
    if (changed.includes('bankAccountId')) await db.query('UPDATE cases SET customer_id = (SELECT customer_id FROM bank_accounts WHERE id = $2) WHERE id = $1', [c.id, f.bankAccountId]);
    let lawyer = '';
    if (changed.includes('lawyerId') && f.lawyerId) lawyer = (await db.query('SELECT name FROM lawyers WHERE id = $1', [f.lawyerId])).rows[0]?.name || '';
    const text = changed.map(k => k === 'status' ? `Status ${c.status} to ${f.status}` : k === 'lawyerId' ? `Lawyer set to ${lawyer || 'none'}` : LABELS[k]).join(', ');
    await addHistory(db, c.id, req.user.id, `Updated: ${text}`);
  });
  res.json({ ok: true, changed });
}));

r.delete('/:id', h(async (req, res) => {
  if (req.user.role !== 'admin') fail(403, 'Only an admin can delete cases.');
  const { rows } = await query('SELECT stored_name FROM attachments WHERE case_id = $1', [req.params.id]);
  await query('DELETE FROM cases WHERE id = $1', [req.params.id]);
  const dir = process.env.UPLOAD_DIR || './uploads';
  rows.forEach(a => fs.unlink(path.join(dir, a.stored_name), () => {}));
  res.json({ ok: true });
}));

/* ---------- notes, picking ---------- */
r.post('/:id/notes', h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  const { text, followUp } = z.object({ text: str(1000), followUp: optDate.optional() }).parse(req.body);
  if (!text && !followUp) fail(400, 'Write an update or pick a follow-up date.');
  const names = parseMentionsText(text);
  const mentions = names.length ? (await query('SELECT id FROM users WHERE lower(username) = ANY($1) AND active AND role <> \'customer\'', [names])).rows.map(x => x.id) : [];
  await tx(async db => {
    if (followUp && isOpen(c.status)) await db.query('UPDATE cases SET next_follow_up = $2, updated_at = now() WHERE id = $1', [c.id, followUp]);
    await addHistory(db, c.id, req.user.id, [text, followUp ? `Next follow-up ${followUp}` : ''].filter(Boolean).join('. '), 'note', mentions);
  });
  res.json({ ok: true });
}));

r.post('/:id/pick', h(async (req, res) => {
  if (req.user.role !== 'lawyer') fail(403, 'Only lawyers pick cases.');
  const s = await getSettings();
  if (!s.lawyerPick) fail(403, 'Picking cases is switched off.');
  const ok = await tx(async db => {
    const { rows } = await db.query(`UPDATE cases SET lawyer_id = $1, status = CASE WHEN status = 'Open' THEN 'Under legal' ELSE status END, updated_at = now()
                                     WHERE id = $2 AND lawyer_id IS NULL AND status IN ('Open','Under legal') RETURNING id`, [req.user.lawyer_id, req.params.id]);
    if (!rows.length) return false;
    await addHistory(db, rows[0].id, req.user.id, `Picked by ${req.user.lawyer_name}`);
    return true;
  });
  if (!ok) fail(409, 'Another lawyer has already picked this case.');
  emit('case.picked', { caseId: Number(req.params.id), lawyer: req.user.lawyer_name });
  res.json({ ok: true });
}));

r.post('/:id/return', h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  if (req.user.role !== 'lawyer' || !isOpen(c.status)) fail(403, 'Only the assigned lawyer can return an open case.');
  await tx(async db => {
    await db.query('UPDATE cases SET lawyer_id = NULL, updated_at = now() WHERE id = $1', [c.id]);
    await addHistory(db, c.id, req.user.id, `Returned to available cases by ${req.user.lawyer_name}`);
  });
  res.json({ ok: true });
}));

/* ---------- solving workflow ---------- */
r.post('/:id/solve', h(async (req, res) => {
  const s = await getSettings();
  const c = await loadCase(req.params.id, req.user);
  if (!can(req.user, 'case.solve')) fail(403, 'You can’t mark cases solved.');
  if (!isOpen(c.status)) fail(400, 'This case is already solved.');
  const x = normaliseCosts(costSchema.parse(req.body));
  if (x.resolvedDate < c.case_date) fail(400, 'The solved date can’t be before the case date.');
  if (x.resolvedDate > today()) fail(400, 'The solved date can’t be in the future.');
  if (x.disputePaid > s.approvalLimit && !can(req.user, 'approve.money')) {
    await tx(async db => {
      await db.query(`INSERT INTO approvals(case_id, type, amount, payload, requested_by) VALUES ($1,'dispute_payment',$2,$3,$4)`, [c.id, x.disputePaid, { costs: x }, req.user.id]);
      await addHistory(db, c.id, req.user.id, `CEO approval requested for dispute payment of ${inr(x.disputePaid)} (limit ${inr(s.approvalLimit)})`, 'approval');
    });
    emit('approval.requested', { caseId: c.id, caseNo: c.case_no, type: 'dispute_payment', amount: x.disputePaid });
    return res.json({ ok: true, pendingApproval: true });
  }
  await tx(db => applySolve(db, c, x, req.user.id));
  later(() => alertCase(c.id, 'solved'));
  res.json({ ok: true });
}));

r.post('/:id/cost-change', h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  if (!can(req.user, 'case.solve')) fail(403, 'You can’t request changes to amounts.');
  if (isOpen(c.status)) fail(400, 'Only solved cases need a change request.');
  const x = normaliseCosts({ ...costSchema.extend({ reason: z.string().trim().min(3, 'Give a reason for the change.').max(500) }).parse(req.body), solvedBy: c.solved_by_party || 'company' });
  const old = { resolvedDate: c.resolved_date, lawyerFees: Number(c.lawyer_fees), disputePaid: Number(c.dispute_paid), otherExp: Number(c.other_exp), otherExpNote: c.other_exp_note || '', settlementNote: c.settlement_note || '' };
  const { reason, solvedBy, ...nw } = x;
  if (Object.keys(old).every(k => String(old[k] ?? '') === String(nw[k] ?? ''))) fail(400, 'Nothing has changed.');
  const total = o => o.lawyerFees + o.disputePaid + o.otherExp;
  await tx(async db => {
    await db.query(`INSERT INTO approvals(case_id, type, amount, payload, reason, requested_by) VALUES ($1,'cost_change',$2,$3,$4,$5)`, [c.id, total(nw), { old, new: nw }, reason, req.user.id]);
    await addHistory(db, c.id, req.user.id, `Change to amounts requested: total ${inr(total(old))} to ${inr(total(nw))}. Reason: ${reason}`, 'approval');
  });
  emit('approval.requested', { caseId: c.id, caseNo: c.case_no, type: 'cost_change', amount: total(nw), reason });
  res.json({ ok: true });
}));

r.post('/:id/release', h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  if (!can(req.user, 'case.solve')) fail(403, 'You can’t update the bank status.');
  if (isOpen(c.status)) fail(400, 'Mark the case solved first.');
  const x = z.object({ bankRelease: z.enum(['Pending', 'Removed', 'NA']), releaseDate: optDate.optional(), releaseNote: str(500).optional().default('') }).parse(req.body);
  if (x.bankRelease === 'Removed' && !x.releaseDate) fail(400, 'Enter the date the bank removed it.');
  const proof = (await query('SELECT 1 FROM attachments WHERE case_id = $1 AND created_at >= $2 LIMIT 1', [c.id, c.solved_at])).rows.length;
  if (!proof && !c.bank_release?.match(/Removed|NA/)) fail(400, 'Attach the settlement proof first.');
  const done = x.bankRelease !== 'Pending';
  const label = { Pending: 'Removal pending', Removed: 'Lien / freeze removed', NA: 'Nothing to remove' }[x.bankRelease];
  await tx(async db => {
    await db.query('UPDATE cases SET bank_release = $2, release_date = $3, release_note = $4, status = $5, updated_at = now() WHERE id = $1', [c.id, x.bankRelease, x.bankRelease === 'Removed' ? x.releaseDate : null, x.releaseNote, done ? 'Closed' : 'Solved']);
    await addHistory(db, c.id, req.user.id, `Bank status: ${label}${done ? ', case closed' : ''}`);
  });
  if (done) emit('case.closed', { caseId: c.id, caseNo: c.case_no, bankRelease: x.bankRelease, releaseDate: x.releaseDate || null });
  if (x.bankRelease === 'Removed' && c.bank_release !== 'Removed') later(() => alertCase(c.id, 'released'));
  res.json({ ok: true });
}));

r.post('/:id/reopen', h(async (req, res) => {
  if (req.user.role !== 'admin') fail(403, 'Only an admin can reopen a case.');
  const c = await loadCase(req.params.id, req.user);
  await tx(async db => {
    await db.query(`UPDATE cases SET status = 'Under legal', solved_at = NULL, bank_release = NULL, updated_at = now() WHERE id = $1`, [c.id]);
    await addHistory(db, c.id, req.user.id, 'Case reopened');
  });
  res.json({ ok: true });
}));

r.post('/:id/link', h(async (req, res) => {
  if (!can(req.user, 'case.ops')) fail(403, 'You can’t link cases.');
  const c = await loadCase(req.params.id, req.user);
  const inc = c.incident_id || 'INC-' + String(c.case_no).slice(-6);
  const ids = (await query(`SELECT id FROM cases WHERE id = $1 OR (utr <> '' AND utr = $2) OR (incident_id IS NOT NULL AND incident_id = $3) OR (bank_account_id = $4 AND status IN ('Open','Under legal'))`, [c.id, c.utr, c.incident_id, c.bank_account_id])).rows.map(x => x.id);
  await tx(async db => {
    for (const id of ids) {
      const { rowCount } = await db.query('UPDATE cases SET incident_id = $2, updated_at = now() WHERE id = $1 AND incident_id IS DISTINCT FROM $2', [id, inc]);
      if (rowCount) await addHistory(db, id, req.user.id, `Linked to incident ${inc}`);
    }
  });
  res.json({ ok: true, incidentId: inc, count: ids.length });
}));

/* ---------- lawyer fee ---------- */
r.post('/:id/fee', h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  if (!c.lawyer_id) fail(400, 'Assign a lawyer first.');
  const { amount, note } = z.object({ amount: money.refine(v => v > 0, 'Enter the fee amount.'), note: str(300).optional().default('') }).parse(req.body);
  const isLawyer = req.user.role === 'lawyer';
  if (!isLawyer && !can(req.user, 'approve.fee')) fail(403, 'You can’t record lawyer fees.');
  const existing = (await query(`SELECT 1 FROM approvals WHERE case_id = $1 AND type = 'lawyer_fee' AND status IN ('Pending','Approved','Paid')`, [c.id])).rows.length;
  if (existing) fail(409, 'This case already has a fee. Reject it first to propose a new one.');
  await tx(async db => {
    await db.query(`INSERT INTO approvals(case_id, type, status, amount, payload, requested_by, decided_by, decided_at) VALUES ($1,'lawyer_fee',$2,$3,$4,$5,$6,$7)`,
      [c.id, isLawyer ? 'Pending' : 'Approved', amount, { note, lawyerId: c.lawyer_id }, req.user.id, isLawyer ? null : req.user.id, isLawyer ? null : new Date()]);
    await addHistory(db, c.id, req.user.id, `${isLawyer ? 'Fee proposed' : 'Agreed fee recorded'}: ${inr(amount)}`, 'approval');
  });
  if (isLawyer) emit('approval.requested', { caseId: c.id, caseNo: c.case_no, type: 'lawyer_fee', amount });
  res.json({ ok: true });
}));

/* ---------- quick Yes/No updates: lien marked, reported to customer ---------- */
r.post('/:id/flags', h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  if (!can(req.user, 'case.legal')) fail(403, 'You can’t update this case.');
  const b = z.object({
    lienMarked: z.boolean().optional(), lienType: z.enum(['Lien', 'Debit freeze']).optional(), frozenAmount: money.optional(), actionDate: optDate.optional(),
    reportedToCustomer: z.boolean().optional(), reportedAt: optDate.optional()
  }).parse(req.body);
  const sets = [], vals = [c.id], notes = [];
  const set = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if (b.lienMarked !== undefined) {
    if (!isOpen(c.status)) fail(400, 'The case is solved. Record the bank’s removal of the lien under Solve the case instead.');
    if (b.lienMarked) {
      const type = b.lienType || (c.account_action !== 'Not marked yet' ? c.account_action : 'Lien');
      set('account_action', type);
      if (b.frozenAmount !== undefined) set('frozen_amount', b.frozenAmount);
      set('action_date', b.actionDate || c.action_date || today());
      notes.push(`Lien marked: Yes (${type}${b.frozenAmount ? ', ' + inr(b.frozenAmount) : ''})`);
    } else { set('account_action', 'Not marked yet'); set('frozen_amount', 0); set('action_date', null); notes.push('Lien marked: No'); }
  }
  if (b.reportedToCustomer !== undefined) {
    set('reported_to_customer', b.reportedToCustomer);
    set('reported_at', b.reportedToCustomer ? (b.reportedAt || today()) : null);
    notes.push(`Reported to customer: ${b.reportedToCustomer ? 'Yes' + (b.reportedAt && b.reportedAt !== today() ? ' on ' + b.reportedAt : '') : 'No'}`);
  }
  if (!sets.length) fail(400, 'Nothing to update.');
  await tx(async db => {
    await db.query(`UPDATE cases SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
    await addHistory(db, c.id, req.user.id, notes.join('. '));
  });
  const newlyReported = b.reportedToCustomer === true && !c.reported_to_customer;
  const newlyMarked = b.lienMarked === true && (!c.account_action || c.account_action === 'Not marked yet');
  // A case reported now already mentions the hold in its first alert's case page, so only one alert goes out.
  if (newlyReported) later(() => alertCase(c.id, 'reported'));
  else if (newlyMarked) later(() => alertCase(c.id, 'lien'));
  res.json({ ok: true });
}));

/* ---------- email from the case ---------- */
r.get('/:id/emails', h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  const { rows } = await query(`SELECT e.*, u.name AS sent_by_name FROM email_log e LEFT JOIN users u ON u.id = e.sent_by WHERE e.case_id = $1 ORDER BY e.created_at DESC LIMIT 50`, [c.id]);
  res.json({ enabled: emailEnabled(), log: rows.map(e => ({ id: e.id, to: e.to_addrs, subject: e.subject, status: e.status, at: e.created_at, by: e.sent_by_name })) });
}));

// Send a letter (or any message) by email. Recipients must be the bank's NOC emails, the officer's email, or typed by the user.
r.post('/:id/email', h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  const b = z.object({ to: z.array(z.string().trim().toLowerCase().email('Check the email addresses.')).min(1, 'Add at least one recipient.').max(10),
    subject: z.string().trim().min(3, 'Add a subject.').max(200), text: z.string().trim().min(10, 'The message is empty.').max(20000), ccMe: z.boolean().optional() }).parse(req.body);
  const cc = b.ccMe && req.user.email ? req.user.email : undefined;
  const r = await sendMail({ to: b.to, cc, subject: b.subject, text: b.text, caseId: c.id, userId: req.user.id });
  if (!r.ok) fail(502, r.error);
  await addHistory({ query }, c.id, req.user.id, `Email sent to ${b.to.join(', ')}: ${b.subject}`, 'note');
  res.json({ ok: true });
}));

/* ---------- transaction lookup by UTR (your own API) ---------- */
r.get('/lookup/utr/:utr', h(async (req, res) => {
  if (!can(req.user, 'case.create')) fail(403, 'Not allowed.');
  const url = process.env.TXN_LOOKUP_URL;
  if (!url) fail(503, 'Transaction lookup is not set up. Add TXN_LOOKUP_URL on the server.');
  const utr = String(req.params.utr).replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
  let data;
  try {
    const resp = await fetch(`${url}?utr=${encodeURIComponent(utr)}`, { headers: process.env.TXN_LOOKUP_TOKEN ? { Authorization: `Bearer ${process.env.TXN_LOOKUP_TOKEN}` } : {}, signal: AbortSignal.timeout(8000) });
    if (resp.status === 404) fail(404, 'No transaction found for this UTR.');
    if (!resp.ok) fail(502, `The transaction service answered ${resp.status}.`);
    data = await resp.json();
  } catch (e) { if (e.status) throw e; fail(502, 'Couldn’t reach the transaction service.'); }
  // Accept common field names from your API and map them to the case form.
  const pick = (...ks) => ks.map(k => data?.[k]).find(v => v !== undefined && v !== null && v !== '');
  const acct = String(pick('accountNumber', 'account_number', 'beneficiaryAccount', 'account') || '').replace(/\s/g, '');
  const bank = acct ? (await query(`SELECT id FROM bank_accounts WHERE regexp_replace(account_number, '\D', '', 'g') = regexp_replace($1, '\D', '', 'g') LIMIT 1`, [acct])).rows[0] : null;
  res.json({ utr, txnDate: String(pick('txnDate', 'transactionDate', 'date', 'created_at') || '').slice(0, 10), txnAmount: pick('amount', 'txnAmount', 'transactionAmount') ?? '',
    customerName: pick('customerName', 'merchantName', 'name') || '', accountNumber: acct, bankAccountId: bank?.id || null });
}));

/* ---------- letters ---------- */
r.get('/:id/letters/:type', h(async (req, res) => {
  if (!LETTERS[req.params.type]) fail(404, 'Unknown letter.');
  const s = await getSettings();
  const c = await loadCase(req.params.id, req.user);
  const [emails, atts] = await Promise.all([
    query('SELECT email, tag FROM bank_emails WHERE bank_account_id = $1', [c.bank_account_id]),
    query('SELECT label, original_name FROM attachments WHERE case_id = $1 ORDER BY created_at', [c.id])
  ]);
  if (!can(req.user, 'account.full') && req.user.role !== 'legal' && req.user.role !== 'lawyer') c.account_number = '••••' + String(c.account_number).slice(-4);
  res.json({ title: LETTERS[req.params.type], text: letterText(req.params.type, c, { company: s.companyName, emails: emails.rows, attachments: atts.rows }) });
}));

export default r;
export { loadCase, isEscalated, parseFields, OPS_FIELDS };
