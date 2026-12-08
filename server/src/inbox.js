/* Shared mailbox → inbox items → draft cases.
   Emails arrive by IMAP polling (IMAP_HOST etc.), by uploading .eml files, or by pasting the text.
   Each one is read (rules, plus Claude when set up), matched to our bank accounts and cases,
   and waits in the Inbox until someone creates a case from it, adds it to an existing case, or ignores it. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { simpleParser } from 'mailparser';
import { query } from './db.js';
import { addHistory } from './util.js';
import { readWithRules, readWithClaude, matchNotice, kindOf, claudeReady } from './notice.js';
import { emit } from './webhooks.js';
import { findRule, readWithLabels } from './mailrules.js';
import { open } from './secret.js';
import { pollZoho } from './zoho.js';

const DIR = process.env.UPLOAD_DIR || './uploads';
const KEEP = { 'application/pdf': '.pdf', 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'text/plain': '.txt', 'text/csv': '.csv' };
export const FILE_LABEL = { lien: 'Lien or freeze letter', notice: 'Police or court notice', followup: 'Other', other: 'Other' };
export const imapReady = () => !!(process.env.IMAP_HOST && process.env.IMAP_USER && process.env.IMAP_PASS);

const stripHtml = h => String(h || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;/g, '’').replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();

async function knownCities() {
  return (await query(`SELECT DISTINCT city FROM cases WHERE city <> '' ORDER BY city`)).rows.map(x => x.city);
}

/** Reads an email's details and matches it. Used on arrival and by "Read again". */
export async function analyse({ subject, body, fromAddr, files, rule = null }) {
  const rules = readWithRules({ subject, text: body, fromAddr }, { cities: await knownCities() });
  // A rule set to read only its chosen fields: nothing else is filled in.
  const onlyChosen = rule && rule.auto_others === false;
  let x = onlyChosen ? Object.fromEntries(Object.keys(rules).map(k => [k, ''])) : rules, readBy = onlyChosen ? 'rule' : 'rules';
  if (claudeReady() && !onlyChosen) {
    try {
      const fileData = files.filter(f => f.mime === 'application/pdf' || f.mime.startsWith('image/')).map(f => ({ mime: f.mime, data: fs.readFileSync(path.resolve(DIR, f.stored)) }));
      const ai = await readWithClaude({ text: `From: ${fromAddr}\nSubject: ${subject}\n\n${body}`, files: fileData });
      if (ai) { x = Object.fromEntries(Object.keys(rules).map(k => [k, (ai[k] !== undefined && ai[k] !== null && String(ai[k]).trim() !== '') ? String(ai[k]).trim() : rules[k]])); readBy = 'claude'; }
    } catch (e) { console.error('inbox claude', e.message); }
  }
  // The rule's own labels win, then its defaults fill gaps.
  if (rule) {
    const lab = readWithLabels(rule, { subject, body });
    if (Object.keys(lab).length) { x = { ...x, ...lab }; readBy = readBy === 'claude' ? 'claude+rule' : 'rule'; }
    x._fromKeywords = Object.keys(lab);
    if (rule.platform && !lab.platform) x.platform = rule.platform;
  }
  const m = await matchNotice(x);
  const kind = rule && rule.kind !== 'auto' && !(m.matchCaseId && rule.kind !== 'followup') ? rule.kind : kindOf(x, { subject, text: body, fromAddr }, !!m.matchCaseId);
  return { extracted: x, readBy, kind, ...m };
}

/** Saves one parsed email. Returns the new item id, or null if we already have it. */
export async function ingest(mail, source, { mailboxId = null, rule } = {}) {
  const fromAddr = mail.from?.value?.[0]?.address || mail.fromAddr || '';
  const fromName = mail.from?.value?.[0]?.name || mail.fromName || '';
  const subject = String(mail.subject || '(no subject)').slice(0, 500);
  const body = (mail.text || stripHtml(mail.html) || '').slice(0, 100_000);
  const messageId = mail.messageId || 'sha:' + crypto.createHash('sha256').update(`${fromAddr}|${subject}|${body}`).digest('hex').slice(0, 40);
  if ((await query('SELECT 1 FROM inbox_items WHERE message_id = $1', [messageId])).rows.length) return null;
  const files = [];
  for (const a of (mail.attachments || []).slice(0, 10)) {
    const ext = KEEP[a.contentType];
    if (!ext || !a.content || a.content.length > 20 * 1024 * 1024) continue;
    const stored = crypto.randomUUID() + ext;
    fs.writeFileSync(path.resolve(DIR, stored), a.content);
    files.push({ stored, name: String(a.filename || 'attachment' + ext).slice(0, 200), mime: a.contentType, size: a.content.length });
  }
  if (rule === undefined) rule = await findRule({ from: fromAddr, subject, body }, mailboxId);
  const r = await analyse({ subject, body, fromAddr, files, rule });
  const { rows } = await query(`INSERT INTO inbox_items(message_id, source, from_addr, from_name, subject, received_at, body, files, extracted, kind, read_by, bank_account_id, customer_id, match_case_id, match_reason, mailbox_id, rule_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ON CONFLICT (message_id) DO NOTHING RETURNING id`,
    [messageId, source, fromAddr.toLowerCase(), fromName, subject, mail.date || new Date(), body, JSON.stringify(files), r.extracted, r.kind, r.readBy, r.bankAccountId, r.customerId, r.matchCaseId, r.matchReason, mailboxId, rule?.id || null]);
  if (rows[0] && rule) await query('UPDATE mail_rules SET matched_count = matched_count + 1, last_matched_at = now() WHERE id = $1', [rule.id]);
  if (rows[0]) emit('inbox.received', { inboxId: rows[0].id, from: fromAddr, subject, kind: r.kind, caseNo: r.extracted.caseNo || null });
  return rows[0]?.id || null;
}

