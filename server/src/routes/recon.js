/* Bank hold list check: upload a bank's list of liens / debit freezes (CSV or Excel)
   and compare it with our cases, both ways. */
import express from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { h, fail, can, addHistory, today } from '../util.js';
import { requireRole } from '../auth.js';
import { parseCSV } from './import.js';
import { toIsoDate } from '../notice.js';
import { alertCase, later } from '../notify.js';

const r = express.Router();
r.use(requireRole('admin', 'ops', 'legal', 'ceo'));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

export const CATEGORIES = {
  not_marked: { label: 'Bank has a hold, our case says no lien', tone: 'red', problem: true },
  still_held: { label: 'We closed it, the bank still holds it', tone: 'red', problem: true },
  no_case: { label: 'Hold on our account, no case', tone: 'red', problem: true },
  missing: { label: 'We expect a hold, the bank list doesn’t show it', tone: 'amber', problem: true },
  amount: { label: 'Held amount differs', tone: 'amber', problem: true },
  unknown_account: { label: 'Account not in Bank accounts', tone: 'amber', problem: true },
  awaiting: { label: 'Solved, waiting for the bank to remove it', tone: 'brand', problem: false },
  ok: { label: 'Matches', tone: 'green', problem: false }
};

const COLS = {
  account: ['account', 'accountnumber', 'accountno', 'acno', 'acctno', 'acnumber', 'beneficiaryaccount', 'accountnum', 'custaccount'],
  amount: ['amount', 'lienamount', 'holdamount', 'frozenamount', 'freezeamount', 'amountonhold', 'lienamt', 'blockedamount', 'heldamount', 'markedamount', 'debitfreezeamount'],
  date: ['date', 'liendate', 'markeddate', 'freezedate', 'dateofmarking', 'markedon', 'holddate', 'liemarkeddate', 'dateofhold', 'dateoflien'],
  ref: ['ackno', 'acknowledgementnumber', 'acknowledgmentnumber', 'acknumber', 'complaintno', 'complaintnumber', 'caseno', 'casenumber', 'ncrpno', 'ncrpackno', 'refno', 'reference', 'firno', 'referencenumber'],
  utr: ['utr', 'rrn', 'utrno', 'txnref', 'transactionid', 'transactionreference', 'utrnumber'],
  type: ['type', 'holdtype', 'typeofhold', 'action', 'lientype', 'typeoflien', 'nature', 'natureofhold', 'markingtype', 'freezetype']
};
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const digits = s => String(s || '').replace(/\D/g, '');
const money = v => { const n = Number(String(v ?? '').replace(/[₹,\s]|inr|rs\.?/gi, '')); return Number.isFinite(n) && n > 0 ? n : null; };

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') { if (v.result !== undefined) return cellText(v.result); if (v.richText) return v.richText.map(x => x.text).join(''); if (v.text) return String(v.text); return ''; }
  return String(v);
}

async function readRows(file) {
  if (/\.xlsx$/i.test(file.originalname)) {
    const wb = new ExcelJS.Workbook();
    try { await wb.xlsx.load(file.buffer); } catch { fail(400, 'Couldn’t open that Excel file. Save it as .xlsx or CSV and try again.'); }
    const ws = wb.worksheets[0];
    if (!ws) fail(400, 'The Excel file has no sheets.');
    const rows = [];
    ws.eachRow({ includeEmpty: false }, row => { const vals = []; row.eachCell({ includeEmpty: true }, (c, i) => { vals[i - 1] = cellText(c.value); }); rows.push(Array.from(vals, v => v ?? '')); });
    return rows;
  }
  if (/\.xls$/i.test(file.originalname)) fail(400, 'Old .xls files aren’t supported. Open it in Excel and save as .xlsx or CSV.');
  return parseCSV(file.buffer.toString('utf8').replace(/^﻿/, ''));
}

/** Finds the header row (within the first 15) and which column holds what. */
function mapColumns(rows) {
  for (let i = 0; i < Math.min(15, rows.length); i++) {
    const map = {};
    rows[i].forEach((h, j) => { const n = norm(h); for (const [k, names] of Object.entries(COLS)) if (map[k] === undefined && (names.includes(n) || (k === 'account' && /^(?:a\/?c|account)/.test(String(h).toLowerCase()) && /no|num/.test(String(h).toLowerCase())))) map[k] = j; });
    if (map.account !== undefined) return { headerRow: i, map, headers: rows[i] };
  }
  fail(400, 'Couldn’t find an account number column. The first rows should have headings such as “Account Number”, “Lien Amount”, “Date”, “Ack No”.');
}

