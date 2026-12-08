/* Zoho Mail through the Zoho Mail REST API (OAuth), so a mailbox can be read without IMAP:
   a shared mailbox or any account the connected Zoho user can open, on any Zoho data centre.
   Connect once with a Self Client "grant code"; the refresh token is kept encrypted and used to read mail. */
import { simpleParser } from 'mailparser';
import { query } from './db.js';
import { open } from './secret.js';
import { findRule } from './mailrules.js';

export const ZOHO_SCOPES = 'ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.messages.READ,ZohoMail.messages.UPDATE';
export const ZOHO_DCS = [
  ['in', 'India (zoho.in)'], ['com', 'United States (zoho.com)'], ['eu', 'Europe (zoho.eu)'], ['ae', 'UAE (zoho.ae)'], ['sa', 'Saudi Arabia (zoho.sa)'],
  ['com.au', 'Australia (zoho.com.au)'], ['jp', 'Japan (zoho.jp)'], ['sg', 'Singapore (zoho.sg)'], ['ca', 'Canada (zohocloud.ca)'], ['uk', 'United Kingdom (zoho.uk)'], ['com.cn', 'China (zoho.com.cn)']
];
// ZOHO_TEST_URL points both at a stand-in server (used only for automated tests).
const accountsHost = dc => process.env.ZOHO_TEST_URL || (dc === 'ca' ? 'https://accounts.zohocloud.ca' : `https://accounts.zoho.${dc}`);
const mailHost = dc => process.env.ZOHO_TEST_URL || (dc === 'ca' ? 'https://mail.zohocloud.ca' : `https://mail.zoho.${dc}`);

const zerr = (msg, status = 400) => Object.assign(new Error(msg), { status, zoho: true });
const tokens = new Map();   // mailbox id -> { token, exp }

async function tokenRequest(dc, params) {
  let res;
  try { res = await fetch(`${accountsHost(dc)}/oauth/v2/token?${new URLSearchParams(params)}`, { method: 'POST', signal: AbortSignal.timeout(20_000) }); }
  catch (e) { throw zerr(`Couldn’t reach Zoho sign-in (${accountsHost(dc)}). Check the data centre. ${e.cause?.code || e.message}`); }
  const j = await res.json().catch(() => ({}));
  if (j.error) {
    if (j.error === 'invalid_code') throw zerr('Zoho says the code is not valid: it was already used, it expired (codes last only a few minutes), or it was made on another data centre. Generate a new code and try again.');
    if (j.error === 'invalid_client' || j.error === 'invalid_client_secret') throw zerr('Zoho doesn’t recognise the Client ID or Client secret. Copy them again from the Self Client in the Zoho API console, on the same data centre as your mail.');
    if (j.error === 'invalid_token' || j.error === 'invalid_grant') throw zerr('The Zoho connection was removed or has expired. Reconnect this mailbox with a new code.');
    if (/Access Denied|too many/i.test(j.error + (j.error_description || ''))) throw zerr('Zoho is limiting sign-ins for a few minutes. Try again shortly.');
    throw zerr(`Zoho sign-in failed: ${j.error}`);
  }
  if (!j.access_token) throw zerr('Zoho didn’t return an access token. Check the data centre and try again.');
  return j;
}

/** Swaps a Self Client grant code for a refresh token. */
export async function exchangeCode({ dc, clientId, clientSecret, code }) {
  const j = await tokenRequest(dc, { grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret, code });
  if (!j.refresh_token) throw zerr('Zoho didn’t give a long-term (refresh) token. Make a new code: in the Self Client choose “Generate code”, paste the scopes exactly as shown, and use it within its time limit.');
  return { refreshToken: j.refresh_token, accessToken: j.access_token, expiresIn: j.expires_in };
}