export const parseEml = buf => simpleParser(buf);

/** Checks the shared mailbox for unread emails. Marks them read once saved. */
export async function pollInbox({ limit = 50 } = {}) {
  if (!imapReady()) return { checked: false, reason: 'The mailbox is not set up. Add IMAP_HOST, IMAP_USER and IMAP_PASS on the server.' };
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({ host: process.env.IMAP_HOST, port: Number(process.env.IMAP_PORT || 993), secure: process.env.IMAP_TLS !== 'false',
    auth: { user: process.env.IMAP_USER, pass: process.env.IMAP_PASS }, logger: false });
  let added = 0, seen = 0;
  await client.connect();
  const lock = await client.getMailboxLock(process.env.IMAP_FOLDER || 'INBOX');
  try {
    const uids = (await client.search({ seen: false }, { uid: true })) || [];
    for (const uid of uids.slice(0, limit)) {
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg?.source) continue;
      seen++;
      try { if (await ingest(await simpleParser(msg.source), 'imap')) added++; await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true }); }
      catch (e) { console.error('inbox message', uid, e.message); }
    }
  } finally { lock.release(); await client.logout().catch(() => {}); }
  return { checked: true, seen, added };
}

/** Turns connection errors into something an admin can act on. */
export function imapError(e, mb) {
  const all = `${e.code || ''} ${e.message || ''} ${e.responseText || ''}`;
  if (/ENOTFOUND|EAI_AGAIN/i.test(all)) return `The server ${mb.host} wasn’t found. Check the server name.`;
  if (/ECONNREFUSED|ETIMEDOUT|ECONNRESET|timeout|Timed out/i.test(all)) return `Couldn’t connect to ${mb.host} on port ${mb.port}. Check the port and the SSL setting (993 with SSL, 143 without).`;
  if (/certificate|self.signed|SSL|TLS|wrong version/i.test(all)) return 'The secure connection failed. Check the SSL setting matches the port.';
  if (e.authenticationFailed || /AUTHENTICATIONFAILED|auth|login|credential/i.test(all)) return 'Sign-in failed. Check the username and password (Gmail and Zoho need an app password).';
  if (/NONEXISTENT|doesn.t exist|no such mailbox|Mailbox doesn/i.test(all)) return `Signed in, but the folder “${mb.folder || 'INBOX'}” wasn’t found.`;
  return `Couldn’t read the mailbox: ${(e.responseText || e.message || '').slice(0, 200)}`;
}

/** Connects to one mailbox set up in the app. */
export async function connectMailbox(mb) {
  const { ImapFlow } = await import('imapflow');
  const client = new ImapFlow({ host: mb.host, port: Number(mb.port), secure: !!mb.tls, auth: { user: mb.username, pass: mb.password ?? open(mb.password_enc) },
    logger: false, connectionTimeout: 15_000, greetingTimeout: 10_000, socketTimeout: 60_000, tls: { rejectUnauthorized: process.env.IMAP_ALLOW_SELF_SIGNED !== 'true' } });
  await client.connect();
  return client;
}

/** Checks login and folder, without reading anything. */
export async function testMailbox(mb) {
  const client = await connectMailbox(mb);
  try {
    const st = await client.status(mb.folder || 'INBOX', { messages: true, unseen: true });
    if (st?.messages === undefined) throw Object.assign(new Error('NONEXISTENT'), { responseText: 'Mailbox doesn’t exist' });
    return { ok: true, messages: st.messages, unseen: st.unseen };
  } finally { await client.logout().catch(() => {}); }
}

/** Reads new emails from one mailbox. Only the sender and subject are fetched first; the full email is
    downloaded only when a rule matches (or when the mailbox reads everything). Picks up where it left off by UID. */
