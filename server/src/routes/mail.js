/* Email setup: mailboxes to read (IMAP), the sending server (SMTP), and read rules. */
import express from 'express';
import { z } from 'zod';
import { query } from '../db.js';
import { h, fail } from '../util.js';
import { requireRole } from '../auth.js';
import { seal, open } from '../secret.js';
import { loadSmtp, makeTransport, emailEnabled, smtpSource } from '../mailer.js';
import { testMailbox, pollMailbox, imapReady, imapError } from '../inbox.js';
import { ruleMatches, readWithLabels, clearRuleCache, LABEL_FIELDS, keywordsOf } from '../mailrules.js';
import { readWithRules } from '../notice.js';
import { ZOHO_DCS, ZOHO_SCOPES, exchangeCode, zohoAccounts, zohoFolders, testZoho, forgetToken } from '../zoho.js';

const r = express.Router();
const admin = requireRole('admin');
const rulesTeam = requireRole('admin', 'ops', 'legal');
const host = z.string().trim().min(3, 'Enter the server name, for example imap.gmail.com.').max(200).regex(/^[a-z0-9.-]+$/i, 'Use only the server name, for example imap.zoho.in.');

/* ---------- mailboxes ---------- */
const mbSchema = z.object({
  name: z.string().trim().min(2, 'Give the mailbox a name.').max(80), host, port: z.coerce.number().int().min(1).max(65535).default(993), tls: z.boolean().default(true),
  username: z.string().trim().min(3, 'Enter the login, usually the email address.').max(200), password: z.string().max(500).optional(),
  folder: z.string().trim().max(120).default('INBOX'), pollMinutes: z.coerce.number().int().min(1).max(1440).default(5),
  onlyRules: z.boolean().default(true), markRead: z.boolean().default(false), backfillDays: z.coerce.number().int().min(0).max(90).default(3), active: z.boolean().default(true)
});
const mbDTO = m => ({ id: m.id, kind: m.kind || 'imap', name: m.name,
  zoho: m.kind === 'zoho' ? { dc: m.zoho?.dc, clientId: m.zoho?.clientId, shared: m.zoho?.shared || '', accountId: m.zoho?.accountId || '', accountEmail: m.zoho?.accountEmail || '', accountName: m.zoho?.accountName || '',
    folderId: m.zoho?.folderId || '', folderName: m.zoho?.folderName || '', connected: !!m.zoho_refresh_enc, connectedAt: m.zoho?.connectedAt || null } : null, host: m.host, port: m.port, tls: m.tls, username: m.username, passwordSet: !!m.password_enc, folder: m.folder, pollMinutes: m.poll_minutes,
  onlyRules: m.only_rules, markRead: m.mark_read, backfillDays: m.backfill_days, active: m.active, lastCheckedAt: m.last_checked_at, lastError: m.last_error, lastCounts: m.last_counts,
  emails: Number(m.emails || 0), rules: Number(m.rules || 0) });

r.get('/mailboxes', rulesTeam, h(async (req, res) => {
  const { rows } = await query(`SELECT m.*, (SELECT count(*) FROM inbox_items i WHERE i.mailbox_id = m.id) AS emails, (SELECT count(*) FROM mail_rules x WHERE x.mailbox_id = m.id) AS rules FROM mailboxes m ORDER BY m.name`);
  res.json({ mailboxes: rows.map(mbDTO), envMailbox: imapReady() ? process.env.IMAP_USER : '' });
}));

