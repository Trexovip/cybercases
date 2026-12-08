import express from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { h, fail, can, getSettings, caseDTO, caseContext, CASE_SELECT, daysSince, mask } from '../util.js';
import { MSG_SELECT, msgDTO } from './portal.js';
import { alertCustomer } from '../notify.js';

const r = express.Router();
r.use((req, res, next) => (can(req.user, 'customer.view') ? next() : next(Object.assign(new Error('Not available.'), { status: 403 }))));

export const CUSTOMER_TYPES = ['End user', 'Reseller', 'API user', 'Other'];
const schema = z.object({
  name: z.string().trim().min(2, 'Enter the customer name.').max(200),
  code: z.string().trim().max(40).optional().default(''),
  type: z.enum(CUSTOMER_TYPES).optional().default('End user'),
  contactPerson: z.string().trim().max(120).optional().default(''),
  phone: z.string().trim().max(40).optional().default(''),
  email: z.string().trim().email('Check the email address.').or(z.literal('')).optional().default(''),
  city: z.string().trim().max(120).optional().default(''),
  notes: z.string().trim().max(2000).optional().default(''),
  active: z.boolean().optional().default(true),
  notifyEmail: z.boolean().optional().default(true),
  notifyWhatsapp: z.boolean().optional().default(false),
  whatsapp: z.string().trim().max(40).optional().default('')
});

/* Money per customer, used by the customer list, the customer page and the customer report.
   from/to limit cases by case date and recoveries by date received. */
export async function customerTotals({ from, to, id } = {}) {
  const p = []; const cw = [], rw = [];
  if (from) { p.push(from); cw.push(`c.case_date >= $${p.length}`); rw.push(`r.date >= $${p.length}`); }
  if (to) { p.push(to); cw.push(`c.case_date <= $${p.length}`); rw.push(`r.date <= $${p.length}`); }
  let only = '';
  if (id) { p.push(id); only = `WHERE cu.id = $${p.length}`; }
  const cf = cw.length ? 'AND ' + cw.join(' AND ') : '', rf = rw.length ? 'AND ' + rw.join(' AND ') : '';
  const { rows } = await query(`
    SELECT cu.*,
      (SELECT count(*) FROM bank_accounts b WHERE b.customer_id = cu.id)::int AS accounts,
      x.cases, x.open, x.solved_by_customer, x.solved_by_us, x.disputed, x.held, x.dispute_paid, x.fees, x.other, x.not_reported, x.lien_marked, x.recent, x.states, x.oldest_cost,
      COALESCE(rc.recovered, 0) AS recovered, pr.date AS promise_date, pr.amount AS promise_amount
    FROM customers cu
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS cases,
        count(*) FILTER (WHERE c.status IN ('Open','Under legal'))::int AS open,
        count(*) FILTER (WHERE c.solved_by_party = 'customer')::int AS solved_by_customer,
        count(*) FILTER (WHERE c.solved_by_party = 'company')::int AS solved_by_us,
        COALESCE(sum(c.dispute_amount), 0) AS disputed,
        COALESCE(sum(c.frozen_amount) FILTER (WHERE c.status IN ('Open','Under legal') OR c.bank_release = 'Pending'), 0) AS held,
        COALESCE(sum(c.dispute_paid), 0) AS dispute_paid, COALESCE(sum(c.lawyer_fees), 0) AS fees, COALESCE(sum(c.other_exp), 0) AS other,
        count(*) FILTER (WHERE NOT c.reported_to_customer)::int AS not_reported,
        count(*) FILTER (WHERE c.account_action <> 'Not marked yet')::int AS lien_marked,
        count(*) FILTER (WHERE c.case_date >= current_date - 180)::int AS recent,
        count(DISTINCT c.state) FILTER (WHERE c.state <> '')::int AS states,
        min(c.resolved_date) FILTER (WHERE c.dispute_paid + c.lawyer_fees + c.other_exp > 0) AS oldest_cost
      FROM cases c WHERE c.customer_id = cu.id ${cf}) x ON true
    LEFT JOIN LATERAL (SELECT sum(r.inr_value) AS recovered FROM recoveries r WHERE r.customer_id = cu.id ${rf}) rc ON true
    LEFT JOIN LATERAL (SELECT date, amount FROM promises WHERE customer_id = cu.id AND status = 'Due' ORDER BY date LIMIT 1) pr ON true
    ${only} ORDER BY cu.name`, p);
  return rows.map(x => {
    const paid = Number(x.dispute_paid) + Number(x.fees) + Number(x.other);
    return { id: x.id, name: x.name, code: x.code, type: x.type, contactPerson: x.contact_person, phone: x.phone, email: x.email, city: x.city, notes: x.notes, active: x.active, notifyEmail: x.notify_email, notifyWhatsapp: x.notify_whatsapp, whatsapp: x.whatsapp,
      accounts: x.accounts, cases: x.cases || 0, open: x.open || 0, solvedByCustomer: x.solved_by_customer || 0, solvedByUs: x.solved_by_us || 0,
      disputed: Number(x.disputed || 0), held: Number(x.held || 0), disputePaid: Number(x.dispute_paid || 0), fees: Number(x.fees || 0), other: Number(x.other || 0),
      paid, recovered: Number(x.recovered), balance: paid - Number(x.recovered), notReported: x.not_reported || 0, lienMarked: x.lien_marked || 0,
      oldestDueDays: paid > Number(x.recovered) && x.oldest_cost ? daysSince(x.oldest_cost) : 0,
      nextPromise: x.promise_date ? { date: x.promise_date, amount: Number(x.promise_amount) } : null,
      repeatFlag: (x.recent || 0) >= 3 || (x.states || 0) >= 3, recentComplaints: x.recent || 0, states: x.states || 0 };
  });
}

