// The real Cyber Case Desk API, mounted exactly like server/src/index.js, answering requests inside the page.
import express from 'express';
import { ZodError } from 'zod';
import authRoutes, { requireAuth } from '@server/src/auth.js';
import caseRoutes from '@server/src/routes/cases.js';
import approvalRoutes from '@server/src/routes/approvals.js';
import bankRoutes from '@server/src/routes/banks.js';
import lawyerRoutes from '@server/src/routes/lawyers.js';
import userRoutes from '@server/src/routes/users.js';
import recoveryRoutes from '@server/src/routes/recoveries.js';
import reportRoutes from '@server/src/routes/reports.js';
import attachmentRoutes, { uploadToCase } from '@server/src/routes/attachments.js';
import settingsRoutes from '@server/src/routes/settings.js';
import importRoutes from '@server/src/routes/import.js';
import aiRoutes from '@server/src/routes/ai.js';
import viewRoutes from '@server/src/routes/views.js';
import customerRoutes from '@server/src/routes/customers.js';
import adminRoutes from '@server/src/routes/admin.js';
import portalRoutes from '@server/src/routes/portal.js';
import inboxRoutes from '@server/src/routes/inbox.js';
import reconRoutes from '@server/src/routes/recon.js';
import mailRoutes from '@server/src/routes/mail.js';
import { loadSmtp } from '@server/src/mailer.js';

const app = express();
app.get('/api/health', (req, res) => res.json({ ok: true, online: true }));
app.use('/api/auth', authRoutes);
app.use('/api', requireAuth);
app.use('/api', (req, res, next) => (req.user.role === 'customer' && !req.path.startsWith('/portal/') ? next(Object.assign(new Error('Not available.'), { status: 403 })) : next()));
app.use('/api/portal', portalRoutes);
app.use('/api/inbox', inboxRoutes);
app.use('/api/recon', reconRoutes);
app.use('/api/mail', mailRoutes);
app.post('/api/cases/:id/attachments', ...uploadToCase);
app.use('/api/cases', caseRoutes);
app.use('/api/approvals', approvalRoutes);
app.use('/api/banks', bankRoutes);
app.use('/api/lawyers', lawyerRoutes);
app.use('/api/users', userRoutes);
app.use('/api/recoveries', recoveryRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/attachments', attachmentRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/import', importRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/views', viewRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/admin', adminRoutes);
app.use((err, req, res, next) => {
  if (err instanceof ZodError) return res.status(400).json({ error: err.issues.map(i => i.message).join(' ') });
  if (err.code === '23505') return res.status(409).json({ error: 'This record already exists.' });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'The file is too large.' });
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? (err.message?.includes('online demo') ? err.message : 'Something went wrong on the server.') : err.message });
});
await loadSmtp();

const jar = {};   // the session cookie, kept for this visit
export async function handle({ method, url, body, form }) {
  const u = new URL(url, 'https://demo.local');
  const query = {};
  for (const [k, v] of u.searchParams) query[k] = k in query ? [].concat(query[k], v) : v;
  const req = { method, url: u.pathname + u.search, originalUrl: u.pathname + u.search, path: u.pathname, baseUrl: '', query, body: body || {}, _form: form, params: {},
    cookies: { ...jar }, headers: {}, ip: '127.0.0.1', get: () => undefined, header: () => undefined };
  return new Promise(resolve => {
    const headers = {};
    const res = {
      statusCode: 200, headersSent: false,
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { headers[k.toLowerCase()] = v; return this; }, set(k, v) { return this.setHeader(k, v); }, getHeader: k => headers[k.toLowerCase()], type(t) { headers['content-type'] = t; return this; },
      cookie(n, v) { jar[n] = v; return this; }, clearCookie(n) { delete jar[n]; return this; },
      json(o) { if (this.headersSent) return; this.headersSent = true; resolve({ status: this.statusCode, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(o ?? null) }); },
      send(x) { if (this.headersSent) return; this.headersSent = true; resolve({ status: this.statusCode, headers: { 'content-type': 'text/plain', ...headers }, body: x }); },
      end(x) { this.send(x ?? ''); }
    };
    app.handle(req, res, err => { if (!res.headersSent) res.status(err ? err.status || 500 : 404).json({ error: err ? err.message : 'Not found.' }); });
  });
}
