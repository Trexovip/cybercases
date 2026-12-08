import express from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { h, fail } from '../util.js';

// Saved filter sets on the Cases page, one list per user.
const r = express.Router();
r.get('/', h(async (req, res) => {
  const { rows } = await query('SELECT id, name, query FROM saved_views WHERE user_id = $1 ORDER BY name', [req.user.id]);
  res.json(rows);
}));
r.post('/', h(async (req, res) => {
  const b = z.object({ name: z.string().trim().min(1, 'Name the view.').max(40), query: z.string().max(1000) }).parse(req.body);
  const { rows: [{ n }] } = await query('SELECT count(*)::int AS n FROM saved_views WHERE user_id = $1', [req.user.id]);
  if (n >= 30) fail(400, 'You can save up to 30 views. Delete one first.');
  const { rows } = await query('INSERT INTO saved_views(user_id, name, query) VALUES ($1,$2,$3) RETURNING id', [req.user.id, b.name, b.query.replace(/^\?/, '')]);
  res.status(201).json({ id: rows[0].id });
}));
r.delete('/:id', h(async (req, res) => {
  await query('DELETE FROM saved_views WHERE id = $1 AND user_id = $2', [req.params.id, req.user.id]);
  res.json({ ok: true });
}));
export default r;