export async function pollMailbox(mb, { limit = 200 } = {}) {
  if (mb.kind === 'zoho') return pollZoho(mb, { ingest, stripHtml, limit });
  const counts = { seen: 0, matched: 0, added: 0, skipped: 0 };
  let client;
  try {
    client = await connectMailbox(mb);
    const lock = await client.getMailboxLock(mb.folder || 'INBOX');
    try {
      const validity = String(client.mailbox.uidValidity);
      let last = mb.uid_validity === validity && mb.last_uid ? Number(mb.last_uid) : null;
      let uids;
      if (last) uids = ((await client.search({ uid: `${last + 1}:*` }, { uid: true })) || []).filter(u => u > last);
      else {
        // First read: look back backfill_days. Checked on the newest 500 messages by date, which works on every server.
        uids = [];
        const exists = client.mailbox.exists || 0;
        const since = Date.now() - (mb.backfill_days || 0) * 86400000 - 3600000;
        if (exists) for await (const m of client.fetch(`${Math.max(1, exists - 499)}:*`, { uid: true, internalDate: true })) if (new Date(m.internalDate).getTime() >= since) uids.push(m.uid);
        if (!uids.length && exists) {   // nothing recent: remember where the mailbox ends so only new mail is read from now on
          const tail = await client.fetchOne('*', { uid: true });
          await query(`UPDATE mailboxes SET uid_validity = $2, last_uid = $3, last_checked_at = now(), last_error = '', last_counts = $4 WHERE id = $1`, [mb.id, validity, tail?.uid || null, counts]);
          return { ok: true, ...counts };
        }
      }
      uids.sort((a, b) => a - b);
      const batch = uids.slice(0, limit);
      let maxUid = last || 0;
      if (batch.length) {
        for await (const msg of client.fetch(batch.join(','), { uid: true, envelope: true }, { uid: true })) {
          counts.seen++;
          maxUid = Math.max(maxUid, msg.uid);
          const from = msg.envelope?.from?.[0]?.address || '';
          const subject = msg.envelope?.subject || '';
          // Only sender and subject are known here; words in the email text are checked after download.
          if (mb.only_rules && !(await findRule({ from, subject, body: '' }, mb.id, { headersOnly: true }))) { counts.skipped++; continue; }
          (counts._todo ||= []).push(msg.uid);
        }
        for (const uid of counts._todo || []) {
          const full = await client.fetchOne(String(uid), { source: true }, { uid: true });
          if (!full?.source) continue;
          const mail = await simpleParser(full.source);
          const from = mail.from?.value?.[0]?.address || '';
          const body = mail.text || stripHtml(mail.html) || '';
          const rule = await findRule({ from, subject: mail.subject || '', body }, mb.id);
          if (mb.only_rules && !rule) { counts.skipped++; continue; }
          counts.matched++;
          if (await ingest(mail, 'imap', { mailboxId: mb.id, rule })) counts.added++;
          if (mb.mark_read) await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true }).catch(() => {});
        }
      }
      delete counts._todo;
      await query(`UPDATE mailboxes SET uid_validity = $2, last_uid = $3, last_checked_at = now(), last_error = '', last_counts = $4 WHERE id = $1`, [mb.id, validity, maxUid || null, { ...counts, more: uids.length > batch.length }]);
    } finally { lock.release(); }
    return { ok: true, ...counts };
  } catch (e) {
    const msg = imapError(e, mb);
    await query(`UPDATE mailboxes SET last_checked_at = now(), last_error = $2 WHERE id = $1`, [mb.id, msg]);
    return { ok: false, error: msg };
  } finally { if (client) await client.logout().catch(() => {}); }
}

/** Moves an email's attachments onto a case and records it in the case history. */
export async function fileIntoCase(db, item, caseId, userId, status) {
  for (const f of item.files || []) {
    await db.query('INSERT INTO attachments(case_id, label, original_name, stored_name, mime, size, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [caseId, FILE_LABEL[item.kind] || 'Other', f.name, f.stored, f.mime, f.size, userId]);
  }
  const excerpt = item.body.replace(/\s+/g, ' ').trim().slice(0, 400);
  await addHistory(db, caseId, userId, `${status === 'converted' ? 'Case created from email' : 'Email added to the case'}: “${item.subject}” from ${item.from_name ? item.from_name + ' ' : ''}<${item.from_addr}>${item.files?.length ? `, ${item.files.length} attachment${item.files.length > 1 ? 's' : ''}` : ''}.${excerpt ? ' ' + excerpt + (item.body.length > 400 ? '…' : '') : ''}`, 'file');
  await db.query('UPDATE inbox_items SET status = $2, case_id = $3, handled_by = $4, handled_at = now() WHERE id = $1', [item.id, status, caseId, userId]);
}