const holdType = v => /freez/i.test(v) ? 'Debit freeze' : /lien|hold|block/i.test(v) ? 'Lien' : '';

/** Compares the bank's list with our cases. Returns rows ready to save. */
export async function reconcile(bankName, rows) {
  const { headerRow, map, headers } = mapColumns(rows);
  const banks = (await query('SELECT id, bank_name, account_number, customer_id FROM bank_accounts')).rows;
  const sameBank = b => norm(b.bank_name) === norm(bankName);
  const cases = (await query(`SELECT c.id, c.case_no, c.utr, c.status, c.account_action, c.frozen_amount, c.dispute_amount, c.bank_release, c.resolved_date, c.case_date, c.bank_account_id, b.bank_name
    FROM cases c JOIN bank_accounts b ON b.id = c.bank_account_id ORDER BY c.case_date DESC`)).rows;
  const open = c => c.status === 'Open' || c.status === 'Under legal';
  const out = [], used = new Set();
  rows.slice(headerRow + 1).forEach((cells, k) => {
    const get = key => map[key] === undefined ? '' : String(cells[map[key]] ?? '').trim();
    const acc = get('account'); const an = digits(acc);
    if (an.length < 4) return;
    const row = { row_no: headerRow + k + 2, account_number: acc, amount: money(get('amount')), marked_on: toIsoDate(get('date')) || null, ref: get('ref'), utr: get('utr'), hold_type: holdType(get('type')) };
    let bank = banks.filter(b => digits(b.account_number) === an);
    if (bank.length > 1) bank = bank.filter(sameBank);
    if (!bank.length && /[xX*]/.test(acc)) bank = banks.filter(b => sameBank(b) && digits(b.account_number).endsWith(an.slice(-6)));
    if (bank.length !== 1) return out.push({ ...row, category: 'unknown_account', note: bank.length > 1 ? 'Matches more than one of our accounts.' : `Not one of our ${bankName} accounts.` });
    const b = bank[0];
    const mine = cases.filter(c => c.bank_account_id === b.id);
    const amt = row.amount;
    const near = (x, y) => x != null && y != null && Math.abs(Number(x) - Number(y)) <= 1;
    // A complaint or UTR number on the bank's row decides the match. Only rows without one fall back to the amount.
    const byRef = (row.ref && mine.find(x => norm(x.case_no) === norm(row.ref) || (norm(row.ref).length >= 8 && norm(x.case_no).includes(norm(row.ref)))))
      || (row.utr && mine.find(x => x.utr && norm(x.utr) === norm(row.utr)));
    let c = byRef || ((row.ref || row.utr) ? null : (amt && mine.filter(open).find(x => !used.has(x.id) && (near(x.frozen_amount, amt) || near(x.dispute_amount, amt)))))
      || ((row.ref || row.utr) ? null : (mine.filter(open).filter(x => !used.has(x.id)).length === 1 ? mine.filter(open).find(x => !used.has(x.id)) : null))
      || ((row.ref || row.utr) ? null : (amt && mine.filter(x => !open(x)).find(x => !used.has(x.id) && (near(x.frozen_amount, amt) || near(x.dispute_amount, amt)))));
    if (!c) return out.push({ ...row, bank_account_id: b.id, category: 'no_case', note: mine.length ? `This account has ${mine.length} case${mine.length > 1 ? 's' : ''} with us, none with this complaint number.` : 'No case on this account.' });
    used.add(c.id);
    const base = { ...row, bank_account_id: b.id, case_id: c.id };
    if (open(c)) {
      if (!c.account_action || c.account_action === 'Not marked yet') return out.push({ ...base, category: 'not_marked', note: 'Our case says no lien or freeze is marked.' });
      if (amt && !near(c.frozen_amount, amt)) return out.push({ ...base, category: 'amount', note: `Bank holds ₹${amt.toLocaleString('en-IN')}, our case says ₹${Number(c.frozen_amount || 0).toLocaleString('en-IN')}.` });
      return out.push({ ...base, category: 'ok', note: '' });
    }
    if (c.status === 'Solved' && c.bank_release === 'Pending') return out.push({ ...base, category: 'awaiting', note: `Solved on ${c.resolved_date}. Removal pending.` });
    return out.push({ ...base, category: 'still_held', note: `Our case is ${c.status.toLowerCase()}${c.bank_release === 'Removed' ? ' and recorded as removed' : ''}, but the bank still lists the hold.` });
  });
  // The other direction: holds we expect at this bank that the list doesn't show.
  for (const c of cases.filter(x => norm(x.bank_name) === norm(bankName) && !used.has(x.id))) {
    const expectHold = (open(c) && c.account_action && c.account_action !== 'Not marked yet') || (c.status === 'Solved' && c.bank_release === 'Pending');
    if (!expectHold) continue;
    const b = banks.find(x => x.id === c.bank_account_id);
    out.push({ row_no: null, account_number: b?.account_number || '', amount: Number(c.frozen_amount) || null, marked_on: null, ref: c.case_no, utr: c.utr || '', hold_type: c.account_action || '', bank_account_id: c.bank_account_id, case_id: c.id, category: 'missing',
      note: open(c) ? 'Not on the bank’s list. The hold may never have been marked, or was already released. Check with the bank.' : 'Not on the bank’s list, so the hold looks removed. Get the removal letter from the bank, then record it on the case.' });
  }
  const columns = Object.fromEntries(Object.entries(map).map(([k, j]) => [k, String(headers[j] || '')]));
  return { rows: out, columns };
}

