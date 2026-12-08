/* Reading case details out of a police notice, NCRP acknowledgement or bank letter.
   Two readers: fast rules that work on any email text with no setup, and Claude
   (when ANTHROPIC_API_KEY is set), which also reads PDF and image attachments. */
import Anthropic from '@anthropic-ai/sdk';
import { query } from './db.js';

export const NOTICE_KEYS = ['caseNo', 'caseDate', 'platform', 'state', 'city', 'area', 'policeStation', 'officerName', 'officerPhone', 'officerEmail', 'utr', 'txnDate', 'txnAmount', 'disputeAmount', 'accountNumber', 'ifsc', 'accountAction', 'frozenAmount', 'actionDate', 'level'];
export const NOTICE_PROMPT = `The content is an Indian cyber-crime document: a police notice, an NCRP complaint acknowledgement, or a bank lien/debit-freeze letter or email. Extract the fields below. Reply with ONLY a JSON object, no other text. Use "" for anything not clearly present; never guess.
{"caseNo":"acknowledgement, complaint, case or FIR number","caseDate":"YYYY-MM-DD","platform":"one of: NCRP (cybercrime.gov.in), 1930 helpline, Police station, Bank complaint, Court notice","state":"","city":"","area":"","policeStation":"","officerName":"name with rank","officerPhone":"","officerEmail":"","utr":"UTR, RRN or transaction reference","txnDate":"YYYY-MM-DD","txnAmount":"number only","disputeAmount":"number only","accountNumber":"bank account number","ifsc":"","accountAction":"Debit freeze or Lien or empty","frozenAmount":"number only","actionDate":"YYYY-MM-DD the hold was marked","level":"Layer 1, Layer 2, Layer 3 or Layer 4+ if stated"}`;

export const claudeReady = () => !!process.env.ANTHROPIC_API_KEY;
const MODEL = () => process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';

/** Asks Claude to read text plus any images or PDFs. Returns the fields object, or null if it couldn't. */
export async function readWithClaude({ text = '', files = [] }) {
  if (!claudeReady()) return null;
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  const content = [];
  for (const f of files.slice(0, 4)) {
    if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(f.mime) && f.data.length < 5e6) content.push({ type: 'image', source: { type: 'base64', media_type: f.mime, data: f.data.toString('base64') } });
    else if (f.mime === 'application/pdf' && f.data.length < 2e7) content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data.toString('base64') } });
  }
  content.push({ type: 'text', text: `${text ? `Email:\n${text.slice(0, 20000)}\n\n` : ''}${NOTICE_PROMPT}` });
  const msg = await client.messages.create({ model: MODEL(), max_tokens: 1200, messages: [{ role: 'user', content }] });
  try { return JSON.parse(msg.content.filter(b => b.type === 'text').map(b => b.text).join('').replace(/```json|```/g, '').trim()); } catch { return null; }
}

/* ---------- rules ---------- */
const STATES = ['Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Puducherry', 'Chandigarh'];
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = n => String(n).padStart(2, '0');
const DATE_RE = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b|\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})\b|\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)[a-z]*[\s,-]+(\d{4})\b/i;
export function toIsoDate(s) {
  const m = String(s || '').match(DATE_RE); if (!m) return '';
  let y, mo, d;
  if (m[1]) [y, mo, d] = [m[1], m[2], m[3]]; else if (m[4]) [d, mo, y] = [m[4], m[5], m[6]]; else [d, mo, y] = [m[7], MONTHS[m[8].toLowerCase().slice(0, 3)], m[9]];
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return '';
  return `${y}-${pad(mo)}-${pad(d)}`;
}
const MONEY = /(?:₹|rs\.?|inr)?\s*([\d,]{3,}(?:\.\d{1,2})?)(?!\d)/i;
const MONEY_CUR = /(?:₹|rs\.?|inr)\s*([\d,]{3,}(?:\.\d{1,2})?)(?!\d)/i;
const num = s => { const n = Number(String(s || '').replace(/,/g, '')); return n > 0 ? String(n) : ''; };