r.get('/', h(async (req, res) => res.json(await customerTotals())));

r.get('/:id', h(async (req, res) => {
  const s = await getSettings();
  const [cust] = await customerTotals({ id: Number(req.params.id) });
  if (!cust) fail(404, 'Customer not found.');
  const [cs, banks, states, pays, logins, alerts] = await Promise.all([
    query(`${CASE_SELECT} WHERE c.customer_id = $1 ORDER BY c.case_date DESC`, [cust.id]),
    query(`SELECT b.id, b.bank_name, b.account_number, b.ifsc, b.branch, (SELECT count(*)::int FROM cases c WHERE c.bank_account_id = b.id) AS cases FROM bank_accounts b WHERE b.customer_id = $1 ORDER BY b.bank_name`, [cust.id]),
    query(`SELECT DISTINCT state FROM cases WHERE customer_id = $1 AND state <> ''`, [cust.id]),
    query(`${MSG_SELECT} WHERE m.customer_id = $1 AND m.kind = 'payment' ORDER BY m.read_at IS NULL DESC, m.created_at DESC LIMIT 50`, [cust.id]),
    query(`SELECT id, name, username, email, active FROM users WHERE role = 'customer' AND customer_id = $1 ORDER BY name`, [cust.id]),
    query(`SELECT n.*, c.case_no FROM notify_log n LEFT JOIN cases c ON c.id = n.case_id WHERE n.customer_id = $1 ORDER BY n.created_at DESC LIMIT 30`, [cust.id])
  ]);
  const ctx = await caseContext(cs.rows.map(c => c.id));
  res.json({ ...cust,
    bankAccounts: banks.rows.map(b => ({ id: b.id, bankName: b.bank_name, accountNumber: can(req.user, 'account.full') ? b.account_number : mask(b.account_number), ifsc: b.ifsc, branch: b.branch, cases: b.cases })),
    caseList: cs.rows.map(c => caseDTO(c, req.user, s, ctx[c.id])),
    stateList: states.rows.map(x => x.state),
    paymentReports: pays.rows.map(m => msgDTO(m)),
    portalLogins: logins.rows.map(u => ({ id: u.id, name: u.name, username: u.username, email: u.email, active: u.active })),
    alertLog: alerts.rows.map(n => ({ id: n.id, event: n.event, channel: n.channel, to: n.to_addr, status: n.status, error: n.error, caseId: n.case_id, caseNo: n.case_no, at: n.created_at })) });
}));

