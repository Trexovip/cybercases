/* Alerts to customers by email and WhatsApp.
   Sent when a case is reported to them, a lien is marked, the team replies, a case is solved,
   the bank removes the hold, and when a payment promise is due. Every attempt is logged in notify_log.
   Nothing here throws: an alert that fails is logged and the user's action still succeeds. */
import { query } from './db.js';
import { sendMail, emailEnabled } from './mailer.js';
import { getSettings, today } from './util.js';

const APP = () => process.env.APP_URL || 'http://localhost:5173';
export const ALERT_EVENTS = {
  reported: 'A case is reported to the customer',
  lien: 'A lien or freeze is marked on their account',
  reply: 'Your team replies to them',
  solved: 'A case is solved',
  released: 'The bank removes the hold',
  promise: 'A payment promise is due'
};
const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const last4 = a => String(a || '').replace(/\D/g, '').slice(-4);

export const whatsappProvider = () => (process.env.WHATSAPP_PROVIDER || '').toLowerCase();
export const whatsappEnabled = () => ['meta', 'http', 'console'].includes(whatsappProvider());

/** Indian numbers without a country code get +91. Returns digits only, or '' if it can't be a phone number. */
export function normalisePhone(p) {
  let d = String(p || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.length === 10 && /^[6-9]/.test(d)) d = '91' + d;
  else if (d.length === 11 && d.startsWith('0')) d = '91' + d.slice(1);
  return /^\d{10,15}$/.test(d) ? d : '';
}

async function sendWhatsApp(to, { name, text, event, caseNo }) {
  const p = whatsappProvider();
  if (p === 'console') { console.log(`[whatsapp] +${to}: ${text}`); return; }
  const signal = AbortSignal.timeout(10_000);
  if (p === 'meta') {
    // WhatsApp Cloud API. Business-initiated messages must use an approved template with two body variables:
    // {{1}} = the person's name, {{2}} = the update. Set WHATSAPP_TEMPLATE to its name.
    const r = await fetch(`https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION || 'v21.0'}/${process.env.WHATSAPP_PHONE_ID}/messages`, {
      method: 'POST', signal, headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template: { name: process.env.WHATSAPP_TEMPLATE || 'case_update', language: { code: process.env.WHATSAPP_LANG || 'en' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: name.slice(0, 60) }, { type: 'text', text: text.replace(/\s*\n+\s*/g, ' ').slice(0, 900) }] }] } })
    });
    if (!r.ok) throw new Error(`WhatsApp API ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return;
  }
  // Any other provider (Gupshup, Interakt, WATI, your own gateway): we POST this JSON to WHATSAPP_URL.
  const r = await fetch(process.env.WHATSAPP_URL, { method: 'POST', signal, headers: { 'Content-Type': 'application/json', ...(process.env.WHATSAPP_TOKEN ? { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` } : {}) },
    body: JSON.stringify({ to, name, text, event, caseNo }) });
  if (!r.ok) throw new Error(`WhatsApp gateway ${r.status}`);
}

/** Records the attempt first so the same alert is never sent twice (dedupe key per channel). Returns the log id, or null if already sent. */
async function claimLog({ customerId, caseId, event, channel, to, dedupe }) {
  const { rows } = await query(`INSERT INTO notify_log(customer_id, case_id, event, channel, to_addr, status, dedupe) VALUES ($1,$2,$3,$4,$5,'sending',$6)
    ON CONFLICT (dedupe, channel) WHERE dedupe IS NOT NULL DO NOTHING RETURNING id`, [customerId, caseId, event, channel, to, dedupe]);
  return rows[0]?.id || null;
}
const finish = (id, status, error = '') => query('UPDATE notify_log SET status = $2, error = $3 WHERE id = $1', [id, status, String(error).slice(0, 500)]);

