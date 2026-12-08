import express from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { h, fail, can, addHistory, ACTIONS, LEVELS } from '../util.js';

const r = express.Router();

const HEADERS = { caseack: 'caseNo', caseno: 'caseNo', casenumber: 'caseNo', acknumber: 'caseNo', ackno: 'caseNo', ack: 'caseNo', acknowledgementnumber: 'caseNo', complaintnumber: 'caseNo', casedate: 'caseDate', date: 'caseDate', country: 'country', state: 'state', city: 'city', area: 'area', platform: 'platform', policestation: 'policeStation', utr: 'utr', txndate: 'txnDate', transactiondate: 'txnDate', txnamount: 'txnAmount', transactionamount: 'txnAmount', disputeamount: 'disputeAmount', account: 'accountNumber', accountnumber: 'accountNumber', accountno: 'accountNumber', officer: 'officerName', officername: 'officerName', officernumber: 'officerPhone', officerphone: 'officerPhone', officeremail: 'officerEmail', level: 'level', disputelevel: 'level', debitfreezelien: 'accountAction', accountaction: 'accountAction', frozenamount: 'frozenAmount', lienamount: 'frozenAmount', heldamount: 'frozenAmount' };

export function parseCSV(t) {
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter(x => x.some(v => v.trim()));
}
const normDate = v => { v = String(v || '').trim(); let m; if ((m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; if ((m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; return ''; };
const money = v => Number(String(v || '0').replace(/[₹,\s]/g, '')) || 0;

// POST { csv: string, commit: boolean }. Without commit it only checks the rows.
r.post('/cases', h(async (req, res) => {
  if (!can(req.user, 'case.ops')) fail(403, 'You can’t import cases.');
  const { csv, commit } = z.object({ csv: z.string().min(1).max(5_000_000), commit: z.boolean().optional().default(false) }).parse(req.body);
  const rows = parseCSV(csv.replace(/^\uFEFF/, ''));
  if (rows.length < 2) fail(400, 'The file has no data rows.');
  const head = rows[0].map(x => HEADERS[x.toLowerCase().replace(/[^a-z]/g, '')] || '');
  if (!head.includes('caseNo')) fail(400, 'Couldn’t find a Case / ACK column in the first row.');
  const banks = (await query('SELECT id, account_number, customer_id FROM bank_accounts')).rows;
  const existing = new Set((await query('SELECT lower(case_no) AS n FROM cases')).rows.map(x => x.n));
  const utrs = new Set((await query(`SELECT utr FROM cases WHERE utr <> ''`)).rows.map(x => x.utr));
  const seen = new Set();
  const out = rows.slice(1, 2001).map((cells, i) => {
    const c = { country: 'India' };
    head.forEach((k, j) => { if (k && cells[j] != null && String(cells[j]).trim()) c[k] = String(cells[j]).trim(); });
    c.caseDate = normDate(c.caseDate); c.txnDate = normDate(c.txnDate) || null;
    ['txnAmount', 'disputeAmount', 'frozenAmount'].forEach(k => { c[k] = money(c[k]); });
    c.accountAction = ACTIONS.includes(c.accountAction) ? c.accountAction : /lien/i.test(c.accountAction || '') ? 'Lien' : /freez/i.test(c.accountAction || '') ? 'Debit freeze' : 'Not marked yet';
    if (!LEVELS.includes(c.level)) { const n = String(c.level || '').match(/\d/); c.level = n ? (Number(n[0]) >= 4 ? 'Layer 4+' : `Layer ${n[0]}`) : 'Layer 1'; }
    const an = String(c.accountNumber || '').replace(/\D/g, '');
    const bank = an && banks.find(b => b.account_number.replace(/\D/g, '') === an);
    let status = 'Ready';
    if (!c.caseNo) status = 'Missing case number';
    else if (!c.caseDate) status = 'Missing or unreadable date';
    else if (!bank) status = 'Account not in Bank accounts';
    else if (!bank.customer_id) status = 'Account not linked to a customer';
    else if (!(c.disputeAmount > 0)) status = 'Missing dispute amount';
    else if (existing.has(c.caseNo.toLowerCase()) || seen.has(c.caseNo.toLowerCase())) status = 'Duplicate case number';
    else if (c.utr && utrs.has(c.utr)) status = 'UTR already used';
    if (c.caseNo) seen.add(c.caseNo.toLowerCase());
    return { row: i + 2, status, caseNo: c.caseNo || '', caseDate: c.caseDate, utr: c.utr || '', disputeAmount: c.disputeAmount, city: c.city || '', bankAccountId: bank?.id, customerId: bank?.customer_id, data: c };
  });
  if (!commit) return res.json({ rows: out.map(({ data, ...x }) => x) });
  let imported = 0;
  await tx(async db => {
    for (const x of out.filter(o => o.status === 'Ready')) {
      const c = x.data;
      const { rows: [n] } = await db.query(`INSERT INTO cases(case_no, case_date, platform, country, state, city, area, police_station, bank_account_id, utr, txn_date, txn_amount, dispute_amount, account_action, frozen_amount, level, officer_name, officer_phone, officer_email, created_by, customer_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
        [c.caseNo, c.caseDate, c.platform || '', c.country, c.state || '', c.city || '', c.area || '', c.policeStation || '', x.bankAccountId, c.utr || '', c.txnDate, c.txnAmount, c.disputeAmount, c.accountAction, c.frozenAmount, c.level, c.officerName || '', c.officerPhone || '', c.officerEmail || '', req.user.id, x.customerId]);
      await addHistory(db, n.id, req.user.id, 'Imported from spreadsheet', 'created');
      imported++;
    }
  });
  res.json({ imported });
}));

export default r;
