import express from 'express';
import { z } from 'zod';
import { h, getSettings, saveSettings } from '../util.js';
import { requireRole } from '../auth.js';
import { ALERT_EVENTS, whatsappEnabled, whatsappProvider } from '../notify.js';
import { emailEnabled } from '../mailer.js';

const r = express.Router();
const view = v => ({ ...v, demoMode: process.env.DEMO_MODE === 'true', alertChannels: { email: emailEnabled(), whatsapp: whatsappEnabled() ? whatsappProvider() : '' }, alertEvents: ALERT_EVENTS });
r.get('/', h(async (req, res) => res.json(view(await getSettings()))));
r.put('/', requireRole('admin'), h(async (req, res) => {
  const b = z.object({
    approvalLimit: z.coerce.number().min(0).optional(), escalationDays: z.coerce.number().int().min(1).optional(), companyName: z.string().trim().min(1).max(200).optional(),
    autoAssign: z.enum(['off', 'balanced', 'state']).optional(), stateFallback: z.boolean().optional(),
    stateMap: z.array(z.object({ state: z.string().trim().min(1), lawyerId: z.coerce.number().int().positive() })).max(60).optional(),
    lawyerPick: z.boolean().optional(), opsCanAddLawyers: z.boolean().optional(), legalCanAddLawyers: z.boolean().optional(),
    digestEnabled: z.boolean().optional(), webhookUrl: z.string().trim().url('Enter a full webhook URL starting with https://').or(z.literal('')).optional(),
    webhookEvents: z.array(z.string()).max(20).optional(), portalShowUnreported: z.boolean().optional(), inboxApproval: z.boolean().optional(),
    customerAlerts: z.object(Object.fromEntries(Object.keys(ALERT_EVENTS).map(k => [k, z.boolean()]))).partial().optional()
  }).parse(req.body);
  const cur = await getSettings();
  const next = { ...cur, ...b, ...(b.customerAlerts ? { customerAlerts: { ...cur.customerAlerts, ...b.customerAlerts } } : {}) };
  await saveSettings(next);
  res.json(view(next));
}));
export default r;
