import nodemailer from 'nodemailer';
import { query } from './db.js';
import { open } from './secret.js';

/* Outgoing email. The sending server is set up in the app (Email setup → Sending), which takes priority;
   otherwise the SMTP_* settings in .env are used. SMTP_HOST=console prints emails in the server log instead. */
let cfg = null;          // the current settings, in the shape nodemailer needs
let transport = null;

function fromEnv() {
  if (!process.env.SMTP_HOST) return null;
  return { source: 'env', host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '', pass: process.env.SMTP_PASS || '', from: process.env.MAIL_FROM || 'Cyber Case Desk <noreply@example.com>' };
}

/** Reads the sending server from the database. Called at start-up and whenever it is saved. */
export async function loadSmtp() {
  try {
    const { rows: [r] } = await query('SELECT * FROM smtp_config WHERE id = 1');
    cfg = r?.host ? { source: 'app', host: r.host, port: r.port, secure: r.secure, user: r.username, pass: open(r.password_enc), from: r.from_addr || r.username } : fromEnv();
  } catch { cfg = fromEnv(); }     // table not created yet
  transport = null;
  return cfg;
}

export const emailEnabled = () => !!(cfg || fromEnv());
export const smtpSource = () => (cfg || fromEnv())?.source || '';

export function makeTransport(c) {
  return c.host === 'console' ? nodemailer.createTransport({ jsonTransport: true })
    : nodemailer.createTransport({ host: c.host, port: Number(c.port), secure: !!c.secure, auth: c.user ? { user: c.user, pass: c.pass } : undefined,
      connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 30_000 });
}
function getTransport() {
  if (!cfg) cfg = fromEnv();
  if (!transport && cfg) transport = makeTransport(cfg);
  return transport;
}

/** Sends a plain-text email and records it in email_log. Returns { ok, error }. */
export async function sendMail({ to, cc, subject, text, caseId = null, userId = null }) {
  const list = [].concat(to).filter(Boolean);
  if (!emailEnabled()) return { ok: false, error: 'Email is not set up. An admin can add the sending server under Email setup.' };
  if (!list.length) return { ok: false, error: 'No recipients.' };
  try {
    await getTransport().sendMail({ from: cfg.from, to: list.join(', '), cc, subject, text });
    if (cfg.host === 'console') console.log(`[email] "${subject}" → ${list.join(', ')}`);
    await query('INSERT INTO email_log(case_id, to_addrs, subject, status, sent_by) VALUES ($1,$2,$3,$4,$5)', [caseId, list.join(', '), subject, 'sent', userId]);
    return { ok: true };
  } catch (e) {
    await query('INSERT INTO email_log(case_id, to_addrs, subject, status, error, sent_by) VALUES ($1,$2,$3,$4,$5,$6)', [caseId, list.join(', '), subject, 'failed', e.message.slice(0, 500), userId]);
    return { ok: false, error: 'The email could not be sent. Check the sending server under Email setup.' };
  }
}
