import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { h, fail, mask, getSettings, addHistory } from '../util.js';
import { requireRole } from '../auth.js';
import { loadCase, createCase, parseFields, OPS_FIELDS } from './cases.js';
import { ingest, parseEml, pollInbox, pollMailbox, analyse, fileIntoCase, imapReady } from '../inbox.js';
import { claudeReady } from '../notice.js';

const DIR = process.env.UPLOAD_DIR || './uploads';
const r = express.Router();
r.use(requireRole('admin', 'ops', 'legal', 'ceo'));
const canAct = u => ['admin', 'ops', 'legal'].includes(u.role);
const act = (req) => { if (!canAct(req.user)) fail(403, 'You can’t change inbox items.'); };
const emlUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 20 } });

const SELECT = `SELECT i.*, mr.name AS rule_name, mbx.name AS mailbox_name, cb.bank_name AS claim_bank_name, cb.account_number AS claim_account, ccu.name AS claim_customer_name,
  ckc.case_no AS claim_case_no, su.name AS submitted_by_name, au.name AS approved_by_name, b.bank_name, b.account_number, cu.name AS customer_name, mc.case_no AS match_case_no, mc.status AS match_case_status, cc.case_no AS case_no_done, u.name AS handled_by_name
  FROM inbox_items i LEFT JOIN mail_rules mr ON mr.id = i.rule_id LEFT JOIN mailboxes mbx ON mbx.id = i.mailbox_id LEFT JOIN bank_accounts b ON b.id = i.bank_account_id LEFT JOIN customers cu ON cu.id = i.customer_id
  LEFT JOIN cases mc ON mc.id = i.match_case_id LEFT JOIN cases cc ON cc.id = i.case_id LEFT JOIN users u ON u.id = i.handled_by
  LEFT JOIN bank_accounts cb ON cb.id = i.claim_bank_account_id LEFT JOIN customers ccu ON ccu.id = i.claim_customer_id LEFT JOIN cases ckc ON ckc.id = i.claim_case_id
  LEFT JOIN users su ON su.id = i.submitted_by LEFT JOIN users au ON au.id = i.approved_by`;

const dto = (i, user, full = false) => ({
  id: i.id, source: i.source, from: i.from_addr, fromName: i.from_name, subject: i.subject, receivedAt: i.received_at, kind: i.kind, readBy: i.read_by, status: i.status,
  caseNo: i.extracted?.caseNo || '', disputeAmount: Number(i.extracted?.disputeAmount || 0) || null, frozenAmount: Number(i.extracted?.frozenAmount || 0) || null,
  bankAccountId: i.bank_account_id, bankName: i.bank_name, accountNumber: i.account_number ? (['admin', 'ops'].includes(user.role) ? i.account_number : mask(i.account_number)) : '',
  customerId: i.customer_id, customerName: i.customer_name, matchCaseId: i.match_case_id, matchCaseNo: i.match_case_no, matchCaseStatus: i.match_case_status, matchReason: i.match_reason,
  caseId: i.case_id, doneCaseNo: i.case_no_done, ruleName: i.rule_name, mailboxName: i.mailbox_name,
  claim: i.claim, claimAction: i.claim_action, claimCustomerId: i.claim_customer_id, claimCustomerName: i.claim_customer_name, claimBankAccountId: i.claim_bank_account_id,
  claimBankName: i.claim_bank_name, claimAccount: i.claim_account ? (['admin', 'ops'].includes(user.role) ? i.claim_account : mask(i.claim_account)) : '', claimCaseId: i.claim_case_id, claimCaseNo: i.claim_case_no,
  submittedBy: i.submitted_by_name, submittedByMe: i.submitted_by === user.id, submittedAt: i.submitted_at, approvedBy: i.approved_by_name, approvedAt: i.approved_at, reviewNote: i.review_note,
  fromKeywords: i.extracted?._fromKeywords || [], handledBy: i.handled_by_name, handledAt: i.handled_at, note: i.note, fileCount: (i.files || []).length,
  ...(full ? { body: i.body, files: (i.files || []).map((f, n) => ({ n, name: f.name, mime: f.mime, size: f.size })), extracted: i.extracted } : {})
});

async function load(id) {
  const { rows: [i] } = await query(`${SELECT} WHERE i.id = $1`, [id]);
  if (!i) fail(404, 'Email not found.');
  return i;
}

