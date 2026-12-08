import express from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { h, fail, getSettings } from '../util.js';
import { requireRole } from '../auth.js';
import { sendMail, emailEnabled } from '../mailer.js';
import { emit, WEBHOOK_EVENTS } from '../webhooks.js';
import { runDigest } from '../jobs.js';

// Admin tools for email, webhooks and scheduled jobs.
const r = express.Router();
r.use(requireRole('admin'));

r.get('/integrations', h(async (req, res) => {
  const [emails, hooks, job] = await Promise.all([
    query(`SELECT e.id, e.to_addrs, e.subject, e.status, e.error, e.created_at, c.case_no FROM email_log e LEFT JOIN cases c ON c.id = e.case_id ORDER BY e.created_at DESC LIMIT 30`),
    query('SELECT id, event, url, status, error, created_at FROM webhook_log ORDER BY created_at DESC LIMIT 30'),
    query(`SELECT last_run FROM job_runs WHERE job = 'daily-digest'`)
  ]);
  res.json({
    email: { enabled: emailEnabled(), from: process.env.MAIL_FROM || '', mode: process.env.SMTP_HOST === 'console' ? 'console' : 'smtp' },
    txnLookup: { enabled: !!process.env.TXN_LOOKUP_URL },
    claude: { enabled: !!process.env.ANTHROPIC_API_KEY },
    digest: { hour: Number(process.env.DIGEST_HOUR ?? 9), lastRun: job.rows[0]?.last_run || null },
    webhookEvents: WEBHOOK_EVENTS,
    emailLog: emails.rows.map(e => ({ id: e.id, to: e.to_addrs, subject: e.subject, status: e.status, error: e.error, at: e.created_at, caseNo: e.case_no })),
    webhookLog: hooks.rows.map(w => ({ id: w.id, event: w.event, url: w.url, status: w.status, error: w.error, at: w.created_at }))
  });
}));

r.post('/test-email', h(async (req, res) => {
  const { to } = z.object({ to: z.string().trim().email('Enter an email address.') }).parse(req.body);
  const out = await sendMail({ to, subject: 'Cyber Case Desk test email', text: 'Email is working. You can now send NOC letters and daily summaries from Cyber Case Desk.', userId: req.user.id });
  if (!out.ok) fail(502, out.error);
  res.json({ ok: true });
}));

r.post('/test-webhook', h(async (req, res) => {
  if (!(await getSettings()).webhookUrl) fail(400, 'Save a webhook URL first.');
  emit('test', { message: 'Test event from Cyber Case Desk', by: req.user.username });
  res.json({ ok: true });
}));

r.post('/run-digest', h(async (req, res) => res.json(await runDigest({ force: true }))));

export default r;
