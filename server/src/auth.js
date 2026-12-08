import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { query, tx } from './db.js';
import { h, fail } from './util.js';

const COOKIE = 'ccd_token';
const hours = Number(process.env.SESSION_HOURS || 12);

export const hashPassword = pw => bcrypt.hash(pw, 12);

/** Loads the signed-in user on every request, so disabling a login takes effect immediately. */
export const requireAuth = h(async (req, res, next) => {
  const token = req.cookies?.[COOKIE];
  if (!token) fail(401, 'Please sign in.');
  let payload;
  try { payload = jwt.verify(token, process.env.JWT_SECRET); } catch { fail(401, 'Your session has ended. Please sign in again.'); }
  const { rows } = await query(`SELECT u.id, u.name, u.username, u.email, u.role, u.lawyer_id, u.customer_id, u.active, l.name AS lawyer_name, cu.name AS customer_name, cu.active AS customer_active
    FROM users u LEFT JOIN lawyers l ON l.id = u.lawyer_id LEFT JOIN customers cu ON cu.id = u.customer_id WHERE u.id = $1`, [payload.id]);
  const u = rows[0];
  if (!u || !u.active) fail(401, 'Your login is disabled.');
  if (u.role === 'lawyer' && !u.lawyer_id) fail(403, 'Your login is not linked to a lawyer profile. Ask the admin.');
  if (u.role === 'customer' && (!u.customer_id || !u.customer_active)) fail(403, 'Your login is not linked to an active customer account. Please contact us.');
  req.user = u;
  next();
});

export const requireRole = (...roles) => (req, res, next) => (roles.includes(req.user.role) ? next() : next(Object.assign(new Error('You don’t have permission to do this.'), { status: 403 })));

const router = express.Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: process.env.DEMO_MODE === 'true' ? 300 : 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many sign-in attempts. Try again in 15 minutes.' } });

router.post('/login', loginLimiter, h(async (req, res) => {
  const { username, password } = z.object({ username: z.string().min(1), password: z.string().min(1) }).parse(req.body);
  const { rows } = await query('SELECT * FROM users WHERE lower(username) = lower($1)', [username.trim()]);
  const u = rows[0];
  if (u?.locked_until && new Date(u.locked_until) > new Date()) fail(423, `Too many wrong passwords. This login is locked until ${new Date(u.locked_until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`);
  const ok = u && await bcrypt.compare(password, u.password_hash);
  if (!ok) {
    // Lock the account for 15 minutes after 5 wrong passwords in a row.
    if (u) await query(`UPDATE users SET
      locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END,
      failed_logins = CASE WHEN failed_logins + 1 >= 5 THEN 0 ELSE failed_logins + 1 END WHERE id = $1`, [u.id]);
    fail(401, 'Username or password is wrong.');
  }
  if (!u.active) fail(403, 'Your login is disabled. Ask your admin.');
  if (u.role === 'customer') {
    const { rows: [cu] } = await query('SELECT active FROM customers WHERE id = $1', [u.customer_id]);
    if (!cu?.active) fail(403, 'Your customer account is not active. Please contact us.');
  }
  await query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id]);
  signIn(res, u.id);
  res.json({ ok: true });
}));

function signIn(res, id) {
  const token = jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: `${hours}h` });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production', maxAge: hours * 3600 * 1000 });
}

// First-run setup: while there are no logins at all, the sign-in page asks for the first admin's username and password.
// Set SETUP_CODE to require a code as well, so nobody else can claim a fresh installation first.
router.get('/setup', h(async (req, res) => {
  const { rows: [{ n }] } = await query('SELECT count(*)::int AS n FROM users');
  res.json({ needed: n === 0, codeRequired: !!process.env.SETUP_CODE });
}));

router.post('/setup', loginLimiter, h(async (req, res) => {
  const b = z.object({
    name: z.string().trim().min(1, 'Enter your name.').max(100),
    username: z.string().trim().min(3, 'Use at least 3 characters for the username.').max(50).regex(/^[a-zA-Z0-9._@-]+$/, 'Use only letters, numbers, dots, dashes, underscores or @ in the username.'),
    password: z.string().min(8, 'Use at least 8 characters for the password.').max(200),
    email: z.string().trim().email('Enter a valid email address.').optional().or(z.literal('')),
    companyName: z.string().trim().max(120).optional(),
    code: z.string().optional()
  }).parse(req.body);
  if (process.env.SETUP_CODE && b.code !== process.env.SETUP_CODE) fail(403, 'The setup code is wrong.');
  const hash = await hashPassword(b.password);
  const id = await tx(async db => {
    await db.query('LOCK TABLE users IN EXCLUSIVE MODE');
    const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM users');
    if (n) fail(409, 'Setup is already done. Sign in instead.');
    const { rows: [u] } = await db.query(`INSERT INTO users(name, username, email, password_hash, role) VALUES ($1,$2,$3,$4,'admin') RETURNING id`, [b.name, b.username.toLowerCase(), b.email || '', hash]);
    if (b.companyName) await db.query(`INSERT INTO settings(key, value) VALUES ('app', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = settings.value || EXCLUDED.value`, [JSON.stringify({ companyName: b.companyName })]);
    return u.id;
  });
  signIn(res, id);
  res.json({ ok: true });
}));

router.post('/logout', (req, res) => { res.clearCookie(COOKIE); res.json({ ok: true }); });

router.get('/me', requireAuth, (req, res) => res.json(req.user));

// Demo mode only: list the demo logins so the sign-in page can offer one-click demo access.
const DEMO_USERS = [['demo.admin', 'Admin', 'Everything: staff, bank accounts, settings'], ['demo.ops', 'Operations', 'Registers cases, solves them, records recoveries'],
  ['demo.legal', 'Legal', 'Legal fields, solving, approves lawyer fees'], ['demo.ceo', 'CEO', 'Approves big payments and changes to amounts'],
  ['demo.lawyer', 'Lawyer', 'Adv. Priya Nair: own cases and the case pool'], ['demo.lawyer2', 'Lawyer', 'Adv. Rakesh Mehta: own cases and the case pool'],
  ['demo.customer', 'Customer', 'Shree Ganesh Traders: their own cases, balance and messages'], ['demo.customer2', 'Customer', 'Sunrise Payments Hub: a second customer, to show separation']];
router.get('/demo', (req, res) => {
  if (process.env.DEMO_MODE !== 'true') return res.json({ enabled: false });
  res.json({ enabled: true, password: process.env.DEMO_PASSWORD || 'Demo@1234', users: DEMO_USERS.map(([username, role, about]) => ({ username, role, about })) });
});

router.post('/change-password', requireAuth, h(async (req, res) => {
  const { current, password } = z.object({ current: z.string(), password: z.string().min(8, 'Use at least 8 characters.') }).parse(req.body);
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
  if (!await bcrypt.compare(current, rows[0].password_hash)) fail(400, 'Current password is wrong.');
  await query('UPDATE users SET password_hash = $1 WHERE id = $2', [await hashPassword(password), req.user.id]);
  res.json({ ok: true });
}));

export default router;