async function accessToken(mb) {
  const hit = tokens.get(mb.id);
  if (hit && hit.exp > Date.now() + 60_000) return hit.token;
  const z = mb.zoho || {};
  const j = await tokenRequest(z.dc, { grant_type: 'refresh_token', client_id: z.clientId, client_secret: open(mb.zoho_secret_enc), refresh_token: open(mb.zoho_refresh_enc) });
  tokens.set(mb.id, { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}
export const forgetToken = id => tokens.delete(Number(id));

/** Calls the Zoho Mail API for a mailbox row. raw = return the body as text. */
export async function zapi(mb, path, { method = 'GET', body, raw = false } = {}) {
  const token = await accessToken(mb);
  let res;
  try {
    res = await fetch(`${mailHost(mb.zoho.dc)}${path}`, { method, signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Zoho-oauthtoken ${token}`, Accept: raw ? '*/*' : 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  } catch (e) { throw zerr(`Couldn’t reach Zoho Mail (${mailHost(mb.zoho.dc)}): ${e.cause?.code || e.message}`); }
  const text = await res.text();
  let j = null; try { j = JSON.parse(text); } catch { /* raw email */ }
  const code = j?.status?.code;
  if (!res.ok || (code && code >= 400)) {
    const e2 = j?.error || j?.errors?.[0] || {};
    const d = `${j?.data?.errorCode || e2.code || ''} ${e2.message || ''} ${j?.status?.description || ''} ${j?.data?.moreInfo || ''}`.trim();
    if (path.startsWith('/api/v2/sharedmailbox/')) {
      if (res.status === 403) throw zerr('The connected Zoho user can’t open this shared mailbox. Add that user as a member of the shared mailbox in Zoho Mail (Admin Console → Shared mailboxes), or connect as a member.');
      if (res.status === 404 && !/messages\/\d+/.test(path)) throw zerr('Zoho has no shared mailbox with this address (or the connected user can’t see it). Check the address, and that it is a shared mailbox, not a group or a user.');
      if (res.status === 429) throw zerr('Zoho is limiting requests for a few minutes. The next check will continue.');
    }
    if (res.status === 401 || /INVALID_OAUTHTOKEN|oauthtoken/i.test(d)) { forgetToken(mb.id); throw zerr('Zoho refused the connection. Reconnect this mailbox with a new code.'); }
    if (/OAUTHSCOPE|scope/i.test(d)) throw zerr(`The Zoho connection is missing a permission. Reconnect with a new code made with these scopes: ${ZOHO_SCOPES}`);
    if (/Account not exists|ACCOUNT_NOT_EXISTS/i.test(d)) throw zerr('The connected Zoho user can’t open this mailbox. Make that user a member of the shared mailbox, or pick another mailbox.');
    if (/URL_RULE|not found/i.test(d) || res.status === 404) throw zerr(`Zoho Mail didn’t find this (${d || res.status}). Check the data centre and the chosen mailbox.`);
    throw zerr(`Zoho Mail error: ${d || res.status}`.slice(0, 300));
  }
  return raw ? (j ? (j.data?.content ?? j.data ?? text) : text) : j?.data;
}

const emailOf = v => (String(v || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').match(/[\w.+'-]+@[\w-]+(\.[\w-]+)+/) || [''])[0].toLowerCase();

/** Every mailbox the connected Zoho user can open (own accounts, plus shared or delegated ones Zoho lists for them). */
export async function zohoAccounts(mb) {
  const data = (await zapi(mb, '/api/accounts')) || [];
  return (Array.isArray(data) ? data : [data]).map(a => ({
    accountId: String(a.accountId), email: a.primaryEmailAddress || a.mailboxAddress || a.incomingUserName || emailOf(JSON.stringify(a.emailAddress || '')),
    name: a.accountDisplayName || a.displayName || a.accountName || '', type: a.type || a.accountType || '', enabled: a.enabled !== false
  }));
}

export async function zohoFolders(mb, accountId) {
  const data = (await zapi(mb, `/api/accounts/${encodeURIComponent(accountId)}/folders`)) || [];
  return data.map(f => ({ folderId: String(f.folderId), name: f.folderName, path: f.path || f.folderName, type: f.folderType || '', unread: f.unreadCount ?? null, total: f.messageCount ?? null }));
}

async function inboxFolder(mb) {
  if (mb.zoho.folderId) return mb.zoho.folderId;
  const inbox = (await zohoFolders(mb, mb.zoho.accountId)).find(f => /^inbox$/i.test(f.type) || /^inbox$/i.test(f.name));
  if (!inbox) throw zerr('The Inbox folder wasn’t found in this Zoho mailbox. Choose a folder.');
  return inbox.folderId;
}

/* ---------- Zoho shared mailboxes (Shared Mailbox API v2) ---------- */
const smb = mb => `/api/v2/sharedmailbox/${encodeURIComponent(mb.zoho.shared)}`;
const pick = (o, ...paths) => { for (const p of paths) { const v = p.split('.').reduce((x, k) => (x == null ? x : x[k]), o); if (v !== undefined && v !== null && v !== '') return v; } return undefined; };
const EXT_MIME = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', txt: 'text/plain', csv: 'text/csv' };

function smbItem(m) {
  return {
    id: String(pick(m, 'message.messageId', 'messageId', 'entityId') || ''),
    subject: String(pick(m, 'message.title', 'message.content.title', 'title', 'subject') || ''),
    from: emailOf(pick(m, 'sender.fromAddress', 'message.fromAddress', 'fromAddress', 'sender.email', 'sender.emailAddress') || ''),
    fromName: String(pick(m, 'sender.senderName', 'sender.name', 'senderName') || ''),
    createdAt: Number(pick(m, 'timestamps.createdAt', 'createdAt', 'timestamps.displayTime') || 0),
    hasAttachments: !!pick(m, 'state.hasAttachments', 'hasAttachments')
  };
}

export async function testShared(mb) {
  const c = (await zapi(mb, `${smb(mb)}/counts`)) || {};
  const n = k => (typeof c[k] === 'object' ? c[k]?.count : c[k]);
  return { ok: true, folder: `shared mailbox ${mb.zoho.shared}`, messages: n('total') ?? n('all') ?? null, unseen: n('unread') ?? null };
}

/** The full email as the same shape mailparser gives, so it goes through ingest like any other email. */
async function sharedMail(mb, item) {
  const d = (await zapi(mb, `${smb(mb)}/messages/${encodeURIComponent(item.id)}`)) || {};
  const candidates = [pick(d, 'message.content.content'), pick(d, 'message.content.html'), typeof d.message?.content === 'string' ? d.message.content : undefined,
    pick(d, 'message.htmlContent', 'content', 'message.htmlSummary', 'htmlSummary'), pick(d, 'message.content.summary', 'message.summary', 'summary')].filter(v => typeof v === 'string');
  const html = candidates.sort((a, b) => b.length - a.length)[0] || '';
  const attachments = [];
  if (item.hasAttachments || pick(d, 'state.hasAttachments')) {
    const list = (await zapi(mb, `${smb(mb)}/messages/${encodeURIComponent(item.id)}/attachments`).catch(() => null))?.attachments || [];
    for (const a of list.slice(0, 10)) {
      const ext = String(a.attachmentFormat || String(a.attachmentName || '').split('.').pop() || '').toLowerCase();
      if (!EXT_MIME[ext] || Number(a.attachmentSize || 0) > 20 * 1024 * 1024) continue;
      const f = await zapi(mb, `${smb(mb)}/messages/${encodeURIComponent(item.id)}/attachments/${encodeURIComponent(a.attachmentId)}`).catch(() => null);
      if (f?.content) attachments.push({ filename: f.fileName || a.attachmentName, contentType: EXT_MIME[ext], content: Buffer.from(f.content, 'base64') });
    }
  }
  const isHtml = /<[a-z][\s\S]*>/i.test(html);
  return {
    messageId: `zoho-shared:${mb.zoho.shared}:${item.id}`,
    from: { value: [{ address: item.from || emailOf(pick(d, 'sender.fromAddress', 'message.fromAddress')), name: item.fromName }] },
    subject: item.subject || String(pick(d, 'message.title', 'message.content.title') || ''),
    date: item.createdAt ? new Date(item.createdAt) : new Date(),
    html: isHtml ? html : undefined, text: isHtml ? undefined : html, attachments
  };
}

async function pollShared(mb, { ingest, stripHtml, limit }) {
  const counts = { seen: 0, matched: 0, added: 0, skipped: 0 };
  const first = mb.last_received == null;
  const since = first ? Date.now() - (mb.backfill_days || 0) * 86400000 - 3600000 : Number(mb.last_received);
  const atMark = new Set(mb.zoho.atMark || []);
  const found = []; let newest = first ? null : since; let pageToken = null;
  for (let page = 0; page < 10; page++) {
    const q = new URLSearchParams({ limit: 100, lastModifiedTime: String(Math.max(0, since - 1)) });
    if (pageToken) q.set('pageToken', pageToken);
    const d = (await zapi(mb, `${smb(mb)}/messages/all?${q}`)) || {};
    for (const m of (d.messages || []).map(smbItem)) {
      if (!m.id || !m.createdAt) continue;
      if (newest == null || m.createdAt > newest) newest = m.createdAt;
      if (m.createdAt > since || (!first && m.createdAt === since && !atMark.has(m.id))) found.push(m);
    }
    pageToken = d.nextPageToken;
    if (!pageToken) break;
  }
  if (first && !found.length) {
    await query(`UPDATE mailboxes SET last_received = $2, last_checked_at = now(), last_error = '', last_counts = $3, zoho = zoho || '{"atMark":[]}' WHERE id = $1`, [mb.id, newest ?? Date.now(), counts]);
    return { ok: true, ...counts };
  }
  const uniq = [...new Map(found.map(m => [m.id, m])).values()].sort((a, b) => a.createdAt - b.createdAt);
  const batch = uniq.slice(0, limit);
  let mark = first ? since : Number(mb.last_received), marked = first ? [] : [...atMark];
  for (const m of batch) {
    counts.seen++;
    if (m.createdAt > mark) { mark = m.createdAt; marked = []; }
    if (m.createdAt === mark) marked.push(m.id);
    if (mb.only_rules && !(await findRule({ from: m.from, subject: m.subject, body: '' }, mb.id, { headersOnly: true }))) { counts.skipped++; continue; }
    const mail = await sharedMail(mb, m);
    const body = mail.text || stripHtml(mail.html) || '';
    const rule = await findRule({ from: m.from, subject: mail.subject, body }, mb.id);
    if (mb.only_rules && !rule) { counts.skipped++; continue; }
    counts.matched++;
    if (await ingest(mail, 'zoho', { mailboxId: mb.id, rule })) counts.added++;
    if (mb.mark_read) await zapi(mb, `${smb(mb)}/messages/${encodeURIComponent(m.id)}/read`, { method: 'PUT' }).catch(() => {});
  }
  await query(`UPDATE mailboxes SET last_received = $2, last_checked_at = now(), last_error = '', last_counts = $3, zoho = zoho || $4 WHERE id = $1`,
    [mb.id, mark, { ...counts, more: uniq.length > batch.length }, { atMark: marked.slice(-200) }]);
  return { ok: true, ...counts };
}

/** Checks the connection and the chosen mailbox and folder, without reading mail. */
export async function testZoho(mb) {
  if (mb.zoho.shared) return testShared(mb);
  if (!mb.zoho.accountId) throw zerr('Choose which Zoho mailbox to read.');
  const folders = await zohoFolders(mb, mb.zoho.accountId);
  const id = mb.zoho.folderId || folders.find(f => /^inbox$/i.test(f.type) || /^inbox$/i.test(f.name))?.folderId;
  const f = folders.find(x => x.folderId === String(id));
  if (!f) throw zerr('The chosen folder no longer exists in this Zoho mailbox. Choose it again.');
  return { ok: true, folder: f.name, messages: f.total, unseen: f.unread };
}

/** Reads new emails from a Zoho mailbox. Like IMAP: sender and subject are checked against the rules first,
    and the full email is downloaded only when a rule matches (or when the mailbox reads everything). */
export async function pollZoho(mb, { ingest, stripHtml, limit = 200 }) {
  const counts = { seen: 0, matched: 0, added: 0, skipped: 0 };
  try {
    if (mb.zoho?.shared) return await pollShared(mb, { ingest, stripHtml, limit });
    if (!mb.zoho?.accountId) throw zerr('Choose which Zoho mailbox to read (Email setup → Mailboxes → Edit).');
    const acc = encodeURIComponent(mb.zoho.accountId);
    const folderId = await inboxFolder(mb);
    const first = mb.last_received == null;
    const since = first ? Date.now() - (mb.backfill_days || 0) * 86400000 - 3600000 : Number(mb.last_received);
    const atMark = new Set(mb.zoho.atMark || []);   // emails already read that share the newest time
    const found = [];
    let newest = first ? null : Number(mb.last_received);
    for (let start = 1; start <= 1000; start += 100) {
      const page = (await zapi(mb, `/api/accounts/${acc}/messages/view?${new URLSearchParams({ folderId, start, limit: 100, sortBy: 'date', sortorder: 'false', includeto: 'false', fields: 'messageId,subject,fromAddress,sender,receivedTime,folderId' })}`)) || [];
      for (const m of page) {
        const t = Number(m.receivedTime);
        if (newest == null || t > newest) newest = t;
        if (t > since || (!first && t === since && !atMark.has(String(m.messageId)))) found.push(m);
      }
      if (page.length < 100 || page.some(m => Number(m.receivedTime) < since)) break;
    }
    if (first && !found.length) {   // nothing recent: only read mail that arrives from now on
      await query(`UPDATE mailboxes SET last_received = $2, last_checked_at = now(), last_error = '', last_counts = $3, zoho = zoho || '{"atMark":[]}' WHERE id = $1`, [mb.id, newest ?? Date.now(), counts]);
      return { ok: true, ...counts };
    }
    found.sort((a, b) => Number(a.receivedTime) - Number(b.receivedTime));
    const batch = found.slice(0, limit);
    let mark = first ? since : Number(mb.last_received);
    let marked = first ? [] : [...atMark];
    const toRead = [];
    for (const m of batch) {
      counts.seen++;
      const t = Number(m.receivedTime);
      if (t > mark) { mark = t; marked = []; }
      if (t === mark) marked.push(String(m.messageId));
      if (mb.only_rules && !(await findRule({ from: emailOf(m.fromAddress || m.sender), subject: m.subject || '', body: '' }, mb.id, { headersOnly: true }))) { counts.skipped++; continue; }
      toRead.push(m.messageId);
    }
    for (const id of toRead) {
      const source = await zapi(mb, `/api/accounts/${acc}/messages/${encodeURIComponent(id)}/originalmessage`, { raw: true });
      const mail = await simpleParser(Buffer.from(String(source), 'utf8'));
      if (!mail.messageId) mail.messageId = `zoho:${mb.zoho.accountId}:${id}`;
      const body = mail.text || stripHtml(mail.html) || '';
      const rule = await findRule({ from: mail.from?.value?.[0]?.address || '', subject: mail.subject || '', body }, mb.id);
      if (mb.only_rules && !rule) { counts.skipped++; continue; }
      counts.matched++;
      if (await ingest(mail, 'zoho', { mailboxId: mb.id, rule })) counts.added++;
      if (mb.mark_read) await zapi(mb, `/api/accounts/${acc}/updatemessage`, { method: 'PUT', body: { mode: 'markAsRead', messageId: [String(id)] } }).catch(() => {});
    }
    await query(`UPDATE mailboxes SET last_received = $2, last_checked_at = now(), last_error = '', last_counts = $3, zoho = zoho || $4 WHERE id = $1`,
      [mb.id, mark, { ...counts, more: found.length > batch.length }, { atMark: marked.slice(-200) }]);
    return { ok: true, ...counts };
  } catch (e) {
    const msg = e.zoho ? e.message : `Couldn’t read the Zoho mailbox: ${e.message}`.slice(0, 300);
    await query(`UPDATE mailboxes SET last_checked_at = now(), last_error = $2 WHERE id = $1`, [mb.id, msg]);
    return { ok: false, error: msg };
  }
}