// Send a test alert, to check the customer's email and WhatsApp details.
r.post('/:id/test-alert', h(async (req, res) => {
  if (!can(req.user, 'customer.manage')) fail(403, 'You can’t do this.');
  const out = await alertCustomer({ customerId: Number(req.params.id), event: 'test', subject: 'Test alert', text: 'This is a test alert. You will get updates on your cyber complaint cases here.', dedupe: `test:${req.params.id}:${Date.now()}` });
  if (out.error) fail(500, 'Couldn’t send the test alert.');
  if (out.skipped) fail(400, out.skipped);
  if (out.email === undefined && out.whatsapp === undefined) fail(400, 'Nothing was sent. Check that email or WhatsApp is switched on for this customer, that they have an email address or WhatsApp number, and that the server has email or WhatsApp set up.');
  res.json(out);
}));

// Operations has checked a payment the customer reported (and recorded it under Recoveries, if it arrived).
r.post('/:id/payment-reports/:mid/done', h(async (req, res) => {
  if (!can(req.user, 'recovery.add')) fail(403, 'You can’t do this.');
  const { rowCount } = await query(`UPDATE case_messages SET read_at = now(), handled_by = $3 WHERE id = $2 AND customer_id = $1 AND kind = 'payment' AND read_at IS NULL`, [req.params.id, req.params.mid, req.user.id]);
  if (!rowCount) fail(404, 'Already handled, or not found.');
  res.json({ ok: true });
}));

r.post('/', h(async (req, res) => {
  if (!can(req.user, 'customer.manage')) fail(403, 'You can’t add customers.');
  const b = schema.parse(req.body);
  const { rows } = await query(`INSERT INTO customers(name, code, type, contact_person, phone, email, city, notes, active, notify_email, notify_whatsapp, whatsapp) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [b.name, b.code, b.type, b.contactPerson, b.phone, b.email.toLowerCase(), b.city, b.notes, b.active, b.notifyEmail, b.notifyWhatsapp, b.whatsapp]);
  res.status(201).json({ id: rows[0].id });
}));

r.put('/:id', h(async (req, res) => {
  if (!can(req.user, 'customer.manage')) fail(403, 'You can’t edit customers.');
  const b = schema.parse(req.body);
  await tx(async db => {
    const { rowCount } = await db.query(`UPDATE customers SET name=$2, code=$3, type=$4, contact_person=$5, phone=$6, email=$7, city=$8, notes=$9, active=$10, notify_email=$11, notify_whatsapp=$12, whatsapp=$13 WHERE id=$1`,
      [req.params.id, b.name, b.code, b.type, b.contactPerson, b.phone, b.email.toLowerCase(), b.city, b.notes, b.active, b.notifyEmail, b.notifyWhatsapp, b.whatsapp]);
    if (!rowCount) fail(404, 'Customer not found.');
    // Keep the stored names in step so letters, statements and old screens show the new name.
    for (const t of ['bank_accounts', 'recoveries', 'promises']) await db.query(`UPDATE ${t} SET customer_name = $2 WHERE customer_id = $1`, [req.params.id, b.name]);
  });
  res.json({ ok: true });
}));

r.delete('/:id', h(async (req, res) => {
  if (req.user.role !== 'admin') fail(403, 'Only an admin can delete customers.');
  const { rows: [n] } = await query(`SELECT (SELECT count(*) FROM bank_accounts WHERE customer_id = $1)::int + (SELECT count(*) FROM cases WHERE customer_id = $1)::int + (SELECT count(*) FROM recoveries WHERE customer_id = $1)::int AS used`, [req.params.id]);
  if (n.used) fail(409, 'This customer has bank accounts, cases or recoveries. Mark it inactive instead.');
  await query('DELETE FROM customers WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

export default r;
