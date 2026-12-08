import express from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { h, fail, can, getSettings } from '../util.js';
import { requireRole } from '../auth.js';

const r = express.Router();

r.get('/', h(async (req, res) => {
  const { rows } = await query(`SELECT l.*, u.username, u.active AS login_active,
      (SELECT count(*)::int FROM cases c WHERE c.lawyer_id = l.id) AS cases,
      (SELECT count(*)::int FROM cases c WHERE c.lawyer_id = l.id AND c.status IN ('Open','Under legal')) AS open_cases,
      (SELECT coalesce(sum(c.lawyer_fees),0) FROM cases c WHERE c.lawyer_id = l.id) AS fees
    FROM lawyers l LEFT JOIN users u ON u.lawyer_id = l.id ORDER BY l.name`);
  const lawyer = req.user.role === 'lawyer';
  res.json(rows.map(l => ({ id: l.id, name: l.name, firm: l.firm, phone: l.phone, email: l.email, ...(lawyer ? {} : { cases: l.cases, openCases: l.open_cases, fees: l.fees, login: l.username ? { username: l.username, active: l.login_active } : null }) })));
}));

r.post('/', h(async (req, res) => {
  const s = await getSettings();
  if (!can(req.user, 'lawyer.add', s)) fail(403, 'You can’t add lawyers.');
  const b = z.object({ name: z.string().trim().min(2, 'Enter the lawyer’s name.').max(200), firm: z.string().trim().max(200).optional().default(''), phone: z.string().trim().max(40).optional().default(''), email: z.string().trim().email('Check the email address.').or(z.literal('')).optional().default('') }).parse(req.body);
  const { rows } = await query('INSERT INTO lawyers(name, firm, phone, email) VALUES ($1,$2,$3,$4) RETURNING id', [b.name, b.firm, b.phone, b.email]);
  res.status(201).json({ id: rows[0].id });
}));

r.delete('/:id', requireRole('admin'), h(async (req, res) => {
  const { rows } = await query('SELECT count(*)::int AS n FROM cases WHERE lawyer_id = $1', [req.params.id]);
  if (rows[0].n) fail(409, 'This lawyer is assigned to cases and can’t be removed.');
  await query('DELETE FROM lawyers WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

export default r;
