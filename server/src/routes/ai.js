import express from 'express';
import multer from 'multer';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { query } from '../db.js';
import { h, fail, can, getSettings, isOpen, isEscalated, ageOf, accessClause, CASE_SELECT, CHECKLIST, today } from '../util.js';
import { loadCase } from './cases.js';

const r = express.Router();
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const client = () => {
  if (!process.env.ANTHROPIC_API_KEY) fail(503, 'Claude features are not set up. Add ANTHROPIC_API_KEY on the server.');
  return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
};
const textOf = msg => msg.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, f, cb) => (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(f.mimetype) ? cb(null, true) : cb(Object.assign(new Error('Use a JPG, PNG or WebP image.'), { status: 400 }))) });

/* Read a police notice / NCRP acknowledgement / bank letter and return form fields. */
r.post('/read-notice', imageUpload.single('image'), h(async (req, res) => {
  if (!req.file) fail(400, 'Upload an image of the notice.');
  const prompt = `The image is an Indian cyber-crime document: a police notice, an NCRP complaint acknowledgement, or a bank lien/debit-freeze letter. Extract the fields below. Reply with ONLY a JSON object, no other text. Use "" for anything not clearly present; never guess.
{"caseNo":"acknowledgement, complaint, case or FIR number","caseDate":"YYYY-MM-DD","platform":"one of: NCRP (cybercrime.gov.in), 1930 helpline, Police station, Bank complaint, Court notice","state":"","city":"","area":"","policeStation":"","officerName":"name with rank","officerPhone":"","officerEmail":"","utr":"UTR, RRN or transaction reference","txnDate":"YYYY-MM-DD","txnAmount":"number only","disputeAmount":"number only","accountNumber":"bank account number","accountAction":"Debit freeze or Lien or empty","frozenAmount":"number only","level":"Layer 1, Layer 2, Layer 3 or Layer 4+ if stated"}`;
  const msg = await client().messages.create({ model: MODEL, max_tokens: 1200, messages: [{ role: 'user', content: [
    { type: 'image', source: { type: 'base64', media_type: req.file.mimetype, data: req.file.buffer.toString('base64') } },
    { type: 'text', text: prompt }] }] });
  let data;
  try { data = JSON.parse(textOf(msg).replace(/```json|```/g, '').trim()); } catch { fail(422, 'Couldn’t read case details from this image. Try a clearer photo.'); }
  if (data.accountNumber) {
    const an = String(data.accountNumber).replace(/\D/g, '');
    const { rows } = await query(`SELECT id FROM bank_accounts WHERE regexp_replace(account_number, '\\D', '', 'g') = $1 OR (length($1) >= 6 AND account_number LIKE '%' || right($1, 6)) LIMIT 1`, [an]);
    data.bankAccountId = rows[0]?.id || null;
  }
  res.json(data);
}));

function caseBrief(c, extra) {
  return JSON.stringify({ caseNo: c.case_no, caseDate: c.case_date, today: today(), status: c.status, ageDays: ageOf(c), level: c.level, platform: c.platform, location: [c.city, c.state].filter(Boolean).join(', '), bank: c.bank_name,
    accountAction: c.account_action, heldAmount: c.frozen_amount, disputeAmount: c.dispute_amount, lawyer: c.lawyer_name || null, nextFollowUp: c.next_follow_up, solvedOn: c.resolved_date, lienRemoval: c.bank_release,
    costs: { lawyerFees: c.lawyer_fees, disputePaid: c.dispute_paid, other: c.other_exp }, ...extra });
}