const ROW_SELECT = `SELECT x.*, c.case_no, c.status AS case_status, c.account_action, c.frozen_amount AS case_amount, cu.name AS customer_name, b.bank_name, u.name AS resolved_by_name
  FROM recon_rows x LEFT JOIN cases c ON c.id = x.case_id LEFT JOIN bank_accounts b ON b.id = x.bank_account_id LEFT JOIN customers cu ON cu.id = b.customer_id LEFT JOIN users u ON u.id = x.resolved_by`;
const rowDTO = x => ({ id: x.id, rowNo: x.row_no, accountNumber: x.account_number, amount: x.amount, markedOn: x.marked_on, ref: x.ref, utr: x.utr, holdType: x.hold_type, category: x.category, note: x.note,
  bankAccountId: x.bank_account_id, customerName: x.customer_name, caseId: x.case_id, caseNo: x.case_no, caseStatus: x.case_status, caseAction: x.account_action, caseAmount: x.case_amount,
  resolved: x.resolved, resolvedNote: x.resolved_note, resolvedBy: x.resolved_by_name, resolvedAt: x.resolved_at });

r.get('/banks', h(async (req, res) => res.json((await query('SELECT bank_name, count(*)::int AS accounts FROM bank_accounts GROUP BY bank_name ORDER BY bank_name')).rows.map(x => ({ name: x.bank_name, accounts: x.accounts })))));

r.get('/template.csv', (req, res) => {
  res.setHeader('Content-Type', 'text/csv'); res.setHeader('Content-Disposition', 'attachment; filename="bank-hold-list-template.csv"');
  res.send('Account Number,Lien Amount,Hold Type,Marked On,Ack No,UTR\n50100234567812,125000,Debit freeze,26-11-2026,31614504300021,734583872937\n');
});

r.get('/runs', h(async (req, res) => {
  const { rows } = await query(`SELECT r.*, u.name AS by_name, (SELECT count(*)::int FROM recon_rows x WHERE x.run_id = r.id AND NOT x.resolved AND x.category NOT IN ('ok','awaiting')) AS open_problems
    FROM recon_runs r LEFT JOIN users u ON u.id = r.uploaded_by ORDER BY r.created_at DESC LIMIT 100`);
  res.json({ runs: rows.map(x => ({ id: x.id, bankName: x.bank_name, fileName: x.file_name, asOf: x.as_of, counts: x.counts, openProblems: x.open_problems, by: x.by_name, at: x.created_at })), categories: CATEGORIES });
}));

r.get('/runs/:id', h(async (req, res) => {
  const { rows: [run] } = await query('SELECT r.*, u.name AS by_name FROM recon_runs r LEFT JOIN users u ON u.id = r.uploaded_by WHERE r.id = $1', [req.params.id]);
  if (!run) fail(404, 'Check not found.');
  const { rows } = await query(`${ROW_SELECT} WHERE x.run_id = $1 ORDER BY x.resolved, x.row_no NULLS LAST, x.id`, [run.id]);
  res.json({ id: run.id, bankName: run.bank_name, fileName: run.file_name, asOf: run.as_of, columns: run.columns, counts: run.counts, by: run.by_name, at: run.created_at, rows: rows.map(rowDTO), categories: CATEGORIES });
}));