r.get('/', h(async (req, res) => {
  const q = req.query.status;
  const where = { new: `i.status = 'new'`, pending: `i.status = 'pending'`, applied: `i.status IN ('converted','linked')`, ignored: `i.status = 'ignored'`, all: 'true' }[q] || `i.status = 'new'`;
  const mbs = (await query('SELECT name, username, last_error FROM mailboxes WHERE active')).rows;
  const rules = (await query('SELECT count(*)::int AS n FROM mail_rules WHERE active')).rows[0].n;
  const [items, counts] = await Promise.all([
    query(`${SELECT} WHERE ${where} ORDER BY ${q === 'pending' ? 'i.submitted_at' : 'i.received_at'} DESC LIMIT 300`),
    query('SELECT status, count(*)::int AS n FROM inbox_items GROUP BY status')
  ]);
  const c = Object.fromEntries(counts.rows.map(x => [x.status, x.n]));
  res.json({ items: items.rows.map(i => dto(i, req.user)), counts: { new: c.new || 0, pending: c.pending || 0, applied: (c.converted || 0) + (c.linked || 0), ignored: c.ignored || 0 }, approval: (await getSettings()).inboxApproval !== false,
    mailbox: { ready: imapReady() || mbs.length > 0, address: [...new Set([...mbs.map(m => m.username).filter(Boolean), ...(imapReady() ? [process.env.IMAP_USER] : [])])].join(', '), count: mbs.length + (imapReady() ? 1 : 0), errors: mbs.filter(m => m.last_error).map(m => `${m.name}: ${m.last_error}`), rules: rules, claude: claudeReady() } });
}));

r.get('/:id', h(async (req, res) => res.json(dto(await load(req.params.id), req.user, true))));

r.get('/:id/files/:n', h(async (req, res) => {
  const i = await load(req.params.id);
  const f = (i.files || [])[Number(req.params.n)];
  if (!f) fail(404, 'File not found.');
  const file = path.resolve(DIR, f.stored);
  if (!fs.existsSync(file)) fail(404, 'The file is missing from storage.');
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(file).pipe(res);
}));

// Forwarded or saved emails: .eml files (Outlook and Gmail can both save a message as .eml).
r.post('/upload', emlUpload.array('files', 20), h(async (req, res) => {
  act(req);
  if (!req.files?.length) fail(400, 'Choose one or more .eml files.');
  let added = 0, dup = 0;
  for (const f of req.files) {
    if (!/\.eml$/i.test(f.originalname) && f.mimetype !== 'message/rfc822') fail(400, `${f.originalname} isn’t an email file. Save the email as .eml and upload that.`);
    (await ingest(await parseEml(f.buffer), 'upload')) ? added++ : dup++;
  }
  res.status(201).json({ added, duplicates: dup });
}));