r.post('/case-summary/:id', h(async (req, res) => {
  const s = await getSettings();
  const c = await loadCase(req.params.id, req.user);
  const [hist, atts, appr] = await Promise.all([
    query('SELECT text, created_at FROM case_history WHERE case_id = $1 ORDER BY created_at DESC LIMIT 15', [c.id]),
    query('SELECT DISTINCT label FROM attachments WHERE case_id = $1', [c.id]),
    query(`SELECT type FROM approvals WHERE case_id = $1 AND status = 'Pending'`, [c.id])
  ]);
  const labels = atts.rows.map(x => x.label);
  const brief = caseBrief(c, { escalationOverdue: isEscalated(c, s), documents: CHECKLIST.map(l => ({ doc: l, attached: labels.includes(l) })), pendingApprovals: appr.rows.map(x => x.type), history: hist.rows.map(x => `${x.created_at.toISOString().slice(0, 10)}: ${x.text}`) });
  const msg = await client().messages.create({ model: MODEL, max_tokens: 700, messages: [{ role: 'user', content:
    `You are helping the operations team of an Indian payments company manage a cyber-crime complaint case (account lien / debit freeze, police NOC, lawyer). Using only the case data below, write: (1) a 2-3 sentence plain summary of where the case stands, (2) "Next steps:" with up to 4 short concrete actions, most urgent first, (3) "Risks:" one line if anything is overdue, missing or stuck. Plain text, no markdown. Do not invent facts.\n\nCase data: ${brief}` }] });
  res.json({ text: textOf(msg) });
}));

async function snapshot(user) {
  const s = await getSettings();
  const p = []; const w = accessClause(user, p);
  const cs = (await query(`${CASE_SELECT} WHERE ${w}`, p)).rows;
  const by = fn => cs.reduce((m, c) => { const k = fn(c) || 'Not set'; const x = m[k] = m[k] || { cases: 0, open: 0, disputed: 0, held: 0 }; x.cases++; x.disputed += Number(c.dispute_amount); if (isOpen(c.status)) { x.open++; x.held += Number(c.frozen_amount); } return m; }, {});
  return { s, cs, data: { today: today(), company: s.companyName, totalCases: cs.length, byStatus: by(c => c.status), byBank: by(c => c.bank_name), byLawyer: user.role === 'lawyer' ? undefined : by(c => c.lawyer_name || 'No lawyer'),
    escalations: cs.filter(c => isEscalated(c, s)).map(c => ({ caseNo: c.case_no, bank: c.bank_name })), overdueFollowUps: cs.filter(c => isOpen(c.status) && c.next_follow_up && c.next_follow_up < today()).map(c => c.case_no),
    cases: cs.slice(0, 400).map(c => ({ caseNo: c.case_no, status: c.status, customer: c.customer_name, bank: c.bank_name, city: c.city, disputed: Number(c.dispute_amount), held: Number(c.frozen_amount), lawyer: c.lawyer_name, age: ageOf(c), followUp: c.next_follow_up })) } };
}

/* Ask a question about the cases the user can see. Body: { messages: [{role, content}] } */
r.post('/ask', h(async (req, res) => {
  const { messages } = z.object({ messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(4000) })).min(1).max(20) }).parse(req.body);
  const { data } = await snapshot(req.user);
  const system = `You are an assistant inside Cyber Case Desk, a tool an Indian payments company uses to track cyber-crime complaints: bank account liens and debit freezes, police NOCs, lawyers, settlement costs and recovery from clients. Answer using only the desk data provided. Be concise, plain text, quote case numbers and rupee amounts, and never invent data. If the data can't answer it, say so.\n\nDesk data (JSON): ${JSON.stringify(data)}`;
  const msg = await client().messages.create({ model: MODEL, max_tokens: 1000, system, messages });
  res.json({ text: textOf(msg) });
}));

r.post('/management-report', h(async (req, res) => {
  if (!can(req.user, 'reports')) fail(403, 'Not available.');
  const { data } = await snapshot(req.user);
  const from = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const rec = (await query('SELECT coalesce(sum(inr_value),0) AS v FROM recoveries WHERE date >= $1', [from])).rows[0].v;
  const msg = await client().messages.create({ model: MODEL, max_tokens: 1200, messages: [{ role: 'user', content:
    `Write a one-page management report for the CEO about the cyber-crime complaint desk for the last 30 days (from ${from}). Use only the data. Plain text: a title line; "Summary" (3 sentences); "Key numbers"; "Needs attention" (up to 5 lines naming cases or customers); "Recommendations" (up to 3 lines). Do not invent anything.\n\nRecovered from clients in period: ${rec}\nData: ${JSON.stringify(data)}` }] });
  res.json({ text: textOf(msg) });
}));

export default r;
