/* Customer portal. Customers sign in with role "customer" and can use only these routes
   (index.js blocks every other /api route for them). Everything here is limited to the
   customer's own account, and to cases the team has reported to them unless the admin
   lets customers see every case. */
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { h, fail, getSettings, addHistory, ageOf, CASE_SELECT, today } from '../util.js';
import { requireRole } from '../auth.js';
import { upload } from './attachments.js';
import { emit } from '../webhooks.js';
import { emailEnabled } from '../mailer.js';
import { whatsappEnabled, normalisePhone } from '../notify.js';

const DIR = process.env.UPLOAD_DIR || './uploads';
export const CUSTOMER_LABELS = ['Settlement / payment proof', 'Police or court notice', 'ID or KYC document', 'Bank statement', 'Other'];
export const PAY_MODES = { 'USDT': 'USDT', 'Cash (INR)': 'INR', 'Cash (AED)': 'AED', 'Bank transfer': 'INR', 'Other': 'INR' };
const STAGE = { Open: 'Registered', 'Under legal': 'Being handled by our legal team', Solved: 'Solved', Closed: 'Closed' };
const RELEASE = { Pending: 'Waiting for the bank to remove the hold', Removed: 'Hold removed by the bank', NA: 'Nothing to remove' };

const r = express.Router();
r.use(requireRole('customer'));

/** Which of this customer's cases they can see. */
async function visible(user, params, alias = 'c') {
  const s = await getSettings();
  params.push(user.customer_id);
  return `${alias}.customer_id = $${params.length}${s.portalShowUnreported ? '' : ` AND ${alias}.reported_to_customer`}`;
}

async function loadCase(id, user) {
  const p = [id]; const v = await visible(user, p);
  const { rows: [c] } = await query(`${CASE_SELECT} WHERE c.id = $1 AND ${v}`, p);
  if (!c) fail(404, 'Case not found.');
  return c;
}

const portalCase = c => {
  const lien = !!c.account_action && c.account_action !== 'Not marked yet';
  const costs = { disputePaid: Number(c.dispute_paid || 0), lawyerFees: Number(c.lawyer_fees || 0), other: Number(c.other_exp || 0) };
  return {
    id: c.id, caseNo: c.case_no, caseDate: c.case_date, platform: c.platform, state: c.state, city: c.city, policeStation: c.police_station,
    officerName: c.officer_name, officerPhone: c.officer_phone, officerEmail: c.officer_email,
    utr: c.utr, txnDate: c.txn_date, txnAmount: Number(c.txn_amount || 0), disputeAmount: Number(c.dispute_amount || 0),
    bankName: c.bank_name, accountNumber: c.account_number, ifsc: c.ifsc,
    lienMarked: lien, lienType: lien ? c.account_action : '', frozenAmount: lien ? Number(c.frozen_amount || 0) : 0, actionDate: lien ? c.action_date : null,
    status: c.status, stage: STAGE[c.status] || c.status, open: c.status === 'Open' || c.status === 'Under legal',
    solvedBy: c.solved_by_party, resolvedDate: c.resolved_date, settlementNote: c.solved_by_party === 'customer' ? c.settlement_note : '',
    bankRelease: c.bank_release, bankReleaseLabel: c.bank_release ? RELEASE[c.bank_release] : '', releaseDate: c.release_date,
    costs: { ...costs, total: costs.disputePaid + costs.lawyerFees + costs.other },
    reportedAt: c.reported_at, ageDays: ageOf(c)
  };
};

export const msgDTO = (m, company = '') => ({ id: m.id, caseId: m.case_id, caseNo: m.case_no, fromCustomer: m.from_customer, kind: m.kind, text: m.text, by: m.from_customer ? m.user_name : [m.user_name, company].filter(Boolean).join(', '),
  amount: m.amount == null ? null : Number(m.amount), mode: m.mode, reference: m.reference, paidOn: m.paid_on, readAt: m.read_at, handled: !!m.read_at, at: m.created_at });
export const MSG_SELECT = 'SELECT m.*, u.name AS user_name, c.case_no FROM case_messages m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN cases c ON c.id = m.case_id';

r.get('/me', h(async (req, res) => {
  const s = await getSettings();
  const { rows: [cu] } = await query('SELECT id, name, code, type, contact_person, phone, email, city, notify_email, notify_whatsapp, whatsapp FROM customers WHERE id = $1', [req.user.customer_id]);
  res.json({ companyName: s.companyName, demoMode: process.env.DEMO_MODE === 'true', customer: { id: cu.id, name: cu.name, code: cu.code, type: cu.type, contactPerson: cu.contact_person, phone: cu.phone, email: cu.email, city: cu.city },
    alerts: { notifyEmail: cu.notify_email, notifyWhatsapp: cu.notify_whatsapp, whatsapp: cu.whatsapp || cu.phone, emailTo: cu.email, channels: { email: emailEnabled(), whatsapp: whatsappEnabled() } } });
}));