/** Sends one alert to a customer on every channel they have switched on. */
export async function alertCustomer({ customerId, caseId = null, event, subject, text, dedupe = null }) {
  try {
    const s = await getSettings();
    if (event !== 'test' && !(s.customerAlerts?.[event] ?? true)) return { skipped: 'This alert is switched off in settings.' };
    const { rows: [cu] } = await query('SELECT id, name, contact_person, email, phone, whatsapp, notify_email, notify_whatsapp, active FROM customers WHERE id = $1', [customerId]);
    if (!cu || !cu.active) return { skipped: 'Customer inactive.' };
    const logins = (await query(`SELECT email FROM users WHERE role = 'customer' AND active AND customer_id = $1 AND email <> ''`, [customerId])).rows.map(x => x.email.toLowerCase());
    const name = cu.contact_person || cu.name;
    const footer = `\n\nSign in to your customer portal for details: ${APP()}\n\n${s.companyName}`;
    const out = {};
    if (cu.notify_email && emailEnabled()) {
      const to = [...new Set([cu.email?.toLowerCase(), ...logins].filter(Boolean))];
      if (to.length) {
        const id = await claimLog({ customerId, caseId, event, channel: 'email', to: to.join(', '), dedupe });
        if (id) { const r = await sendMail({ to, subject: `${s.companyName}: ${subject}`, text: `Hello ${name},\n\n${text}${footer}`, caseId }); await finish(id, r.ok ? 'sent' : 'failed', r.error); out.email = r.ok; }
      }
    }
    const phone = normalisePhone(cu.whatsapp || cu.phone);
    if (cu.notify_whatsapp && whatsappEnabled() && phone) {
      const id = await claimLog({ customerId, caseId, event, channel: 'whatsapp', to: '+' + phone, dedupe });
      if (id) {
        try { await sendWhatsApp(phone, { name, text: `${text} ${APP()}`, event, caseNo: null }); await finish(id, 'sent'); out.whatsapp = true; }
        catch (e) { await finish(id, 'failed', e.message); out.whatsapp = false; }
      }
    }
    return out;
  } catch (e) { console.error('alert', e.message); return { error: e.message }; }
}

/** Case-based alerts. Only sent for cases the customer can see in their portal. */
export async function alertCase(caseId, event, extra = {}) {
  try {
    const s = await getSettings();
    const { rows: [c] } = await query(`SELECT c.*, b.bank_name, b.account_number FROM cases c JOIN bank_accounts b ON b.id = c.bank_account_id WHERE c.id = $1`, [caseId]);
    if (!c?.customer_id) return;
    if (!c.reported_to_customer && !s.portalShowUnreported) return;
    const acc = `${c.bank_name} account ending ${last4(c.account_number)}`;
    const hold = c.account_action === 'Debit freeze' ? 'debit freeze' : 'lien';
    const total = Number(c.lawyer_fees || 0) + Number(c.dispute_paid || 0) + Number(c.other_exp || 0);
    const m = {
      reported: [`New cyber complaint, case ${c.case_no}`, `A cyber complaint (case ${c.case_no}, disputed amount ${inr(c.dispute_amount)}) has been received on your ${acc}. Our team is handling it and will keep you updated.`, `reported:${c.id}`],
      lien: [`${hold === 'lien' ? 'Lien' : 'Debit freeze'} on your account, case ${c.case_no}`, `The bank has marked a ${hold}${Number(c.frozen_amount) ? ` of ${inr(c.frozen_amount)}` : ''} on your ${acc} for case ${c.case_no}. Our team is working to get it removed.`, `lien:${c.id}:${c.action_date || today()}`],
      reply: [`New message on case ${c.case_no}`, `Our team has replied to you on case ${c.case_no}.`, `reply:${c.id}:${new Date().toISOString().slice(0, 13)}`],
      solved: [`Case ${c.case_no} solved`, `Case ${c.case_no} has been solved${c.solved_by_party === 'customer' ? ' (settled by you)' : ''}.${total ? ` Costs of ${inr(total)} have been added to your balance.` : ''}${c.bank_release === 'Pending' ? ` We are now waiting for the bank to remove the ${hold}.` : ''}`, `solved:${c.id}`],
      released: [`${hold === 'lien' ? 'Lien' : 'Freeze'} removed, case ${c.case_no}`, `Good news: the bank has removed the ${hold} on your ${acc} for case ${c.case_no}.`, `released:${c.id}`]
    }[event];
    if (!m) return;
    return await alertCustomer({ customerId: c.customer_id, caseId: c.id, event, subject: m[0], text: m[1], dedupe: extra.dedupe ?? m[2] });
  } catch (e) { console.error('alert', e.message); }
}

/** Fire and forget: never delays or breaks the request that triggered it. */
export const later = fn => { setImmediate(() => Promise.resolve().then(fn).catch(e => console.error('alert', e.message))); };

/** Daily: remind customers of payment promises due today or tomorrow. */
export async function runPromiseReminders() {
  const { rows } = await query(`SELECT p.id, p.customer_id, p.date, p.amount FROM promises p WHERE p.status = 'Due' AND p.customer_id IS NOT NULL AND p.date BETWEEN current_date AND current_date + 1`);
  let sent = 0;
  for (const p of rows) {
    const d = String(p.date).slice(0, 10);
    const r = await alertCustomer({ customerId: p.customer_id, event: 'promise', subject: `Payment of ${inr(p.amount)} due ${d === today() ? 'today' : 'tomorrow'}`,
      text: `A reminder that your payment of ${inr(p.amount)} is due ${d === today() ? 'today' : 'tomorrow'}. If you have already paid, tell us in your portal under Balance and payments.`, dedupe: `promise:${p.id}` });
    if (r?.email || r?.whatsapp) sent++;
  }
  return { sent };
}
