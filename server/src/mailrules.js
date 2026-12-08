/* Read rules: which emails to read, and where in them to find each detail. */
import { query } from './db.js';
import { toIsoDate } from './notice.js';

export const LABEL_FIELDS = {
  caseNo: 'Case / ACK no.', caseDate: 'Case date', utr: 'UTR', txnDate: 'Transaction date', txnAmount: 'Transaction amount', disputeAmount: 'Dispute amount',
  accountNumber: 'Account no.', ifsc: 'IFSC', frozenAmount: 'Held amount', actionDate: 'Hold marked on', accountAction: 'Hold type (lien / freeze)',
  officerName: 'Officer name', officerPhone: 'Officer phone', officerEmail: 'Officer email', policeStation: 'Police station', state: 'State', city: 'City', area: 'Area', level: 'Level'
};
const MONEY = ['txnAmount', 'disputeAmount', 'frozenAmount'];
const DATES = ['caseDate', 'txnDate', 'actionDate'];

const lc = s => String(s || '').toLowerCase().trim();
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** "NCRP*Notice" style: * matches anything; otherwise "contains". */
const has = (text, word) => {
  const w = lc(word); if (!w) return false;
  return w.includes('*') ? new RegExp(w.split('*').map(esc).join('.*'), 'i').test(text) : lc(text).includes(w);
};
/** An entry can be a full address (officer@police.gov.in), a domain (@police.gov.in or police.gov.in) or part of one (gov.in). */
export function senderMatches(addr, entry) {
  const a = lc(addr), e = lc(entry).replace(/^\*/, '');
  if (!a || !e) return false;
  if (e.includes('@') && !e.startsWith('@')) return a === e;
  const dom = e.replace(/^@/, '');
  const ad = a.split('@')[1] || '';
  return ad === dom || ad.endsWith('.' + dom);
}

/** Why a rule matches (or doesn't), for the tester and for storing on the email. */
export function ruleMatches(rule, { from, subject, body }, { headersOnly = false } = {}) {
  if (!rule.active) return { ok: false, why: 'Rule is switched off.' };
  if (!rule.from_list.length && !rule.subject_list.length) return { ok: false, why: 'Rule has no senders or subjects.' };
  const f = !rule.from_list.length || rule.from_list.some(e => senderMatches(from, e));
  if (!f) return { ok: false, why: `Sender ${from || '(none)'} isn’t in the list.` };
  const sw = rule.subject_list.find(w => has(subject, w));
  if (rule.subject_list.length && !sw) return { ok: false, why: 'Subject doesn’t contain any of the words.' };
  const bw = headersOnly ? null : rule.body_list.find(w => has(body, w));
  if (rule.body_list.length && !bw && !headersOnly) return { ok: false, why: 'Email text doesn’t contain any of the words.' };
  return { ok: true, why: [rule.from_list.length && 'sender matches', sw && `subject has “${sw}”`, bw && `text has “${bw}”`].filter(Boolean).join(', ') };
}

let cache = { at: 0, rules: [] };
export async function activeRules(force = false) {
  if (force || Date.now() - cache.at > 30_000) cache = { at: Date.now(), rules: (await query('SELECT * FROM mail_rules WHERE active ORDER BY priority, id')).rows };
  return cache.rules;
}
export const clearRuleCache = () => { cache.at = 0; };

/** First rule (by priority) that matches this email, for this mailbox. */
export async function findRule(mail, mailboxId = null, opts = {}) {
  for (const r of await activeRules()) {
    if (r.mailbox_id && r.mailbox_id !== mailboxId) continue;
    if (ruleMatches(r, mail, opts).ok) return r;
  }
  return null;
}

/** Reads the value written after a label, on the same line ("Ack No: 3161…", "Fraud Amount - Rs 48,500"),
    or on the next line when the label stands alone (tables pasted as text). */
/** Keywords for a field: stored as a list (or, from older rules, as "a|b"). */
export const keywordsOf = v => (Array.isArray(v) ? v : String(v || '').split('|')).map(s => String(s).trim()).filter(Boolean);

export function valueAfterLabel(text, label) {
  for (const l of keywordsOf(label)) {
    const core = `${esc(l).replace(/ +/g, '\\s+')}[ \\t]*[:\\-–=.#]*[ \\t]*([^\\n\\r]*)(?:\\r?\\n[ \\t]*([^\\n\\r]+))?`;
    // A label at the start of a line ("Officer: …") beats the same word inside a sentence ("Nodal Officer").
    for (const re of [new RegExp(`^[ \\t>*-]*${core}`, 'im'), new RegExp(core, 'i')]) {
      const m = String(text || '').match(re);
      if (!m) continue;
      const v = (m[1] || '').trim() || (m[2] || '').trim();
      if (v) return v.replace(/[|;]+$/, '').trim();
    }
  }
  return '';
}

function clean(field, v) {
  if (!v) return '';
  if (MONEY.includes(field)) { const m = v.match(/[\d,]+(?:\.\d{1,2})?/); const n = m ? Number(m[0].replace(/,/g, '')) : 0; return n > 0 ? String(n) : ''; }
  if (DATES.includes(field)) return toIsoDate(v);
  if (field === 'accountNumber') return (v.match(/[0-9Xx*]{4,}[0-9]{3,}/) || [''])[0];
  if (field === 'ifsc') return (v.toUpperCase().match(/[A-Z]{4}0[A-Z0-9]{6}/) || [''])[0];
  if (field === 'utr' || field === 'caseNo') return (v.match(/[A-Za-z0-9][A-Za-z0-9\/\-]{4,30}/) || [''])[0];
  if (field === 'accountAction') return /freez/i.test(v) ? 'Debit freeze' : /lien|hold/i.test(v) ? 'Lien' : '';
  if (field === 'officerEmail') return (v.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/) || [''])[0].toLowerCase();
  if (field === 'officerPhone') return (v.match(/\+?[\d][\d\s-]{8,15}\d/) || [''])[0].trim();
  return v.slice(0, 120);
}

/** Details found with the rule's own labels. These win over everything else. */
export function readWithLabels(rule, { subject, body }) {
  const out = {};
  for (const [field, label] of Object.entries(rule?.labels || {})) {
    if (!LABEL_FIELDS[field] || !keywordsOf(label).length) continue;
    const v = clean(field, valueAfterLabel(`${subject}\n${body}`, label));
    if (v) out[field] = v;
  }
  return out;
}