/** Finds the first label, then the first value pattern within `span` characters after it. */
function after(text, label, value, span = 70) {
  const re = new RegExp(label.source, 'gi'); let m;
  while ((m = re.exec(text))) {
    const seg = text.slice(m.index + m[0].length, m.index + m[0].length + span);
    const v = seg.match(value);
    if (v) return (v[1] ?? v[0]).trim();
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  return '';
}

export function readWithRules({ subject = '', text = '', fromAddr = '' }, known = { cities: [] }) {
  const t = `${subject}\n${text}`.replace(/ /g, ' ');
  const o = {};
  o.caseNo = after(t, /(?:acknowledg(?:e)?ment|ack\.?|complaint|ncrp|fir|case)\s*(?:no\.?|number|id|#)\s*[:\-.]?/, /([A-Z0-9][A-Z0-9\/\-]{5,24})/i) || (t.match(/\b3\d{13}\b/) || [''])[0];
  o.utr = after(t, /\b(?:utr|rrn|transaction\s*(?:id|ref(?:erence)?\.?|no\.?|number)|txn\s*(?:id|ref\.?|no\.?))\s*(?:no\.?|number)?\s*[:\-.]?/, /\b([A-Z0-9]{10,22})\b/i);
  o.accountNumber = after(t, /\b(?:a\/c(?:\s*(?:no\.?|number|#))?|(?:acct?|account)\s*(?:no\.?|number|#))\s*[:\-.]?/, /\b([0-9Xx*]{4,}[0-9]{4,}|[0-9]{9,18})\b/, 40);
  o.ifsc = (t.match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/) || ['', ''])[1];
  o.disputeAmount = num(after(t, /(?:disputed?|fraud(?:ulent)?|reported|complaint|cheated)\s*amount|amount\s*(?:disputed|reported|in dispute|involved)/, MONEY));
  o.frozenAmount = num(after(t, /(?:lien|freeze|frozen|hold|held|blocked)[ \t]*amount/, MONEY, 40)) || num(after(t, /(?:lien|freeze|frozen|hold|held|blocked)\b/, MONEY_CUR, 60));
  o.txnAmount = num(after(t, /(?:transaction|txn)\s*amount/, MONEY));
  if (!o.disputeAmount) { const m = t.match(/(?:₹|rs\.?|inr)\s*([\d,]{3,}(?:\.\d{1,2})?)/i); o.disputeAmount = m ? num(m[1]) : ''; }
  o.accountAction = /debit[\s-]*freez/i.test(t) ? 'Debit freeze' : /\blien\b/i.test(t) ? 'Lien' : '';
  o.caseDate = toIsoDate(after(t, /(?:complaint|case|acknowledg\w*|reported|registered|fir)\s*(?:date|dated|on)\s*[:\-.]?/, DATE_RE, 40));
  o.txnDate = toIsoDate(after(t, /(?:transaction|txn)\s*(?:date|dated|on)\s*[:\-.]?/, DATE_RE, 40));
  o.actionDate = toIsoDate(after(t, /(?:lien|freeze|frozen|hold)\s*(?:marked|placed|date|on|dated)\s*(?:on)?\s*[:\-.]?/, DATE_RE, 40));
  if (!o.caseDate) o.caseDate = toIsoDate(t);
  if (!o.actionDate && o.accountAction) o.actionDate = toIsoDate(after(t, /(?:lien|freez\w*)/, DATE_RE, 120));
  o.officerName = (t.match(/\b((?:SI|ASI|PSI|SHO|DSP|ACP|DCP|HC|PC|Insp(?:ector)?\.?|Sub[- ]Inspector|Head Constable|Constable|Inspector of Police)[ \t]+[A-Z][a-zA-Z.]+(?:[ \t]+[A-Z][a-zA-Z]+){0,2})/) || ['', ''])[1].replace(/[ \t]+(?:Cyber|Police|Crime)$/, '');
  o.officerPhone = after(t, /\b(?:mobile|mob\.?|phone|ph\.?|contact|cell)\s*(?:no\.?|number)?\s*[:\-.]?/, /((?:\+91[\s-]?)?[6-9]\d{4}[\s-]?\d{5})/, 30) || (t.match(/(?:\+91[\s-]?)?\b[6-9]\d{4}[\s-]?\d{5}\b/) || [''])[0];
  const emails = [...new Set((t.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || []).map(e => e.toLowerCase()))];
  const policeLike = e => /police|gov\.in|nic\.in/.test(e) || (/cyber/.test(e) && !/bank/.test(e));
  o.officerEmail = emails.find(policeLike) || (policeLike(fromAddr) ? fromAddr.toLowerCase() : '');
  o.policeStation = ((t.match(/((?:[A-Z][A-Za-z.]+[ \t]){0,4}(?:Police[ \t]+Station|Cyber[ \t]+Cell|Cyber[ \t]+Crime[ \t]+Cell)(?:[ \t]*\([^)\n]{2,30}\))?(?:,[ \t]*[A-Z][a-z]+)?)/) || ['', ''])[1]).trim();
  o.state = STATES.find(s => new RegExp(`\\b${s}\\b`, 'i').test(t)) || '';
  const psCity = (o.policeStation.match(/,[ \t]*([A-Z][a-z]+)$/) || [])[1];
  o.city = (known.cities || []).find(c => c && c.length > 2 && new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t)) || '';
  const layer = (t.match(/layer\s*[-:]?\s*([1-9])/i) || [])[1];
  if (!o.city && psCity && !STATES.includes(psCity)) o.city = psCity;
  o.level = layer ? (Number(layer) >= 4 ? 'Layer 4+' : `Layer ${layer}`) : '';
  o.platform = /ncrp|cybercrime\.gov\.in/i.test(t) ? 'NCRP (cybercrime.gov.in)' : /\b1930\b/.test(t) ? '1930 helpline' : /\bcourt\b/i.test(t) ? 'Court notice' : o.officerName || o.policeStation ? 'Police station' : '';
  if (o.utr && o.utr === o.accountNumber.replace(/\D/g, '')) o.utr = '';
  return Object.fromEntries(NOTICE_KEYS.map(k => [k, o[k] || '']));
}

/** Which of our bank accounts, customer and existing case this points to. */
export async function matchNotice(x) {
  const out = { bankAccountId: null, customerId: null, matchCaseId: null, matchReason: '' };
  const an = String(x.accountNumber || '').replace(/[^0-9]/g, '');
  if (an.length >= 4) {
    const masked = /[Xx*]/.test(x.accountNumber || '') || an.length < 9;
    const { rows } = masked
      ? await query(`SELECT id, customer_id FROM bank_accounts WHERE regexp_replace(account_number, '\\D', '', 'g') LIKE '%' || $1 ${x.ifsc ? 'AND (ifsc = $2 OR ifsc = \'\')' : ''}`, x.ifsc ? [an.slice(-6), x.ifsc] : [an.slice(-6)])
      : await query(`SELECT id, customer_id FROM bank_accounts WHERE regexp_replace(account_number, '\\D', '', 'g') = $1`, [an]);
    if (rows.length === 1) { out.bankAccountId = rows[0].id; out.customerId = rows[0].customer_id; }
  }
  const tries = [];
  if (x.caseNo) tries.push(['case number', `lower(regexp_replace(case_no, '[^A-Za-z0-9]', '', 'g')) = lower(regexp_replace($1, '[^A-Za-z0-9]', '', 'g'))`, x.caseNo]);
  if (x.utr) tries.push(['UTR', 'utr = $1', x.utr]);
  for (const [why, cond, v] of tries) {
    const { rows } = await query(`SELECT id, bank_account_id, customer_id FROM cases WHERE ${cond} ORDER BY case_date DESC LIMIT 1`, [v]);
    if (rows[0]) {
      out.matchCaseId = rows[0].id; out.matchReason = `Same ${why} as an existing case`;
      if (!out.bankAccountId) { out.bankAccountId = rows[0].bank_account_id; out.customerId = rows[0].customer_id; }
      break;
    }
  }
  return out;
}

export function kindOf(x, { subject = '', text = '', fromAddr = '' }, matched) {
  const t = `${subject}\n${text}`;
  if (matched) return 'followup';
  const policeSender = /police|gov\.in|nic\.in/i.test(fromAddr);
  const bankSender = !policeSender && /bank/i.test(fromAddr + ' ' + t.slice(0, 400));
  if (policeSender && (x.caseNo || x.utr || x.accountNumber)) return 'notice';
  if (/\b(lien|debit[\s-]*freez\w*|hold)\b/i.test(t) && (bankSender || /lien (?:has been )?marked|freeze (?:has been )?(?:marked|placed)/i.test(t))) return 'lien';
  if (/notice|section\s*\d+|\bcrpc\b|\bbnss\b|ncrp|acknowledg|complaint|\bfir\b|cyber\s*crime/i.test(t) && (x.caseNo || x.utr || x.accountNumber)) return 'notice';
  return 'other';
}