/** Home: totals, cases, payments, promises and unread replies. */
r.get('/summary', h(async (req, res) => {
  const s = await getSettings();
  const p = []; const v = await visible(req.user, p);
  const cid = req.user.customer_id;
  const [cs, rec, prom, unread, reports] = await Promise.all([
    query(`${CASE_SELECT} WHERE ${v} ORDER BY c.case_date DESC, c.id DESC`, p),
    query(`SELECT r.id, r.date, r.mode, r.currency, r.amount, r.rate, r.inr_value, r.reference, c.case_no FROM recoveries r LEFT JOIN cases c ON c.id = r.case_id WHERE r.customer_id = $1 ORDER BY r.date DESC, r.id DESC`, [cid]),
    query(`SELECT id, date, amount, status, note FROM promises WHERE customer_id = $1 ORDER BY date DESC`, [cid]),
    query(`SELECT case_id, count(*)::int AS n FROM case_messages WHERE customer_id = $1 AND NOT from_customer AND read_at IS NULL AND case_id IS NOT NULL GROUP BY case_id`, [cid]),
    query(`${MSG_SELECT} WHERE m.customer_id = $1 AND m.kind = 'payment' ORDER BY m.created_at DESC LIMIT 50`, [cid])
  ]);
  const unreadBy = Object.fromEntries(unread.rows.map(x => [x.case_id, x.n]));
  const cases = cs.rows.map(c => ({ ...portalCase(c), unread: unreadBy[c.id] || 0 }));
  const sum = f => cases.reduce((a, c) => a + f(c), 0);
  const paid = sum(c => c.costs.total);
  const recovered = rec.rows.reduce((a, x) => a + Number(x.inr_value || 0), 0);
  res.json({
    totals: { cases: cases.length, open: cases.filter(c => c.open).length, disputed: sum(c => c.disputeAmount), held: sum(c => (c.open || c.bankRelease === 'Pending') ? c.frozenAmount : 0),
      solvedByYou: cases.filter(c => c.solvedBy === 'customer').length, paid, recovered, balance: paid - recovered, unread: sum(c => c.unread) },
    cases,
    payments: rec.rows.map(x => ({ id: x.id, date: x.date, mode: x.mode, currency: x.currency, amount: Number(x.amount), rate: Number(x.rate), inrValue: Number(x.inr_value), reference: x.reference, caseNo: x.case_no })),
    promises: prom.rows.map(x => ({ id: x.id, date: x.date, amount: Number(x.amount), status: x.status, note: x.note })),
    reportedPayments: reports.rows.map(m => msgDTO(m, s.companyName)),
    payModes: Object.keys(PAY_MODES), labels: CUSTOMER_LABELS
  });
}));

r.get('/cases/:id', h(async (req, res) => {
  const s = await getSettings();
  const c = await loadCase(req.params.id, req.user);
  const [files, msgs] = await Promise.all([
    query(`SELECT a.id, a.label, a.original_name, a.mime, a.size, a.created_at, (u.customer_id IS NOT NULL) AS mine FROM attachments a LEFT JOIN users u ON u.id = a.uploaded_by
           WHERE a.case_id = $1 AND (a.shared_with_customer OR u.customer_id = $2) ORDER BY a.created_at`, [c.id, req.user.customer_id]),
    query(`${MSG_SELECT} WHERE m.case_id = $1 ORDER BY m.created_at, m.id`, [c.id])
  ]);
  // First visit is recorded on the case so the team knows the customer has seen it.
  await tx(async db => {
    const { rowCount } = await db.query('UPDATE cases SET customer_seen_at = now() WHERE id = $1 AND customer_seen_at IS NULL', [c.id]);
    if (rowCount) await addHistory(db, c.id, req.user.id, 'Customer opened the case in the portal for the first time', 'customer');
    await db.query('UPDATE case_messages SET read_at = now() WHERE case_id = $1 AND NOT from_customer AND read_at IS NULL', [c.id]);
  });
  res.json({ ...portalCase(c), files: files.rows.map(f => ({ id: f.id, label: f.label, name: f.original_name, mime: f.mime, size: f.size, at: f.created_at, mine: f.mine })),
    messages: msgs.rows.map(m => msgDTO(m, s.companyName)), labels: CUSTOMER_LABELS });
}));

