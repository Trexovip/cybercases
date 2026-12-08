import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import authRoutes, { requireAuth } from './auth.js';
import caseRoutes from './routes/cases.js';
import approvalRoutes from './routes/approvals.js';
import bankRoutes from './routes/banks.js';
import lawyerRoutes from './routes/lawyers.js';
import userRoutes from './routes/users.js';
import recoveryRoutes from './routes/recoveries.js';
import reportRoutes from './routes/reports.js';
import attachmentRoutes from './routes/attachments.js';
import settingsRoutes from './routes/settings.js';
import importRoutes from './routes/import.js';
import aiRoutes from './routes/ai.js';
import { uploadToCase } from './routes/attachments.js';
import viewRoutes from './routes/views.js';
import customerRoutes from './routes/customers.js';
import adminRoutes from './routes/admin.js';
import portalRoutes from './routes/portal.js';
import inboxRoutes from './routes/inbox.js';
import reconRoutes from './routes/recon.js';
import mailRoutes from './routes/mail.js';
import { loadSmtp } from './mailer.js';
import { startJobs } from './jobs.js';

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.startsWith('change-me')) {
  if (process.env.NODE_ENV === 'production') { console.error('Set a strong JWT_SECRET before running in production.'); process.exit(1); }
  console.warn('Warning: JWT_SECRET is not set to a strong value.');
}

const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173', credentials: true }));
app.use(express.json({ limit: '6mb' }));
app.use(cookieParser());

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);
app.use('/api', requireAuth);
// Customer logins may use only the portal API. Everything else is for staff and lawyers.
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

// Serve the built React app in production (client/dist).
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../client/dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.use((err, req, res, next) => {
  if (err instanceof ZodError) return res.status(400).json({ error: err.issues.map(i => i.message).join(' ') });
  if (err.code === '23505') return res.status(409).json({ error: 'This record already exists.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request body isn’t valid JSON.' });
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'The file is too large.' });
  const status = err.status || 500;
  if (status === 500) console.error(err);
  res.status(status).json({ error: status === 500 ? 'Something went wrong on the server.' : err.message });
});

const port = Number(process.env.PORT || 4000);
await loadSmtp();
app.listen(port, () => console.log(`Cyber Case Desk API on http://localhost:${port}`));
if (process.env.NODE_ENV !== 'test') startJobs();