r.post('/mailboxes', admin, h(async (req, res) => {
  const b = mbSchema.parse(req.body);
  if (!b.password) fail(400, 'Enter the password (for Gmail or Zoho, an app password).');
  const { rows: [m] } = await query(`INSERT INTO mailboxes(name, host, port, tls, username, password_enc, folder, poll_minutes, only_rules, mark_read, backfill_days, active)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [b.name, b.host.toLowerCase(), b.port, b.tls, b.username, seal(b.password), b.folder || 'INBOX', b.pollMinutes, b.onlyRules, b.markRead, b.backfillDays, b.active]);
  res.status(201).json({ id: m.id });
}));

r.put('/mailboxes/:id', admin, h(async (req, res) => {
  const { rows: [cur] } = await query('SELECT * FROM mailboxes WHERE id = $1', [req.params.id]);
  if (!cur) fail(404, 'Mailbox not found.');
  if (cur.kind === 'zoho') return saveZoho(cur, req, res);
  const b = mbSchema.parse(req.body);
  // Changing the server, login or folder starts reading afresh from the backfill window.
  const moved = cur.host !== b.host.toLowerCase() || cur.username !== b.username || cur.folder !== (b.folder || 'INBOX');
  await query(`UPDATE mailboxes SET name=$2, host=$3, port=$4, tls=$5, username=$6, password_enc=COALESCE($7, password_enc), folder=$8, poll_minutes=$9, only_rules=$10, mark_read=$11, backfill_days=$12, active=$13
    ${moved ? ', uid_validity = NULL, last_uid = NULL' : ''} WHERE id=$1`,
    [cur.id, b.name, b.host.toLowerCase(), b.port, b.tls, b.username, b.password ? seal(b.password) : null, b.folder || 'INBOX', b.pollMinutes, b.onlyRules, b.markRead, b.backfillDays, b.active]);
  res.json({ ok: true });
}));

r.delete('/mailboxes/:id', admin, h(async (req, res) => {
  await query('DELETE FROM mailboxes WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

// Test sign-in: with the form's values (before saving) or a saved mailbox.
r.post('/mailboxes/test', admin, h(async (req, res) => {
  if (req.body.kind === 'zoho') {
    const mb = await zohoBox(req.body.id);
    const shared = String(req.body.shared ?? '').trim().toLowerCase();
    try { return res.json(await testZoho({ ...mb, zoho: { ...mb.zoho, shared, accountId: shared ? '' : String(req.body.accountId || mb.zoho.accountId || ''), folderId: String(req.body.folderId || '') } })); }
    catch (e) { fail(400, e.message); }
  }
  const b = mbSchema.partial({ name: true }).parse(req.body);
  let password = b.password;
  if (!password && req.body.id) password = open((await query('SELECT password_enc FROM mailboxes WHERE id = $1', [req.body.id])).rows[0]?.password_enc);
  if (!password) fail(400, 'Enter the password to test.');
  try { res.json(await testMailbox({ host: b.host, port: b.port, tls: b.tls, username: b.username, password, folder: b.folder || 'INBOX' })); }
  catch (e) { fail(400, imapError(e, { host: b.host, port: b.port, folder: b.folder })); }
}));

r.post('/mailboxes/:id/check', rulesTeam, h(async (req, res) => {
  const { rows: [mb] } = await query('SELECT * FROM mailboxes WHERE id = $1', [req.params.id]);
  if (!mb) fail(404, 'Mailbox not found.');
  const out = await pollMailbox(mb);
  if (!out.ok) fail(400, out.error);
  res.json(out);
}));

/* ---------- Zoho Mail (API): shared mailboxes and accounts without IMAP ---------- */
async function zohoBox(id) {
  const { rows: [mb] } = await query(`SELECT * FROM mailboxes WHERE id = $1 AND kind = 'zoho'`, [id]);
  if (!mb) fail(404, 'Zoho mailbox not found.');
  return mb;
}
const zohoErr = fn => h(async (req, res) => { try { await fn(req, res); } catch (e) { if (e.zoho) fail(400, e.message); throw e; } });
const dcs = ZOHO_DCS.map(([v]) => v);

r.get('/zoho/meta', admin, (req, res) => res.json({ dcs: ZOHO_DCS.map(([value, label]) => ({ value, label })), scopes: ZOHO_SCOPES }));

// Connect: swap a Self Client code for a lasting connection, or reuse the connection of another Zoho mailbox.
// Creates the mailbox switched off; it is switched on once a mailbox (account) and folder are chosen.
r.post('/zoho/connect', admin, zohoErr(async (req, res) => {
  const b = z.object({
    mailboxId: z.coerce.number().int().positive().optional(), fromMailboxId: z.coerce.number().int().positive().optional(),
    name: z.string().trim().max(80).optional(), dc: z.string().optional(), clientId: z.string().trim().max(200).optional(),
    clientSecret: z.string().trim().max(200).optional(), code: z.string().trim().max(500).optional()
  }).parse(req.body);
  let creds;
  if (b.fromMailboxId) {
    const src = await zohoBox(b.fromMailboxId);
    if (!src.zoho_refresh_enc) fail(400, 'That Zoho mailbox isn’t connected yet.');
    creds = { dc: src.zoho.dc, clientId: src.zoho.clientId, secretEnc: src.zoho_secret_enc, refreshEnc: src.zoho_refresh_enc, connectedAt: src.zoho.connectedAt };
  } else {
    if (!dcs.includes(b.dc)) fail(400, 'Choose the Zoho data centre: the ending of your Zoho Mail web address (zoho.in, zoho.com, zoho.ae …).');
    if (!b.clientId) fail(400, 'Enter the Client ID from the Zoho API console.');
    if (!b.code) fail(400, 'Enter the code generated in the Zoho API console.');
    let secret = b.clientSecret;
    if (!secret && b.mailboxId) secret = open((await zohoBox(b.mailboxId)).zoho_secret_enc);
    if (!secret) fail(400, 'Enter the Client secret from the Zoho API console.');
    const t = await exchangeCode({ dc: b.dc, clientId: b.clientId, clientSecret: secret, code: b.code });
    creds = { dc: b.dc, clientId: b.clientId, secretEnc: seal(secret), refreshEnc: seal(t.refreshToken), connectedAt: new Date().toISOString() };
  }
  let id = b.mailboxId;
  if (id) {
    const cur = await zohoBox(id);
    const sameDc = cur.zoho?.dc === creds.dc;
    await query(`UPDATE mailboxes SET zoho = $2, zoho_secret_enc = $3, zoho_refresh_enc = $4, last_error = '' WHERE id = $1`,
      [id, sameDc ? { ...cur.zoho, dc: creds.dc, clientId: creds.clientId, connectedAt: creds.connectedAt } : { dc: creds.dc, clientId: creds.clientId, connectedAt: creds.connectedAt }, creds.secretEnc, creds.refreshEnc]);
    forgetToken(id);
  } else {
    const name = b.name || 'Zoho shared mailbox';
    id = (await query(`INSERT INTO mailboxes(name, kind, host, port, tls, username, folder, active, zoho, zoho_secret_enc, zoho_refresh_enc, backfill_days)
      VALUES ($1,'zoho',$2,443,true,'','INBOX',false,$3,$4,$5,3) RETURNING id`, [name, `mail.zoho.${creds.dc}`, { dc: creds.dc, clientId: creds.clientId, connectedAt: creds.connectedAt }, creds.secretEnc, creds.refreshEnc])).rows[0].id;
  }
  const mb = await zohoBox(id);
  let accounts = [];
  try { accounts = await zohoAccounts(mb); }
  catch (e) { return res.status(201).json({ id, dc: creds.dc, accounts: [], warning: e.message }); }
  res.status(201).json({ id, dc: creds.dc, accounts });
}));

r.get('/zoho/:id/accounts', admin, zohoErr(async (req, res) => res.json({ accounts: await zohoAccounts(await zohoBox(req.params.id)) })));

r.get('/zoho/:id/folders', admin, zohoErr(async (req, res) => {
  const mb = await zohoBox(req.params.id);
  const accountId = String(req.query.accountId || mb.zoho.accountId || '');
  if (!/^\d+$/.test(accountId)) fail(400, 'Choose the Zoho mailbox first.');
  res.json({ folders: await zohoFolders(mb, accountId) });
}));

const zohoSchema = z.object({
  name: z.string().trim().min(2, 'Give the mailbox a name.').max(80),
  shared: z.string().trim().toLowerCase().max(200).default(''),
  accountId: z.string().trim().regex(/^\d*$/).default(''), accountEmail: z.string().trim().max(200).default(''), accountName: z.string().trim().max(200).default(''),
  folderId: z.string().trim().regex(/^\d*$/).default(''), folderName: z.string().trim().max(200).default(''),
  pollMinutes: z.coerce.number().int().min(1).max(1440).default(5), onlyRules: z.boolean().default(true), markRead: z.boolean().default(false),
  backfillDays: z.coerce.number().int().min(0).max(90).default(3), active: z.boolean().default(true)
});
async function saveZoho(cur, req, res) {
  const b = zohoSchema.parse(req.body);
  if (!cur.zoho_refresh_enc) fail(400, 'Connect this mailbox to Zoho first.');
  if (b.shared && !/^[^\s@]+@[^\s@]+\.[^\s@]+$|^\d+$/.test(b.shared)) fail(400, 'Enter the shared mailbox’s email address, for example noc@trexo.money.');
  if (!b.shared && !b.accountId) fail(400, 'Enter the shared mailbox address, or choose a Zoho mailbox.');
  if (b.shared) Object.assign(b, { accountId: '', accountEmail: '', accountName: '', folderId: '', folderName: '' });
  const moved = (cur.zoho?.shared || '') !== b.shared || (cur.zoho?.accountId || '') !== b.accountId || (cur.zoho?.folderId || '') !== b.folderId;
  const zoho = { ...cur.zoho, ...(moved ? { atMark: [] } : {}), shared: b.shared, accountId: b.accountId, accountEmail: b.accountEmail, accountName: b.accountName, folderId: b.folderId, folderName: b.shared ? '' : b.folderName || (b.folderId ? '' : 'Inbox') };
  await query(`UPDATE mailboxes SET name=$2, username=$3, folder=$4, zoho=$5, poll_minutes=$6, only_rules=$7, mark_read=$8, backfill_days=$9, active=$10 ${moved ? ', last_received = NULL' : ''} WHERE id=$1`,
    [cur.id, b.name, b.shared || b.accountEmail || b.accountName || 'Zoho mailbox', b.shared ? 'Shared mailbox' : zoho.folderName || 'Inbox', zoho, b.pollMinutes, b.onlyRules, b.markRead, b.backfillDays, b.active]);
  res.json({ ok: true });
}

/* ---------- read rules ---------- */
const list = z.array(z.string().trim().min(1).max(200)).max(50).default([]);
const ruleSchema = z.object({
  name: z.string().trim().min(2, 'Give the rule a name.').max(80), active: z.boolean().default(true), mailboxId: z.coerce.number().int().positive().nullable().optional(),
  fromList: list, subjectList: list, bodyList: list, kind: z.enum(['auto', 'notice', 'lien', 'followup']).default('auto'), platform: z.string().trim().max(60).default(''),
  labels: z.record(z.string(), z.union([z.string().max(300), z.array(z.string().trim().max(100)).max(20)])).default({}), autoOthers: z.boolean().default(true),
  priority: z.coerce.number().int().min(1).max(999).default(100)
}).refine(b => b.fromList.length || b.subjectList.length, { message: 'Add at least one sender or one subject word.' })
  .refine(b => b.autoOthers || Object.values(b.labels).some(v => keywordsOf(v).length), { message: 'Choose at least one field to read and its keywords, or let other details be filled in automatically.' });
const cleanLabels = l => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, keywordsOf(v)]).filter(([k, v]) => LABEL_FIELDS[k] && v.length));
const ruleDTO = x => ({ id: x.id, name: x.name, active: x.active, mailboxId: x.mailbox_id, mailboxName: x.mailbox_name, fromList: x.from_list, subjectList: x.subject_list, bodyList: x.body_list,
  kind: x.kind, platform: x.platform, labels: Object.fromEntries(Object.entries(x.labels || {}).map(([k, v]) => [k, keywordsOf(v)])), autoOthers: x.auto_others, priority: x.priority, matchedCount: x.matched_count, lastMatchedAt: x.last_matched_at });

r.get('/rules', rulesTeam, h(async (req, res) => {
  const { rows } = await query('SELECT x.*, m.name AS mailbox_name FROM mail_rules x LEFT JOIN mailboxes m ON m.id = x.mailbox_id ORDER BY x.priority, x.id');
  res.json({ rules: rows.map(ruleDTO), fields: LABEL_FIELDS });
}));

r.post('/rules', rulesTeam, h(async (req, res) => {
  const b = ruleSchema.parse(req.body);
  const { rows: [x] } = await query(`INSERT INTO mail_rules(name, active, mailbox_id, from_list, subject_list, body_list, kind, platform, labels, priority, created_by, auto_others)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`, [b.name, b.active, b.mailboxId || null, b.fromList, b.subjectList, b.bodyList, b.kind, b.platform, cleanLabels(b.labels), b.priority, req.user.id, b.autoOthers]);
  clearRuleCache();
  res.status(201).json({ id: x.id });
}));

r.put('/rules/:id', rulesTeam, h(async (req, res) => {
  const b = ruleSchema.parse(req.body);
  const { rowCount } = await query(`UPDATE mail_rules SET name=$2, active=$3, mailbox_id=$4, from_list=$5, subject_list=$6, body_list=$7, kind=$8, platform=$9, labels=$10, priority=$11, auto_others=$12 WHERE id=$1`,
    [req.params.id, b.name, b.active, b.mailboxId || null, b.fromList, b.subjectList, b.bodyList, b.kind, b.platform, cleanLabels(b.labels), b.priority, b.autoOthers]);
  if (!rowCount) fail(404, 'Rule not found.');
  clearRuleCache();
  res.json({ ok: true });
}));

r.delete('/rules/:id', rulesTeam, h(async (req, res) => {
  await query('DELETE FROM mail_rules WHERE id = $1', [req.params.id]);
  clearRuleCache();
  res.json({ ok: true });
}));

// Try a sample email against every rule, or against the rule being edited.
r.post('/rules/test', rulesTeam, h(async (req, res) => {
  const t = z.object({ from: z.string().trim().max(200).default(''), subject: z.string().max(500).default(''), body: z.string().max(50_000).default(''), rule: z.any().optional() }).parse(req.body);
  const mail = { from: (t.from.match(/<([^>]+)>/) || [, t.from])[1].trim(), subject: t.subject, body: t.body };
  let candidates;
  if (t.rule) { const b = ruleSchema.parse(t.rule); candidates = [{ id: null, name: b.name, active: true, mailbox_id: b.mailboxId || null, from_list: b.fromList, subject_list: b.subjectList, body_list: b.bodyList, kind: b.kind, platform: b.platform, labels: cleanLabels(b.labels), auto_others: b.autoOthers }]; }
  else candidates = (await query('SELECT * FROM mail_rules ORDER BY priority, id')).rows;
  const results = candidates.map(x => ({ id: x.id, name: x.name, ...ruleMatches(x, mail) }));
  const hit = candidates.find((x, i) => results[i].ok);
  const auto = readWithRules({ subject: t.subject, text: t.body, fromAddr: mail.from }, { cities: [] });
  const base = hit && hit.auto_others === false ? {} : auto;
  const lab = hit ? readWithLabels(hit, { subject: t.subject, body: t.body }) : {};
  const wanted = hit ? Object.keys(hit.labels || {}) : [];
  res.json({ results, matched: hit ? hit.name : null, found: { ...base, ...lab, ...(hit?.platform && !lab.platform ? { platform: hit.platform } : {}) }, fromLabels: Object.keys(lab), notFound: wanted.filter(k => !lab[k]) });
}));

/* ---------- sending server ---------- */
const smtpSchema = z.object({ host: host.or(z.literal('console')), port: z.coerce.number().int().min(1).max(65535).default(587), secure: z.boolean().default(false),
  username: z.string().trim().max(200).default(''), password: z.string().max(500).optional(), fromAddr: z.string().trim().max(200).default('') });

r.get('/smtp', admin, h(async (req, res) => {
  const { rows: [s] } = await query('SELECT * FROM smtp_config WHERE id = 1');
  res.json({ host: s?.host || '', port: s?.port || 587, secure: !!s?.secure, username: s?.username || '', passwordSet: !!s?.password_enc, fromAddr: s?.from_addr || '',
    active: emailEnabled(), source: smtpSource(), envHost: process.env.SMTP_HOST || '' });
}));

r.put('/smtp', admin, h(async (req, res) => {
  const b = smtpSchema.parse(req.body);
  if (b.fromAddr && !/[\w.+-]+@[\w-]+\.[\w.-]+/.test(b.fromAddr)) fail(400, 'The “From” must include an email address, for example Trexo Cyber Desk <noc@trexo.money>.');
  await query(`INSERT INTO smtp_config(id, host, port, secure, username, password_enc, from_addr, updated_by, updated_at) VALUES (1,$1,$2,$3,$4,$5,$6,$7,now())
    ON CONFLICT (id) DO UPDATE SET host=$1, port=$2, secure=$3, username=$4, password_enc=CASE WHEN $5 = '' THEN smtp_config.password_enc ELSE $5 END, from_addr=$6, updated_by=$7, updated_at=now()`,
    [b.host.toLowerCase(), b.port, b.secure, b.username, b.password ? seal(b.password) : '', b.fromAddr, req.user.id]);
  await loadSmtp();
  res.json({ ok: true });
}));

r.delete('/smtp', admin, h(async (req, res) => {
  await query('DELETE FROM smtp_config WHERE id = 1');
  await loadSmtp();
  res.json({ ok: true });
}));

r.post('/smtp/test', admin, h(async (req, res) => {
  const { to } = z.object({ to: z.string().trim().email('Enter the address to send the test to.') }).parse(req.body);
  const c = await loadSmtp();
  if (!c) fail(400, 'Save the sending server first.');
  try {
    await makeTransport(c).sendMail({ from: c.from, to, subject: 'Cyber Case Desk: test email', text: 'This test email shows the sending server is set up correctly.' });
    if (c.host === 'console') console.log(`[email] test → ${to}`);
    res.json({ ok: true });
  } catch (e) {
    fail(400, /auth|login|credential|535|534/i.test(e.message) ? 'The server refused the login. Check the username and password (Gmail and Zoho need an app password).'
      : /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|timeout/i.test((e.code || '') + e.message) ? `Couldn’t reach ${c.host}:${c.port}. Check the server name, port and SSL setting.` : `Sending failed: ${e.message.slice(0, 200)}`);
  }
}));

export default r;