const msgSchema = z.object({ text: z.string().trim().min(2, 'Write a message.').max(3000), kind: z.enum(['message', 'settled']).optional().default('message') });

r.post('/cases/:id/messages', h(async (req, res) => {
  const b = msgSchema.parse(req.body);
  const c = await loadCase(req.params.id, req.user);
  if (b.kind === 'settled' && !(c.status === 'Open' || c.status === 'Under legal')) fail(400, 'This case is already solved.');
  const id = await tx(async db => {
    const { rows: [m] } = await db.query('INSERT INTO case_messages(customer_id, case_id, user_id, from_customer, kind, text) VALUES ($1,$2,$3,true,$4,$5) RETURNING id',
      [req.user.customer_id, c.id, req.user.id, b.kind, b.text]);
    await addHistory(db, c.id, req.user.id, b.kind === 'settled' ? `Customer says they have settled the case: ${b.text}` : `Customer message: ${b.text}`, 'customer');
    return m.id;
  });
  emit(b.kind === 'settled' ? 'customer.settled' : 'customer.message', { caseId: c.id, caseNo: c.case_no, customer: c.customer_name, message: b.text });
  res.status(201).json({ id });
}));

r.post('/cases/:id/files', upload.array('files', 10), h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  const label = CUSTOMER_LABELS.includes(req.body.label) ? req.body.label : 'Other';
  if (!req.files?.length) fail(400, 'Choose a file to upload.');
  await tx(async db => {
    for (const f of req.files) await db.query('INSERT INTO attachments(case_id, label, original_name, stored_name, mime, size, uploaded_by, shared_with_customer) VALUES ($1,$2,$3,$4,$5,$6,$7,true)',
      [c.id, label, f.originalname.slice(0, 200), f.filename, f.mimetype, f.size, req.user.id]);
    await addHistory(db, c.id, req.user.id, `Customer uploaded ${req.files.length} file${req.files.length > 1 ? 's' : ''}: ${label}`, 'customer');
  });
  res.status(201).json({ ok: true });
}));

r.get('/files/:id', h(async (req, res) => {
  const p = [req.params.id, req.user.customer_id]; const v = await visible(req.user, p);
  const { rows: [a] } = await query(`SELECT a.* FROM attachments a JOIN cases c ON c.id = a.case_id LEFT JOIN users u ON u.id = a.uploaded_by
    WHERE a.id = $1 AND ${v} AND (a.shared_with_customer OR u.customer_id = $2)`, p);
  if (!a) fail(404, 'File not found.');
  const file = path.resolve(DIR, a.stored_name);
  if (!fs.existsSync(file)) fail(404, 'The file is missing from storage.');
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(a.original_name)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(file).pipe(res);
}));

/** The customer chooses how they get alerts. */
r.put('/alerts', h(async (req, res) => {
  const b = z.object({ notifyEmail: z.boolean(), notifyWhatsapp: z.boolean(), whatsapp: z.string().trim().max(40).optional().default('') }).parse(req.body);
  if (b.notifyWhatsapp && !normalisePhone(b.whatsapp)) fail(400, 'Enter your WhatsApp number with the country code, for example +91 98200 12345.');
  await query('UPDATE customers SET notify_email = $2, notify_whatsapp = $3, whatsapp = $4 WHERE id = $1', [req.user.customer_id, b.notifyEmail, b.notifyWhatsapp, b.whatsapp]);
  res.json({ ok: true });
}));

/** The customer tells us about a payment they made. Operations checks it and records it as a recovery. */
r.post('/payments', h(async (req, res) => {
  const b = z.object({
    amount: z.coerce.number().positive('Enter the amount.').max(1e10), mode: z.enum(Object.keys(PAY_MODES)),
    paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the payment date.'), reference: z.string().trim().max(200).optional().default(''),
    text: z.string().trim().max(1000).optional().default('')
  }).parse(req.body);
  if (b.paidOn > today()) fail(400, 'The payment date can’t be in the future.');
  const { rows: [m] } = await query(`INSERT INTO case_messages(customer_id, user_id, from_customer, kind, text, amount, mode, reference, paid_on) VALUES ($1,$2,true,'payment',$3,$4,$5,$6,$7) RETURNING id`,
    [req.user.customer_id, req.user.id, b.text, b.amount, b.mode, b.reference, b.paidOn]);
  emit('customer.payment_reported', { customerId: req.user.customer_id, customer: req.user.customer_name, amount: b.amount, currency: PAY_MODES[b.mode], mode: b.mode, reference: b.reference, paidOn: b.paidOn });
  res.status(201).json({ id: m.id });
}));

export default r;