r.post('/paste', h(async (req, res) => {
  act(req);
  const b = z.object({ from: z.string().trim().max(200).optional().default(''), subject: z.string().trim().max(500).optional().default(''), body: z.string().trim().min(20, 'Paste the email text.').max(100_000) }).parse(req.body);
  const m = b.from.match(/^(.*?)\s*<([^>]+)>$/);
  const id = await ingest({ fromAddr: m ? m[2] : b.from, fromName: m ? m[1].replace(/"/g, '') : '', subject: b.subject || '(pasted email)', text: b.body, date: new Date() }, 'paste');
  if (!id) fail(409, 'This email is already in the inbox.');
  res.status(201).json({ id });
}));

r.post('/check', h(async (req, res) => {
  act(req);
  const mbs = (await query('SELECT * FROM mailboxes WHERE active ORDER BY id')).rows;
  if (!mbs.length && !imapReady()) fail(400, 'No mailbox is set up yet. An admin can add one under Email setup.');
  let added = 0; const errors = [];
  for (const mb of mbs) { const r2 = await pollMailbox(mb); if (r2.ok) added += r2.added; else errors.push(`${mb.name}: ${r2.error}`); }
  if (imapReady()) { const r2 = await pollInbox().catch(e => ({ error: e.message })); added += r2.added || 0; if (r2.error) errors.push(r2.error); }
  res.json({ added, errors });
}));

// Read the email again, for example after adding the bank account it mentions.
r.post('/:id/reread', h(async (req, res) => {
  act(req);
  const i = await load(req.params.id);
  if (i.status !== 'new') fail(400, 'This email has already been handled.');
  const x = await analyse({ subject: i.subject, body: i.body, fromAddr: i.from_addr, files: i.files || [] });
  await query('UPDATE inbox_items SET extracted = $2, kind = $3, read_by = $4, bank_account_id = $5, customer_id = $6, match_case_id = $7, match_reason = $8 WHERE id = $1',
    [i.id, x.extracted, x.kind, x.readBy, x.bankAccountId, x.customerId, x.matchCaseId, x.matchReason]);
  res.json({ ok: true });
}));

r.post('/:id/ignore', h(async (req, res) => {
  act(req);
  const { note } = z.object({ note: z.string().trim().max(300).optional().default('') }).parse(req.body || {});
  const { rowCount } = await query(`UPDATE inbox_items SET status = 'ignored', note = $2, handled_by = $3, handled_at = now() WHERE id = $1 AND status IN ('new','pending')`, [req.params.id, note, req.user.id]);
  if (!rowCount) fail(409, 'This email has already been handled.');
  res.json({ ok: true });
}));

r.post('/:id/restore', h(async (req, res) => {
  act(req);
  const { rowCount } = await query(`UPDATE inbox_items SET status = 'new', note = '', handled_by = NULL, handled_at = NULL WHERE id = $1 AND status = 'ignored'`, [req.params.id]);
  if (!rowCount) fail(409, 'Only ignored emails can be brought back.');
  res.json({ ok: true });
}));

/* ---------- claim → approve → apply ----------
   Nothing from an email reaches a case until someone has mapped it to a customer, checked the details,
   and (when approval is on) a second person has approved it. Until then it stays Unclaimed. */
const DETAIL_KEYS = ['caseNo', 'caseDate', 'platform', 'state', 'city', 'area', 'policeStation', 'officerName', 'officerPhone', 'officerEmail', 'utr', 'txnDate', 'txnAmount', 'disputeAmount', 'accountAction', 'frozenAmount', 'actionDate', 'level'];
const claimSchema = z.object({
  customerId: z.coerce.number().int().positive('Choose the customer.'),
  action: z.enum(['create', 'link'], { errorMap: () => ({ message: 'Choose whether to create a case or add to an existing one.' }) }),
  bankAccountId: z.coerce.number().int().positive().optional(),
  caseId: z.coerce.number().int().positive().optional(),
  fields: z.record(z.string(), z.any()).default({})
});
/** Keeps only known details, trimmed; empty ones are dropped. */
const tidy = f => Object.fromEntries(DETAIL_KEYS.filter(k => f[k] !== undefined && f[k] !== null && String(f[k]).trim() !== '').map(k => [k, typeof f[k] === 'string' ? f[k].trim() : f[k]]));

async function checkClaim(b, user) {
  const { rows: [cu] } = await query('SELECT id, name, active FROM customers WHERE id = $1', [b.customerId]);
  if (!cu) fail(400, 'That customer doesn’t exist.');
  const fields = tidy(b.fields);
  if (b.action === 'create') {
    if (!b.bankAccountId) fail(400, 'Choose the customer’s bank account.');
    const { rows: [ba] } = await query('SELECT customer_id FROM bank_accounts WHERE id = $1', [b.bankAccountId]);
    if (!ba || ba.customer_id !== cu.id) fail(400, 'That bank account doesn’t belong to this customer.');
    // Same checks as Register case, so approval can't fail on a missing detail.
    parseFields({ ...fields, bankAccountId: b.bankAccountId, accountAction: fields.accountAction || 'Not marked yet' }, [...OPS_FIELDS, 'level'].filter(k => k !== 'country'), { partial: false });
    const { rows: [dup] } = await query(`SELECT id, case_no FROM cases WHERE lower(regexp_replace(case_no, '[^A-Za-z0-9]', '', 'g')) = lower(regexp_replace($1, '[^A-Za-z0-9]', '', 'g'))`, [fields.caseNo]);
    if (dup) fail(400, `Case ${dup.case_no} already exists. Choose “Add to an existing case” instead.`);
    return { fields, bankAccountId: b.bankAccountId, caseId: null };
  }
  if (!b.caseId) fail(400, 'Choose the case to add this email to.');
  const c = await loadCase(b.caseId, user);
  if (c.customer_id !== cu.id) fail(400, `Case ${c.case_no} belongs to ${c.customer_name}, not ${cu.name}.`);
  return { fields, bankAccountId: c.bank_account_id, caseId: c.id };
}

async function apply(item, approver) {
  const fields = item.claim || {};
  const checkedBy = item.submitted_by_name || 'someone';
  const note = item.submitted_by === approver.id ? `Checked and applied by ${approver.name}` : `Checked by ${checkedBy}, approved by ${approver.name}`;
  if (item.claim_action === 'create') {
    const body = { ...fields, accountAction: fields.accountAction || 'Not marked yet', bankAccountId: item.claim_bank_account_id, customerId: item.claim_customer_id, country: 'India', status: 'Open', reportedToCustomer: false };
    return createCase(body, approver, async (db, caseId) => {
      await fileIntoCase(db, item, caseId, approver.id, 'converted');
      await addHistory(db, caseId, approver.id, `${note}.`, 'file');
    });
  }
  const c = await loadCase(item.claim_case_id, approver);
  await tx(async db => {
    await fileIntoCase(db, item, c.id, approver.id, 'linked');
    const marks = [];
    // A lien the email reports, on an open case that doesn't show one yet, is recorded.
    if (fields.accountAction && fields.accountAction !== 'Not marked yet' && (!c.account_action || c.account_action === 'Not marked yet') && ['Open', 'Under legal'].includes(c.status)) {
      await db.query('UPDATE cases SET account_action = $2, frozen_amount = COALESCE($3, frozen_amount), action_date = COALESCE($4, action_date, current_date), updated_at = now() WHERE id = $1',
        [c.id, fields.accountAction, fields.frozenAmount ? Number(fields.frozenAmount) : null, fields.actionDate || null]);
      marks.push(`lien marked: ${fields.accountAction}${fields.frozenAmount ? ' ₹' + Number(fields.frozenAmount).toLocaleString('en-IN') : ''}`);
    }
    const shown = Object.entries(fields).filter(([k]) => k !== 'accountAction').map(([k, v]) => `${k} ${v}`).slice(0, 8).join(', ');
    await addHistory(db, c.id, approver.id, `${note}.${marks.length ? ' ' + marks.join('; ') + '.' : ''}${shown ? ' Details in the email: ' + shown + '.' : ''}`, 'file');
  });
  return c.id;
}

async function loadForUpdate(id) {
  const { rows: [i] } = await query(`${SELECT} WHERE i.id = $1`, [id]);
  if (!i) fail(404, 'Email not found.');
  return i;
}

// Map to a customer, check the details, and send for approval (or apply, when approval is switched off).
r.post('/:id/claim', h(async (req, res) => {
  act(req);
  if (!req.body?.customerId) fail(400, 'Choose the customer.');
  const b = claimSchema.parse(req.body);
  const i = await loadForUpdate(req.params.id);
  if (!(i.status === 'new' || (i.status === 'pending' && i.submitted_by === req.user.id))) fail(409, i.status === 'pending' ? 'Someone else has already sent this email for approval.' : 'This email has already been handled.');
  const x = await checkClaim(b, req.user);
  const { rowCount } = await query(`UPDATE inbox_items SET status = 'pending', claim = $2, claim_action = $3, claim_customer_id = $4, claim_bank_account_id = $5, claim_case_id = $6,
      submitted_by = $7, submitted_at = now(), review_note = '' WHERE id = $1 AND status IN ('new','pending')`,
    [i.id, x.fields, b.action, b.customerId, x.bankAccountId, x.caseId, req.user.id]);
  if (!rowCount) fail(409, 'This email has already been handled.');
  const s = await getSettings();
  if (s.inboxApproval === false) {
    const item = await loadForUpdate(i.id);
    const caseId = await apply(item, req.user);
    await query('UPDATE inbox_items SET approved_by = $2, approved_at = now() WHERE id = $1', [i.id, req.user.id]);
    return res.json({ applied: true, caseId });
  }
  res.json({ applied: false });
}));

r.post('/:id/approve', h(async (req, res) => {
  act(req);
  const s = await getSettings();
  const i = await loadForUpdate(req.params.id);
  if (i.status !== 'pending') fail(409, 'This email isn’t waiting for approval.');
  if (s.inboxApproval !== false && i.submitted_by === req.user.id) fail(403, 'Someone else has to approve what you checked.');
  // Claim it first, so two people approving at once can't apply it twice.
  const { rowCount } = await query(`UPDATE inbox_items SET approved_by = $2, approved_at = now() WHERE id = $1 AND status = 'pending' AND approved_by IS NULL`, [i.id, req.user.id]);
  if (!rowCount) fail(409, 'Someone is already approving this email.');
  try {
    const caseId = await apply(i, req.user);
    res.json({ ok: true, caseId });
  } catch (e) {
    await query('UPDATE inbox_items SET approved_by = NULL, approved_at = NULL WHERE id = $1', [i.id]);
    throw e;
  }
}));

// Send it back to Unclaimed with a reason (the approver), or take it back (the person who sent it).
r.post('/:id/send-back', h(async (req, res) => {
  act(req);
  const { note } = z.object({ note: z.string().trim().max(300).optional().default('') }).parse(req.body || {});
  const i = await loadForUpdate(req.params.id);
  if (i.status !== 'pending') fail(409, 'This email isn’t waiting for approval.');
  if (i.submitted_by !== req.user.id && note.length < 3) fail(400, 'Say what needs fixing.');
  await query(`UPDATE inbox_items SET status = 'new', review_note = $2 WHERE id = $1 AND status = 'pending'`, [i.id, i.submitted_by === req.user.id && !note ? '' : `${req.user.name}: ${note}`]);
  res.json({ ok: true });
}));

export default r;
