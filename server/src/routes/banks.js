import express from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { h, fail, can, mask } from '../util.js';
import { requireRole } from '../auth.js';

const r = express.Router();
const schema = z.object({
  customerId: z.coerce.number().int().positive('Select the customer.'),
  bankName: z.string().trim().min(1, 'Enter the bank name.').max(200),
  accountNumber: z.string().transform(v => v.replace(/\s+/g, '')).pipe(z.string().min(4, 'Enter the account number.').max(34)),
  ifsc: z.string().trim().toUpperCase().max(20).optional().default(''),
  branch: z.string().trim().max(200).optional().default(''),
  nocEmails: z.array(z.object({ email: z.string().trim().toLowerCase().email('Check the NOC email addresses.'), tag: z.string().trim().max(40).optional().default('') })).max(20).optional().default([])
});

r.get('/', h(async (req, res) => {
  if (req.user.role === 'lawyer') fail(403, 'Not available for lawyers.');
  const { rows } = await query(`SELECT b.*, cu.name AS cust_name, cu.code AS cust_code,
      coalesce(json_agg(json_build_object('email', e.email, 'tag', e.tag) ORDER BY e.id) FILTER (WHERE e.id IS NOT NULL), '[]') AS noc_emails,
      (SELECT count(*)::int FROM cases c WHERE c.bank_account_id = b.id) AS case_count
    FROM bank_accounts b LEFT JOIN customers cu ON cu.id = b.customer_id LEFT JOIN bank_emails e ON e.bank_account_id = b.id
    GROUP BY b.id, cu.name, cu.code ORDER BY coalesce(cu.name, b.customer_name), b.bank_name`);
  res.json(rows.map(b => ({ id: b.id, customerId: b.customer_id, customerName: b.cust_name || b.customer_name, customerCode: b.cust_code || '', bankName: b.bank_name,
    accountNumber: can(req.user, 'account.full') ? b.account_number : mask(b.account_number), ifsc: b.ifsc, branch: b.branch, nocEmails: b.noc_emails, caseCount: b.case_count })));
}));

async function save(req, res, id) {
  const b = schema.parse(req.body);
  const cust = (await query('SELECT id, name FROM customers WHERE id = $1', [b.customerId])).rows[0];
  if (!cust) fail(400, 'That customer doesn’t exist.');
  const seen = new Set(); const emails = b.nocEmails.filter(e => !seen.has(e.email) && seen.add(e.email));
  const out = await tx(async db => {
    let bid = id;
    if (id) {
      const { rowCount } = await db.query('UPDATE bank_accounts SET customer_id=$2, customer_name=$3, bank_name=$4, account_number=$5, ifsc=$6, branch=$7 WHERE id=$1', [id, cust.id, cust.name, b.bankName, b.accountNumber, b.ifsc, b.branch]);
      if (!rowCount) fail(404, 'Bank account not found.');
      await db.query('UPDATE cases SET customer_id = $2 WHERE bank_account_id = $1', [id, cust.id]);   // cases follow their account
      await db.query('DELETE FROM bank_emails WHERE bank_account_id = $1', [id]);
    } else {
      bid = (await db.query('INSERT INTO bank_accounts(customer_id, customer_name, bank_name, account_number, ifsc, branch) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [cust.id, cust.name, b.bankName, b.accountNumber, b.ifsc, b.branch])).rows[0].id;
    }
    for (const e of emails) await db.query('INSERT INTO bank_emails(bank_account_id, email, tag) VALUES ($1,$2,$3)', [bid, e.email, e.tag]);
    return bid;
  });
  res.status(id ? 200 : 201).json({ id: out });
}

r.post('/', requireRole('admin'), h((req, res) => save(req, res, null)));
r.put('/:id', requireRole('admin'), h((req, res) => save(req, res, Number(req.params.id))));
r.delete('/:id', requireRole('admin'), h(async (req, res) => {
  const { rows } = await query('SELECT count(*)::int AS n FROM cases WHERE bank_account_id = $1', [req.params.id]);
  if (rows[0].n) fail(409, 'This account is used by cases and can’t be removed.');
  await query('DELETE FROM bank_accounts WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

export default r;
