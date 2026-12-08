import express from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { h, fail, can } from '../util.js';
import { requireRole } from '../auth.js';
import { upload } from './attachments.js';

// Accepts customerId (preferred) or a customer name, and returns { id, name } of an existing customer.
async function resolveCustomer(body) {
  const id = Number(body.customerId) || null;
  const { rows } = id ? await query('SELECT id, name FROM customers WHERE id = $1', [id])
    : await query('SELECT id, name FROM customers WHERE lower(name) = lower($1)', [String(body.customerName || '').trim()]);
  if (!rows[0]) fail(400, 'Select the customer.');
  return rows[0];
}
const custFilter = (q, col = 'customer_id') => (q.customerId ? [`WHERE ${col} = $1`, [Number(q.customerId)]] : q.customer ? [`WHERE lower(customer_name) = lower($1)`, [q.customer]] : ['', []]);

const r = express.Router();
const MODES = { 'USDT': 'USDT', 'Cash (INR)': 'INR', 'Cash (AED)': 'AED', 'Bank transfer': 'INR', 'Other': 'INR' };
r.use((req, res, next) => (req.user.role === 'lawyer' ? next(Object.assign(new Error('Not available for lawyers.'), { status: 403 })) : next()));

r.get('/', h(async (req, res) => {
  const { rows } = await query(`SELECT x.*, c.case_no, u.name AS created_by_name, a.id AS proof_id FROM recoveries x
    LEFT JOIN cases c ON c.id = x.case_id LEFT JOIN users u ON u.id = x.created_by LEFT JOIN attachments a ON a.recovery_id = x.id
    ${custFilter(req.query, 'x.customer_id')[0].replace('lower(customer_name)', 'lower(x.customer_name)')} ORDER BY x.date DESC, x.id DESC LIMIT 1000`, custFilter(req.query)[1]);
  res.json(rows.map(x => ({ id: x.id, customerId: x.customer_id, customerName: x.customer_name, caseId: x.case_id, caseNo: x.case_no, date: x.date, mode: x.mode, currency: x.currency, amount: x.amount, rate: x.rate, inrValue: x.inr_value, reference: x.reference, note: x.note, createdBy: x.created_by_name, proofId: x.proof_id })));
}));

// multipart: fields + optional "proof" file
r.post('/', upload.single('proof'), h(async (req, res) => {
  if (!can(req.user, 'recovery.add')) fail(403, 'You can’t record recoveries.');
  const b = z.object({
    customerId: z.coerce.number().int().positive().optional(), customerName: z.string().trim().optional(), caseId: z.preprocess(v => (v ? Number(v) : null), z.number().int().positive().nullable()),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), mode: z.enum(Object.keys(MODES)), amount: z.coerce.number().positive('Enter the amount.'),
    rate: z.coerce.number().positive().optional(), reference: z.string().max(200).optional().default(''), note: z.string().max(500).optional().default('')
  }).parse(req.body);
  const cust = await resolveCustomer(b);
  if (b.caseId && !(await query('SELECT 1 FROM cases WHERE id = $1 AND customer_id = $2', [b.caseId, cust.id])).rows.length) fail(400, 'That case belongs to a different customer.');
  const currency = MODES[b.mode];
  const rate = currency === 'INR' ? 1 : b.rate;
  if (!rate) fail(400, `Enter the rupee rate for ${currency}.`);
  const id = await tx(async db => {
    const { rows } = await db.query(`INSERT INTO recoveries(customer_id, customer_name, case_id, date, mode, currency, amount, rate, inr_value, reference, note, created_by)
      VALUES ($12,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [cust.name, b.caseId, b.date, b.mode, currency, b.amount, rate, Math.round(b.amount * rate * 100) / 100, b.reference, b.note, req.user.id, cust.id]);
    if (req.file) await db.query('INSERT INTO attachments(recovery_id, label, original_name, stored_name, mime, size, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [rows[0].id, 'Recovery receipt', req.file.originalname, req.file.filename, req.file.mimetype, req.file.size, req.user.id]);
    return rows[0].id;
  });
  res.status(201).json({ id });
}));

r.delete('/:id', requireRole('admin'), h(async (req, res) => { await query('DELETE FROM recoveries WHERE id = $1', [req.params.id]); res.json({ ok: true }); }));

/* ---------- payment promises ---------- */
r.get('/promises/list', h(async (req, res) => {
  const [w, p] = custFilter(req.query);
  const { rows } = await query(`SELECT * FROM promises ${w} ORDER BY date`, p);
  res.json(rows.map(p => ({ id: p.id, customerId: p.customer_id, customerName: p.customer_name, date: p.date, amount: p.amount, note: p.note, status: p.status })));
}));
r.post('/promises', h(async (req, res) => {
  if (!can(req.user, 'recovery.add')) fail(403, 'You can’t record promises.');
  const b = z.object({ customerId: z.coerce.number().int().positive().optional(), customerName: z.string().trim().optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter the promised date.'), amount: z.coerce.number().positive('Enter the amount.'), note: z.string().max(300).optional().default('') }).parse(req.body);
  const cust = await resolveCustomer(b);
  const { rows } = await query('INSERT INTO promises(customer_id, customer_name, date, amount, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [cust.id, cust.name, b.date, b.amount, b.note, req.user.id]);
  res.status(201).json({ id: rows[0].id });
}));
r.patch('/promises/:id', h(async (req, res) => {
  if (!can(req.user, 'recovery.add')) fail(403, 'Not allowed.');
  await query(`UPDATE promises SET status = 'Kept' WHERE id = $1`, [req.params.id]); res.json({ ok: true });
}));
r.delete('/promises/:id', h(async (req, res) => {
  if (!can(req.user, 'recovery.add')) fail(403, 'Not allowed.');
  await query('DELETE FROM promises WHERE id = $1', [req.params.id]); res.json({ ok: true });
}));

export default r;
