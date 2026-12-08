import express from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { h, fail, ROLES } from '../util.js';
import { requireRole, hashPassword } from '../auth.js';

const r = express.Router();
r.use(requireRole('admin'));

const username = z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/, 'Username: 3 to 30 letters, numbers, dots, dashes or underscores.');
const password = z.string().min(8, 'Passwords need at least 8 characters.');

r.get('/', h(async (req, res) => {
  const { rows } = await query(`SELECT u.id, u.name, u.username, u.email, u.role, u.lawyer_id, u.customer_id, u.active, u.locked_until, u.created_at, l.name AS lawyer_name, cu.name AS customer_name
    FROM users u LEFT JOIN lawyers l ON l.id = u.lawyer_id LEFT JOIN customers cu ON cu.id = u.customer_id ORDER BY u.role = 'customer', u.role, u.name`);
  res.json(rows.map(u => ({ id: u.id, name: u.name, username: u.username, role: u.role, lawyerId: u.lawyer_id, lawyerName: u.lawyer_name, customerId: u.customer_id, customerName: u.customer_name, active: u.active, email: u.email, locked: !!(u.locked_until && new Date(u.locked_until) > new Date()), createdAt: u.created_at })));
}));

r.post('/', h(async (req, res) => {
  const b = z.object({ name: z.string().trim().min(2).max(120), username, password, role: z.enum(ROLES), lawyerId: z.coerce.number().int().positive().optional(), customerId: z.coerce.number().int().positive().optional(), email: z.string().trim().email('Check the email address.').or(z.literal('')).optional().default('') }).parse(req.body);
  if (b.role === 'lawyer' && !b.lawyerId) fail(400, 'Choose which lawyer profile this login belongs to.');
  if (b.role === 'customer') {
    if (!b.customerId) fail(400, 'Choose which customer this login belongs to.');
    const { rows: [cu] } = await query('SELECT active FROM customers WHERE id = $1', [b.customerId]);
    if (!cu) fail(400, 'That customer doesn’t exist.');
    if (!cu.active) fail(400, 'That customer is inactive. Make it active first.');
  }
  const { rows } = await query('INSERT INTO users(name, username, password_hash, role, lawyer_id, customer_id, email) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
    [b.name, b.username, await hashPassword(b.password), b.role, b.role === 'lawyer' ? b.lawyerId : null, b.role === 'customer' ? b.customerId : null, b.email]);
  res.status(201).json({ id: rows[0].id });
}));

r.patch('/:id', h(async (req, res) => {
  const b = z.object({ role: z.enum(ROLES).optional(), active: z.boolean().optional(), lawyerId: z.coerce.number().int().positive().nullable().optional(), name: z.string().trim().min(2).max(120).optional(), email: z.string().trim().email('Check the email address.').or(z.literal('')).optional() }).parse(req.body);
  if (Number(req.params.id) === req.user.id && (b.active === false || (b.role && b.role !== 'admin'))) fail(400, 'You can’t disable or demote your own admin login.');
  if (b.role) {
    const { rows: [cur] } = await query('SELECT role FROM users WHERE id = $1', [req.params.id]);
    if (!cur) fail(404, 'Login not found.');
    // A customer login and a staff login see completely different things, so one can't be turned into the other.
    if ((cur.role === 'customer') !== (b.role === 'customer')) fail(400, 'Customer logins can’t be changed to staff logins or the other way round. Create a new login instead.');
  }
  const sets = []; const vals = [req.params.id];
  for (const [k, col] of [['role', 'role'], ['active', 'active'], ['lawyerId', 'lawyer_id'], ['name', 'name'], ['email', 'email']]) if (k in b) { vals.push(b[k]); sets.push(`${col} = $${vals.length}`); }
  if (!sets.length) return res.json({ ok: true });
  await query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, vals);
  res.json({ ok: true });
}));

r.post('/:id/reset-password', h(async (req, res) => {
  const { password: pw } = z.object({ password }).parse(req.body);
  await query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [req.params.id, await hashPassword(pw)]);
  res.json({ ok: true });
}));

r.delete('/:id', h(async (req, res) => {
  if (Number(req.params.id) === req.user.id) fail(400, 'You can’t remove your own login.');
  await query('UPDATE users SET active = false, username = username || \'.removed.\' || id WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

export default r;