r.post('/runs', upload.single('file'), h(async (req, res) => {
  if (!can(req.user, 'case.legal')) fail(403, 'You can’t run a hold list check.');
  const b = z.object({ bankName: z.string().trim().min(2, 'Choose the bank.').max(120), asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body);
  if (!req.file) fail(400, 'Choose the bank’s file (CSV or Excel).');
  const rows = await readRows(req.file);
  const result = await reconcile(b.bankName, rows);
  if (!result.rows.some(x => x.row_no)) fail(400, 'No rows with an account number were found under the headings.');
  const counts = result.rows.reduce((a, x) => ({ ...a, [x.category]: (a[x.category] || 0) + 1 }), {});
  const id = await tx(async db => {
    const { rows: [run] } = await db.query('INSERT INTO recon_runs(bank_name, file_name, as_of, columns, counts, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [b.bankName, req.file.originalname.slice(0, 200), b.asOf || today(), result.columns, counts, req.user.id]);
    for (const x of result.rows) await db.query(`INSERT INTO recon_rows(run_id, row_no, account_number, amount, marked_on, ref, utr, hold_type, category, bank_account_id, case_id, note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [run.id, x.row_no, x.account_number, x.amount, x.marked_on, x.ref, x.utr, x.hold_type, x.category, x.bank_account_id || null, x.case_id || null, x.note]);
    return run.id;
  });
  res.status(201).json({ id, counts });
}));

async function loadRow(id) {
  const { rows: [x] } = await query(`${ROW_SELECT} WHERE x.id = $1`, [id]);
  if (!x) fail(404, 'Row not found.');
  return x;
}

// One-click fixes on our side: mark the lien on the case, or take the bank's held amount.
r.post('/rows/:id/apply', h(async (req, res) => {
  if (!can(req.user, 'case.legal')) fail(403, 'You can’t update cases.');
  const x = await loadRow(req.params.id);
  if (x.resolved) fail(409, 'Already done.');
  if (!['not_marked', 'amount'].includes(x.category) || !x.case_id) fail(400, 'There’s nothing to apply for this row.');
  if (!['Open', 'Under legal'].includes(x.case_status)) fail(400, 'The case is no longer open.');
  const { rows: [run] } = await query('SELECT bank_name, as_of FROM recon_runs WHERE id = $1', [x.run_id]);
  const src = `${run.bank_name} hold list of ${new Date(run.as_of + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}`;
  await tx(async db => {
    if (x.category === 'not_marked') {
      const type = x.hold_type || 'Lien';
      await db.query('UPDATE cases SET account_action = $2, frozen_amount = COALESCE($3, frozen_amount), action_date = COALESCE($4, action_date, current_date), updated_at = now() WHERE id = $1', [x.case_id, type, x.amount, x.marked_on]);
      await addHistory(db, x.case_id, req.user.id, `Lien marked: Yes (${type}${x.amount ? ', ₹' + Number(x.amount).toLocaleString('en-IN') : ''}), from the ${src}`);
    } else {
      await db.query('UPDATE cases SET frozen_amount = $2, updated_at = now() WHERE id = $1', [x.case_id, x.amount]);
      await addHistory(db, x.case_id, req.user.id, `Held amount changed from ₹${Number(x.case_amount || 0).toLocaleString('en-IN')} to ₹${Number(x.amount).toLocaleString('en-IN')}, from the ${src}`);
    }
    await db.query(`UPDATE recon_rows SET resolved = true, resolved_note = $2, resolved_by = $3, resolved_at = now() WHERE id = $1`, [x.id, x.category === 'not_marked' ? 'Lien marked on the case' : 'Held amount updated', req.user.id]);
  });
  if (x.category === 'not_marked') later(() => alertCase(x.case_id, 'lien'));
  res.json({ ok: true });
}));

r.post('/rows/:id/resolve', h(async (req, res) => {
  if (!can(req.user, 'case.legal')) fail(403, 'You can’t do this.');
  const { note } = z.object({ note: z.string().trim().min(2, 'Say what you did, for example “Escalated to the bank”.').max(300) }).parse(req.body);
  const { rowCount } = await query('UPDATE recon_rows SET resolved = true, resolved_note = $2, resolved_by = $3, resolved_at = now() WHERE id = $1 AND NOT resolved', [req.params.id, note, req.user.id]);
  if (!rowCount) fail(409, 'Already done.');
  res.json({ ok: true });
}));

r.post('/rows/:id/reopen', h(async (req, res) => {
  if (!can(req.user, 'case.legal')) fail(403, 'You can’t do this.');
  await query(`UPDATE recon_rows SET resolved = false, resolved_note = '', resolved_by = NULL, resolved_at = NULL WHERE id = $1`, [req.params.id]);
  res.json({ ok: true });
}));

// Prefill for "Create case" from a hold with no case.
r.get('/rows/:id', h(async (req, res) => res.json(rowDTO(await loadRow(req.params.id)))));

r.delete('/runs/:id', h(async (req, res) => {
  if (req.user.role !== 'admin') fail(403, 'Only an admin can delete a check.');
  await query('DELETE FROM recon_runs WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
}));

export default r;
