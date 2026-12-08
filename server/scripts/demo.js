/**
 * Builds a complete demo: wipes the database, creates demo logins for every role,
 * and loads sample cases that cover every stage of the workflow.
 *
 *   npm run demo            (asks nothing; refuses unless DEMO_MODE=true or --yes is given)
 *
 * All demo logins use the password in DEMO_PASSWORD (default Demo@1234).
 * Never run this against a database with real data: it deletes everything.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pool, tx } from '../src/db.js';
import { hashPassword } from '../src/auth.js';
import { ingest, fileIntoCase } from '../src/inbox.js';
import { reconcile } from '../src/routes/recon.js';
import { seal } from '../src/secret.js';
import { clearRuleCache } from '../src/mailrules.js';
import { parseCSV } from '../src/routes/import.js';

const ok = process.env.DEMO_MODE === 'true' || process.argv.includes('--yes');
if (!ok) { console.error('This deletes ALL data. Set DEMO_MODE=true in .env or run: npm run demo -- --yes'); process.exit(1); }
if (process.env.NODE_ENV === 'production' && process.env.DEMO_MODE !== 'true') { console.error('Refusing to reset a production database.'); process.exit(1); }

const PASS = process.env.DEMO_PASSWORD || 'Demo@1234';
const DIR = process.env.UPLOAD_DIR || './uploads';
const here = path.dirname(fileURLToPath(import.meta.url));

/* ---------- date helpers (everything is relative to today) ---------- */
const day = n => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
const D = n => day(n).toISOString().slice(0, 10);
const TS = (n, h = 11, m = 0) => { const d = day(n); d.setHours(h, m, 0, 0); return d.toISOString(); };

/* ---------- deterministic random ---------- */
let seed = 20261204;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = a => a[Math.floor(rand() * a.length)];
const digits = n => Array.from({ length: n }, () => Math.floor(rand() * 10)).join('');

/* ---------- tiny PDF writer for sample documents ---------- */
function makePdf(title, lines) {
  const esc = s => s.replace(/[\\()]/g, c => '\\' + c);
  const text = ['BT', '/F1 18 Tf', '56 780 Td', `(${esc(title)}) Tj`, '/F1 11 Tf', '0 -28 Td', '(SAMPLE DOCUMENT - DEMO DATA ONLY) Tj',
    ...lines.flatMap(l => ['0 -20 Td', `(${esc(l)}) Tj`]), 'ET'].join('\n');
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`];
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out);
}

/* ---------- reset ---------- */
const TABLES = ['mail_rules', 'mailboxes', 'smtp_config', 'recon_rows', 'recon_runs', 'inbox_items', 'notify_log', 'case_messages', 'customers', 'webhook_log', 'email_log', 'saved_views', 'job_runs', 'approvals', 'promises', 'attachments', 'recoveries', 'case_history', 'cases', 'bank_emails', 'bank_accounts', 'users', 'lawyers', 'settings'];
await pool.query(TABLES.map(t => `DROP TABLE IF EXISTS ${t} CASCADE;`).join('\n'));
await pool.query(fs.readFileSync(path.join(here, '../src/schema.sql'), 'utf8'));
fs.mkdirSync(DIR, { recursive: true });
for (const f of fs.readdirSync(DIR)) if (f.startsWith('demo-')) fs.unlinkSync(path.join(DIR, f));

await tx(async db => {
  const q = (sql, p) => db.query(sql, p);
  const one = async (sql, p) => (await q(sql, p)).rows[0];

  /* ---------- settings ---------- */
  await q(`INSERT INTO settings(key, value) VALUES ('app', $1)`, [{ approvalLimit: 50000, escalationDays: 15, companyName: 'Trexo Global', autoAssign: 'off', stateMap: [], stateFallback: false,
    lawyerPick: true, opsCanAddLawyers: true, legalCanAddLawyers: false, digestEnabled: false, webhookUrl: '', webhookEvents: [] }]);

  /* ---------- lawyers ---------- */
  const L = {};
  for (const [k, name, firm, phone] of [['priya', 'Adv. Priya Nair', 'Nair Legal Chambers', '+91 98200 11001'], ['rakesh', 'Adv. Rakesh Mehta', 'Mehta & Associates', '+91 98200 11002'],
    ['sandeep', 'Adv. Sandeep Kulkarni', 'Kulkarni Legal', '+91 98200 11003'], ['farah', 'Adv. Farah Siddiqui', 'Siddiqui Law Chambers', '+91 98200 11004']])
    L[k] = (await one('INSERT INTO lawyers(name, firm, phone, email) VALUES ($1,$2,$3,$4) RETURNING id', [name, firm, phone, `${k}@lawyers.example.com`])).id;

  /* ---------- demo logins ---------- */
  const hash = await hashPassword(PASS);
  const U = {};
  for (const [k, name, username, role, lawyer] of [['admin', 'Aisha Khan', 'demo.admin', 'admin'], ['ops', 'Rahul Verma', 'demo.ops', 'ops'], ['legal', 'Neha Iyer', 'demo.legal', 'legal'],
    ['ceo', 'Vikram Shah', 'demo.ceo', 'ceo'], ['lawyer', 'Priya Nair', 'demo.lawyer', 'lawyer', 'priya'], ['lawyer2', 'Rakesh Mehta', 'demo.lawyer2', 'lawyer', 'rakesh']])
    U[k] = (await one('INSERT INTO users(name, username, password_hash, role, lawyer_id, email) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [name, username, hash, role, lawyer ? L[lawyer] : null, `${username}@example.com`])).id;
  if (process.env.ADMIN_PASSWORD?.length >= 8 && process.env.ADMIN_USERNAME && !process.env.ADMIN_USERNAME.startsWith('demo.'))
    await q(`INSERT INTO users(name, username, password_hash, role) VALUES ($1,$2,$3,'admin')`, [process.env.ADMIN_NAME || 'Admin', process.env.ADMIN_USERNAME.toLowerCase(), await hashPassword(process.env.ADMIN_PASSWORD)]);

  /* ---------- customers ---------- */
  const C = {};
  for (const [k, name, code, type, contact, phone, city] of [
    ['ganesh', 'Shree Ganesh Traders', 'TRX-1001', 'Reseller', 'Mahesh Patil', '+91 98200 40101', 'Mumbai'],
    ['omsai', 'Om Sai Enterprises', 'TRX-1002', 'End user', 'Sai Prasad', '+91 98450 40102', 'Bengaluru'],
    ['kaveri', 'Kaveri Agencies', 'TRX-1003', 'Reseller', 'R. Venkatesan', '+91 98400 40103', 'Chennai'],
    ['nirmal', 'Nirmal Retail Pvt Ltd', 'TRX-1004', 'API user', 'Nirmal Shah', '+91 98250 40104', 'Ahmedabad'],
    ['blueline', 'BlueLine Distributors', 'TRX-1005', 'Reseller', 'Arjun Ghosh', '+91 98300 40105', 'Kolkata'],
    ['patel', 'Patel Mobile Point', 'TRX-1006', 'End user', 'Hitesh Patel', '+91 98290 40106', 'Jaipur'],
    ['sunrise', 'Sunrise Payments Hub', 'TRX-1007', 'API user', 'Kiran Reddy', '+91 98490 40107', 'Hyderabad'],
    ['annapurna', 'Annapurna Stores', 'TRX-1008', 'End user', 'Sunita Mishra', '+91 98390 40108', 'Lucknow'],
    ['zenith', 'Zenith Recharge Point', 'TRX-1009', 'Reseller', 'Imran Shaikh', '+91 98220 40109', 'Pune']])
    C[k] = (await one(`INSERT INTO customers(name, code, type, contact_person, phone, email, city) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [name, code, type, contact, phone, `accounts@${k}.example.com`, city])).id;

  /* ---------- bank accounts with tagged NOC emails ---------- */
  const B = {};
  const banks = [
    ['ganesh', 'Shree Ganesh Traders', 'HDFC Bank', '50100234567812', 'HDFC0001234', 'Andheri East, Mumbai', 'hdfc', ['Nodal officer', 'Grievance cell', 'Escalation']],
    ['omsai', 'Om Sai Enterprises', 'ICICI Bank', '123405006789', 'ICIC0000456', 'Whitefield, Bengaluru', 'icici', ['Nodal officer', 'Cyber cell desk']],
    ['kaveri', 'Kaveri Agencies', 'State Bank of India', '39876543210', 'SBIN0004321', 'T Nagar, Chennai', 'sbi', ['Nodal officer', 'Branch', 'Escalation']],
    ['nirmal', 'Nirmal Retail Pvt Ltd', 'Axis Bank', '920020045678123', 'UTIB0000789', 'Navrangpura, Ahmedabad', 'axis', ['Nodal officer', 'Legal team']],
    ['blueline', 'BlueLine Distributors', 'Kotak Mahindra Bank', '4612345678', 'KKBK0000654', 'Salt Lake, Kolkata', 'kotak', ['Nodal officer', 'Escalation']],
    ['patel', 'Patel Mobile Point', 'AU Small Finance Bank', '2201234567891234', 'AUBL0002201', 'Malviya Nagar, Jaipur', 'aubank', ['Nodal officer', 'Grievance cell']],
    ['sunrise', 'Sunrise Payments Hub', 'City Union Bank', '510909010123456', 'CIUB0000321', 'Ameerpet, Hyderabad', 'cub', ['Nodal officer', 'Escalation', 'Branch']],
    ['annapurna', 'Annapurna Stores', 'Bank of Baroda', '27050100012345', 'BARB0GOMTIN', 'Gomti Nagar, Lucknow', 'bob', []],  // no NOC emails: shows up in Data health
    ['zenith', 'Zenith Recharge Point', 'Yes Bank', '001234567890', 'YESB0000012', 'Koregaon Park, Pune', 'yes', ['Nodal officer']]
  ];
  for (const [k, cust, bank, acct, ifsc, branch, slug, tags] of banks) {
    B[k] = (await one('INSERT INTO bank_accounts(customer_id, customer_name, bank_name, account_number, ifsc, branch) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [C[k], cust, bank, acct, ifsc, branch])).id;
    for (const t of tags) await q('INSERT INTO bank_emails(bank_account_id, email, tag) VALUES ($1,$2,$3)', [B[k], `${t.toLowerCase().replace(/\s+/g, '.')}.${slug}@bank.example.com`, t]);
  }
  const bankMeta = Object.fromEntries(banks.map(b => [b[0], { customer: b[1], bank: b[2], acct: b[3] }]));

  /* ---------- helpers ---------- */
  const OFFICERS = [['SI Anil Yadav', 'Cyber Police Station (West Region), Mumbai', 'Maharashtra', 'Mumbai'], ['Inspector R. Kumar', 'CEN Crime Police Station, Bengaluru', 'Karnataka', 'Bengaluru'],
    ['SI Meena Joshi', 'Cyber Crime Police Station, Hyderabad', 'Telangana', 'Hyderabad'], ['Inspector Sunil Das', 'Cyber Police Station, Bidhannagar', 'West Bengal', 'Kolkata'],
    ['SI Kavita Rathore', 'Cyber Thana, Jaipur', 'Rajasthan', 'Jaipur'], ['ASI Lakshmi Iyer', 'Cyber Crime Wing, Chennai', 'Tamil Nadu', 'Chennai'],
    ['SI Deepak Mahto', 'Cyber Police Station, Jamtara', 'Jharkhand', 'Jamtara'], ['Inspector Mohd. Arif', 'Cyber Crime Cell, Lucknow', 'Uttar Pradesh', 'Lucknow'],
    ['SI Rajesh Verma', 'Cyber Police Station, Ahmedabad', 'Gujarat', 'Ahmedabad']];
  const officer = name => OFFICERS.find(o => o[0] === name);
  let caseSeq = 0;
  const caseNo = () => `3161${digits(5)}${String(++caseSeq).padStart(5, '0')}`;

  async function addCase(c) {
    const o = officer(c.officer) || pick(OFFICERS);
    const row = await one(`INSERT INTO cases(case_no, case_date, platform, country, state, city, area, police_station, bank_account_id, utr, txn_date, txn_amount, dispute_amount,
        account_action, frozen_amount, action_date, officer_name, officer_phone, officer_email, level, status, lawyer_id, next_follow_up, notes, incident_id,
        lawyer_fees, dispute_paid, other_exp, other_exp_note, settlement_note, resolved_date, solved_at, solved_by, bank_release, release_date, release_note, created_by, created_at, updated_at)
      VALUES ($1,$2,$3,'India',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$37) RETURNING id`,
      [c.caseNo || caseNo(), D(c.age * -1), c.platform || 'NCRP (cybercrime.gov.in)', o[2], o[3], c.area || '', o[1], B[c.bank], c.utr || digits(12), D(-c.age - (c.txnGap ?? 3)),
        c.txn ?? c.dispute, c.dispute, c.action || 'Lien', c.action === 'Not marked yet' ? 0 : (c.held ?? c.dispute), c.action === 'Not marked yet' ? null : D(-c.age + 1),
        o[0], '+91 90040 ' + digits(5), o[0].split(' ').pop().toLowerCase() + '.cyber@police.example.in', c.level || 'Layer 1', c.status, c.lawyer ? L[c.lawyer] : null,
        c.followUp !== undefined && c.followUp !== null ? D(c.followUp) : null, c.notes || '', c.incident || null,
        c.fees || 0, c.paid || 0, c.other || 0, c.otherNote || '', c.settlement || '', c.solved !== undefined ? D(-c.solved) : null, c.solved !== undefined ? TS(-c.solved, 16) : null,
        c.solved !== undefined ? U[c.solvedBy || 'ops'] : null, c.release || null, c.releasedAgo !== undefined ? D(-c.releasedAgo) : null, c.releaseNote || '', U[c.by || 'ops'], TS(-c.age, 10)]);
    const reported = c.reported ?? (c.age > 7 && rand() < 0.8);
    await q('UPDATE cases SET customer_id = $2, reported_to_customer = $3, reported_at = $4, solved_by_party = $5 WHERE id = $1',
      [row.id, C[c.bank], reported, reported ? D(-c.age + Math.min(c.age - 1, 2)) : null, c.solved !== undefined ? (c.byCustomer ? 'customer' : 'company') : null]);
    await q(`INSERT INTO case_history(case_id, user_id, type, text, created_at) VALUES ($1,$2,'created','Case registered',$3)`, [row.id, U[c.by || 'ops'], TS(-c.age, 10)]);
    return row.id;
  }
  const hist = (id, ago, who, text, type = 'edit', mentions = [], h = 12) => q('INSERT INTO case_history(case_id, user_id, type, text, mentions, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [id, who ? U[who] : null, type, text, mentions, TS(-ago, h, Math.floor(rand() * 59))]);
  async function attach(id, label, file, ago, who = 'ops', lines = []) {
    const stored = `demo-${crypto.randomUUID()}.pdf`;
    const pdf = makePdf(label, [`File: ${file}`, ...lines]);
    fs.writeFileSync(path.join(DIR, stored), pdf);
    await q('INSERT INTO attachments(case_id, label, original_name, stored_name, mime, size, uploaded_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id, label, file, stored, 'application/pdf', pdf.length, U[who], TS(-ago, /Settlement|removal/.test(label) ? 17 : 15)]);
  }
  const allDocs = async (id, ago, solvedAgo, releasedAgo) => {
    await attach(id, 'Complaint / NCRP acknowledgement', 'ncrp-acknowledgement.pdf', ago);
    await attach(id, 'Police or court notice', 'police-notice.pdf', ago - 1);
    await attach(id, 'ID or KYC document', 'kyc-documents.pdf', ago - 2);
    if (solvedAgo !== undefined) await attach(id, 'Settlement / payment proof', 'settlement-proof.pdf', solvedAgo, 'legal');
    if (releasedAgo !== undefined) await attach(id, 'Lien or freeze removal letter', 'bank-removal-letter.pdf', releasedAgo, 'ops');
  };
  const fee = (id, status, amount, note, ago, by, extra = {}) => q(`INSERT INTO approvals(case_id, type, status, amount, payload, requested_by, requested_at, decided_by, decided_at, paid_date)
    VALUES ($1,'lawyer_fee',$2,$3,$4,$5,$6,$7,$8,$9)`, [id, status, amount, { note }, U[by], TS(-ago, 11), status === 'Pending' ? null : U['legal'], status === 'Pending' ? null : TS(-ago + 1, 12), extra.paidAgo !== undefined ? D(-extra.paidAgo) : null]);

  /* ================= STORY CASES: one for every stage of the workflow ================= */

  // 1. Just registered, no lawyer yet: appears in lawyers' "Available cases"
  const s1 = await addCase({ age: 1, bank: 'ganesh', officer: 'SI Anil Yadav', dispute: 48000, action: 'Debit freeze', status: 'Open', followUp: 3, platform: '1930 helpline', area: 'Andheri East', reported: false });
  await attach(s1, 'Complaint / NCRP acknowledgement', 'ncrp-ack-1930.pdf', 1);
  await hist(s1, 1, 'ops', 'Bank confirmed debit freeze on the account by phone. Waiting for the written letter.', 'note');

  // 2. Old, no lawyer, follow-up overdue, no documents: top of "Highest priority"
  const s2 = await addCase({ age: 42, bank: 'blueline', officer: 'Inspector Sunil Das', dispute: 150000, action: 'Lien', level: 'Layer 2', status: 'Open', followUp: -5, reported: false });
  await hist(s2, 30, 'ops', 'Called the IO twice, no response. Will visit the police station.', 'note');

  // 3. Assigned to Adv. Priya Nair, fee proposed by the lawyer and waiting for Legal's approval
  const s3 = await addCase({ age: 18, bank: 'omsai', officer: 'Inspector R. Kumar', dispute: 75000, action: 'Lien', status: 'Under legal', lawyer: 'priya', followUp: 1, level: 'Layer 1' });
  await attach(s3, 'Complaint / NCRP acknowledgement', 'ncrp-acknowledgement.pdf', 18);
  await attach(s3, 'Police or court notice', 'notice-sec-94.pdf', 16);
  await hist(s3, 15, 'ops', 'Lawyer set to Adv. Priya Nair');
  await hist(s3, 9, 'lawyer', 'Reply to notice submitted with KYC and invoice copies. Hearing fixed for tomorrow.', 'note');
  await fee(s3, 'Pending', 18000, 'Notice reply plus two appearances', 2, 'lawyer');
  await hist(s3, 2, 'lawyer', 'Fee proposed: ₹18,000', 'approval');

  // 4. Priya's case with an overdue follow-up and an @mention to Operations
  const s4 = await addCase({ age: 35, bank: 'kaveri', officer: 'ASI Lakshmi Iyer', dispute: 210000, action: 'Debit freeze', status: 'Under legal', lawyer: 'priya', followUp: -2, level: 'Layer 2' });
  await attach(s4, 'Complaint / NCRP acknowledgement', 'ncrp-acknowledgement.pdf', 35);
  await hist(s4, 30, 'ops', 'Lawyer set to Adv. Priya Nair');
  await q('INSERT INTO case_history(case_id, user_id, type, text, mentions, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [s4, U.lawyer, 'note', '@demo.ops please share the last 3 months bank statement for this account. The IO has asked for it.', [U.ops], TS(0, 9, 40)]);

  // 5 + 6. Two complaints on the same UTR (Layer 1 and Layer 2), linked as one incident
  const utr = '412398765432';
  const s5 = await addCase({ age: 27, bank: 'nirmal', officer: 'SI Rajesh Verma', dispute: 99000, utr, action: 'Lien', status: 'Under legal', lawyer: 'rakesh', followUp: 6, level: 'Layer 1', incident: 'INC-' + utr.slice(-6) });
  const s6 = await addCase({ age: 25, bank: 'nirmal', officer: 'SI Rajesh Verma', dispute: 60000, held: 60000, utr, action: 'Lien', status: 'Under legal', lawyer: 'rakesh', followUp: 6, level: 'Layer 2', incident: 'INC-' + utr.slice(-6), platform: 'Police station' });
  for (const id of [s5, s6]) { await attach(id, 'Complaint / NCRP acknowledgement', 'ncrp-acknowledgement.pdf', 24); await hist(id, 24, 'ops', `Linked to incident INC-${utr.slice(-6)}`); await hist(id, 23, 'ops', 'Lawyer set to Adv. Rakesh Mehta'); }

  // 7. Dispute payment above ₹50,000: waiting for CEO approval before it can be marked solved
  const s7 = await addCase({ age: 60, bank: 'patel', officer: 'SI Kavita Rathore', dispute: 110000, action: 'Lien', status: 'Under legal', lawyer: 'sandeep', followUp: 2, level: 'Layer 1' });
  await allDocs(s7, 60);
  await hist(s7, 55, 'ops', 'Lawyer set to Adv. Sandeep Kulkarni');
  await q(`INSERT INTO approvals(case_id, type, amount, payload, requested_by, requested_at) VALUES ($1,'dispute_payment',85000,$2,$3,$4)`,
    [s7, { costs: { resolvedDate: D(-1), lawyerFees: 15000, disputePaid: 85000, otherExp: 2500, otherExpNote: 'Notary and courier', settlementNote: 'Refund to complainant agreed with the IO' } }, U.ops, TS(-1, 17)]);
  await hist(s7, 1, 'ops', 'CEO approval requested for dispute payment of ₹85,000 (limit ₹50,000)', 'approval');

  // 8. Solved 24 days ago, lien still not removed: shows "Escalate" (rule is 15 days)
  const s8 = await addCase({ age: 80, bank: 'sunrise', officer: 'SI Meena Joshi', dispute: 120000, action: 'Lien', status: 'Solved', lawyer: 'rakesh', level: 'Layer 1',
    fees: 25000, paid: 60000, other: 3000, otherNote: 'Court filing', settlement: 'Partial refund to complainant; IO agreed to issue NOC', solved: 24, solvedBy: 'legal', release: 'Pending', releaseNote: 'NOC sent to bank, awaiting removal' });
  await allDocs(s8, 80, 23);
  await hist(s8, 70, 'ops', 'Lawyer set to Adv. Rakesh Mehta');
  await hist(s8, 24, 'legal', 'Case marked solved, total cost ₹88,000');
  await hist(s8, 22, 'ops', 'Bank status: Removal pending');
  await fee(s8, 'Paid', 25000, 'Full matter', 40, 'lawyer2', { paidAgo: 20 });

  // 9. Solved, then a change to the amounts was requested: waiting for approval
  const s9 = await addCase({ age: 50, bank: 'annapurna', officer: 'Inspector Mohd. Arif', dispute: 30000, action: 'Debit freeze', status: 'Solved', lawyer: 'priya', level: 'Layer 1',
    fees: 12000, paid: 30000, settlement: 'Full refund to complainant', solved: 6, solvedBy: 'ops', release: 'Pending' });
  await attach(s9, 'Complaint / NCRP acknowledgement', 'ncrp-acknowledgement.pdf', 50);
  await attach(s9, 'Settlement / payment proof', 'refund-utr-proof.pdf', 5);
  await hist(s9, 6, 'ops', 'Case marked solved, total cost ₹42,000');
  const s9old = { resolvedDate: D(-6), lawyerFees: 12000, disputePaid: 30000, otherExp: 0, otherExpNote: '', settlementNote: 'Full refund to complainant' };
  await q(`INSERT INTO approvals(case_id, type, amount, payload, reason, requested_by, requested_at) VALUES ($1,'cost_change',$2,$3,$4,$5,$6)`,
    [s9, 48000, { old: s9old, new: { ...s9old, lawyerFees: 18000 } }, 'Lawyer sent a revised invoice for an extra hearing', U.ops, TS(-1, 15)]);
  await hist(s9, 1, 'ops', 'Change to amounts requested: total ₹42,000 to ₹48,000. Reason: Lawyer sent a revised invoice for an extra hearing', 'approval');

  // 10. Fully closed: solved, proof attached, lien removed, fee paid, all documents, NOC email sent, client paid in USDT
  const s10 = await addCase({ age: 120, bank: 'ganesh', officer: 'SI Anil Yadav', dispute: 45000, action: 'Lien', status: 'Closed', lawyer: 'priya', level: 'Layer 1',
    fees: 21000, paid: 45000, other: 1500, otherNote: 'Notary', settlement: 'Full refund to complainant', solved: 70, solvedBy: 'legal', release: 'Removed', releasedAgo: 58, releaseNote: 'Bank confirmed by email' });
  await allDocs(s10, 120, 69, 58);
  await hist(s10, 110, 'ops', 'Lawyer set to Adv. Priya Nair');
  await hist(s10, 70, 'legal', 'Case marked solved, total cost ₹67,500');
  await hist(s10, 66, 'ops', 'Email sent to nodal.officer.hdfc@bank.example.com: Request to bank to remove lien / freeze', 'note');
  await hist(s10, 58, 'ops', 'Bank status: Lien / freeze removed, case closed');
  await fee(s10, 'Paid', 21000, 'Full matter', 100, 'lawyer', { paidAgo: 65 });
  await q(`INSERT INTO email_log(case_id, to_addrs, subject, status, sent_by, created_at) VALUES ($1,$2,$3,'sent',$4,$5)`, [s10, 'nodal.officer.hdfc@bank.example.com', 'Request to bank to remove lien / freeze: Case ' + (await one('SELECT case_no FROM cases WHERE id=$1', [s10])).case_no, U.ops, TS(-66, 11)]);

  // 11. Closed with nothing to remove (bank never marked the account)
  const s11 = await addCase({ age: 95, bank: 'omsai', officer: 'Inspector R. Kumar', dispute: 15000, action: 'Not marked yet', status: 'Closed', lawyer: 'farah', level: 'Layer 3',
    fees: 8000, settlement: 'Complaint withdrawn by complainant', solved: 65, solvedBy: 'legal', release: 'NA' });
  await attach(s11, 'Complaint / NCRP acknowledgement', 'ncrp-acknowledgement.pdf', 95);
  await attach(s11, 'Settlement / payment proof', 'withdrawal-letter.pdf', 64, 'legal');
  await hist(s11, 65, 'legal', 'Case marked solved, total cost ₹8,000');
  await hist(s11, 63, 'ops', 'Bank status: Nothing to remove, case closed');

  // 12. The customer settled with the complainant themselves: solved by customer, no legal fees, lien removal pending
  const s12 = await addCase({ age: 34, bank: 'zenith', officer: 'SI Rajesh Verma', dispute: 64000, action: 'Debit freeze', status: 'Solved', level: 'Layer 1', reported: true,
    fees: 0, paid: 0, other: 0, settlement: 'Customer refunded the complainant directly and shared the refund UTR', solved: 3, solvedBy: 'ops', byCustomer: true, release: 'Pending', releaseNote: 'NOC requested from the IO' });
  await attach(s12, 'Complaint / NCRP acknowledgement', 'ncrp-acknowledgement.pdf', 34);
  await attach(s12, 'Settlement / payment proof', 'customer-refund-proof.pdf', 2);
  await hist(s12, 30, 'ops', 'Reported to customer: Yes');
  await hist(s12, 3, 'ops', 'Case marked solved by the customer, no legal fees, total cost ₹0');

  /* ================= BACKGROUND CASES: six months of history for charts and reports ================= */
  const bgBanks = ['ganesh', 'omsai', 'kaveri', 'nirmal', 'blueline', 'patel', 'sunrise', 'annapurna', 'ganesh', 'kaveri'];
  const lawyersAll = ['priya', 'rakesh', 'sandeep', 'farah'];
  for (let i = 0; i < 26; i++) {
    const age = 8 + Math.floor(rand() * 172);
    const amt = pick([9500, 12500, 18000, 25000, 32000, 48000, 64000, 75000, 99000, 125000, 180000]);
    const action = pick(['Lien', 'Lien', 'Debit freeze', 'Debit freeze', 'Not marked yet']);
    const b = bgBanks[i % bgBanks.length];
    let status = age > 110 ? pick(['Closed', 'Closed', 'Closed', 'Solved']) : age > 50 ? pick(['Closed', 'Solved', 'Under legal', 'Under legal']) : pick(['Open', 'Under legal', 'Under legal']);
    const lawyer = status === 'Open' && rand() < 0.6 ? null : pick(lawyersAll);
    if (!lawyer && status !== 'Open') status = 'Open';
    const solved = status === 'Solved' || status === 'Closed';
    const solvedAgo = solved ? Math.max(1, Math.floor(age * (0.2 + rand() * 0.4))) : undefined;
    const c = { age, bank: b, dispute: amt, action, status, lawyer, level: pick(['Layer 1', 'Layer 1', 'Layer 2', 'Layer 3']), platform: pick(['NCRP (cybercrime.gov.in)', 'NCRP (cybercrime.gov.in)', '1930 helpline', 'Police station', 'Bank complaint']),
      followUp: solved ? null : Math.floor(rand() * 24) - 4 };
    const byCustomer = solved && rand() < 0.22;
    if (solved) Object.assign(c, { byCustomer, fees: byCustomer ? 0 : pick([7500, 10000, 15000, 21000]), paid: Math.round(amt * pick([0, 0.5, 1]) / 100) * 100, solved: solvedAgo, solvedBy: pick(['ops', 'legal']), settlement: pick(['Refund to complainant', 'Settled with complainant', 'Complaint withdrawn']),
      release: status === 'Closed' ? (action === 'Not marked yet' ? 'NA' : 'Removed') : (action === 'Not marked yet' ? 'NA' : 'Pending'), releasedAgo: status === 'Closed' && action !== 'Not marked yet' ? Math.max(0, solvedAgo - 5 - Math.floor(rand() * 15)) : undefined });
    if (c.release === 'NA' && status === 'Solved') c.status = 'Closed';
    const id = await addCase(c);
    await attach(id, 'Complaint / NCRP acknowledgement', 'ncrp-acknowledgement.pdf', age);
    if (lawyer) await hist(id, Math.max(1, age - 3), 'ops', `Lawyer set to ${(await one('SELECT name FROM lawyers WHERE id=$1', [L[lawyer]])).name}`);
    if (solved) { await attach(id, 'Settlement / payment proof', 'settlement-proof.pdf', solvedAgo, 'legal'); await hist(id, solvedAgo, c.solvedBy, `${byCustomer ? 'Case marked solved by the customer, no legal fees' : 'Case marked solved'}, total cost ₹${(c.fees + c.paid).toLocaleString('en-IN')}`); }
    if (c.releasedAgo !== undefined) { await attach(id, 'Lien or freeze removal letter', 'bank-removal-letter.pdf', c.releasedAgo); await hist(id, c.releasedAgo, 'ops', 'Bank status: Lien / freeze removed, case closed'); }
    if (solved && c.fees && rand() < 0.5) await fee(id, 'Paid', c.fees, 'Full matter', solvedAgo + 10, 'legal', { paidAgo: Math.max(0, solvedAgo - 3) });
  }

  /* ---------- recoveries from clients (USDT, cash AED, bank transfer) ---------- */
  const rec = async (cust, caseId, ago, mode, currency, amount, rate, reference, note = '') =>
    q(`INSERT INTO recoveries(customer_name, case_id, date, mode, currency, amount, rate, inr_value, reference, note, created_by, created_at, customer_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [bankMeta[cust].customer, caseId, D(-ago), mode, currency, amount, rate, Math.round(amount * rate * 100) / 100, reference, note, U.ops, TS(-ago, 14), C[cust]]);
  await rec('ganesh', s10, 50, 'USDT', 'USDT', 500, 88.6, '0x7a3f' + digits(10) + 'c9e1', 'Received on TRC20');
  await rec('ganesh', s10, 30, 'Cash (INR)', 'INR', 15000, 1, 'RCPT-1042');
  await rec('sunrise', s8, 15, 'Cash (AED)', 'AED', 1500, 24.15, 'RCPT-1077', 'Collected at Dubai office');
  await rec('omsai', s11, 60, 'Bank transfer', 'INR', 8000, 1, 'UTR ' + digits(12));
  await rec('kaveri', null, 20, 'USDT', 'USDT', 250, 88.4, '0x91bd' + digits(10) + '04aa');

  /* ---------- payment promises: one kept, one missed, one due soon ---------- */
  const promise = (cust, ago, amount, status, note) => q('INSERT INTO promises(customer_name, date, amount, note, status, created_by, created_at, customer_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [bankMeta[cust].customer, D(-ago), amount, note, status, U.ops, TS(-ago - 10, 12), C[cust]]);
  await promise('ganesh', 32, 15000, 'Kept', 'Cash at Mumbai office');
  await promise('sunrise', 3, 50000, 'Due', 'Will pay in USDT after month end');
  await promise('annapurna', -3, 20000, 'Due', 'Bank transfer');
  await promise('patel', -8, 35000, 'Due', 'Cash AED');

  /* ---------- saved views for the Operations demo login ---------- */
  for (const [name, query] of [['Escalate now', 'quick=esc'], ['No lawyer yet', 'quick=nolaw'], ['HDFC Bank', 'bank=HDFC+Bank']])
    await q('INSERT INTO saved_views(user_id, name, query) VALUES ($1,$2,$3)', [U.ops, name, query]);

  /* ---------- customer portal: two customer logins, shared documents, messages, a settled claim and a reported payment ---------- */
  U.customer = (await one(`INSERT INTO users(name, username, password_hash, role, customer_id, email) VALUES ('Mahesh Patil', 'demo.customer', $1, 'customer', $2, 'demo.customer@example.com') RETURNING id`, [hash, C.ganesh])).id;
  U.customer2 = (await one(`INSERT INTO users(name, username, password_hash, role, customer_id, email) VALUES ('Kiran Reddy', 'demo.customer2', $1, 'customer', $2, 'demo.customer2@example.com') RETURNING id`, [hash, C.sunrise])).id;
  // Standard papers on cases already reported to the customer are shared with them; internal files (invoices, KYC we hold) are not.
  await q(`UPDATE attachments a SET shared_with_customer = true FROM cases c WHERE c.id = a.case_id AND c.reported_to_customer
    AND a.label IN ('Complaint / NCRP acknowledgement', 'Police or court notice', 'Lien or freeze removal letter')`);
  await q(`UPDATE cases SET customer_seen_at = reported_at + interval '1 day 3 hours' WHERE reported_to_customer AND customer_id = ANY($1) AND reported_at < current_date - 3`, [[C.ganesh, C.sunrise]]);
  const msg = (cust, caseId, ago, who, text, kind = 'message', extra = {}) => q(`INSERT INTO case_messages(customer_id, case_id, user_id, from_customer, kind, text, amount, mode, reference, paid_on, read_at, created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [C[cust], caseId, U[who], who.startsWith('customer'), kind, text, extra.amount ?? null, extra.mode || '', extra.reference || '', extra.paidOn || null,
      extra.unread ? null : TS(-ago, 18), TS(-ago, extra.h ?? 11)]);
  const openOf = async cust => (await one(`SELECT id FROM cases WHERE customer_id = $1 AND status IN ('Open','Under legal') AND reported_to_customer ORDER BY case_date DESC LIMIT 1`, [C[cust]]))?.id;

  const g = await openOf('ganesh');
  if (g) {
    await msg('ganesh', g, 6, 'ops', 'Hello Mahesh, the bank has put a hold on your HDFC account after this complaint. Please share the invoice for this transaction and the sender’s KYC, if you have it.');
    await hist(g, 6, 'ops', 'Message to customer: please share the invoice and sender KYC', 'note');
    await msg('ganesh', g, 5, 'customer', 'Uploading the invoice now. The payment was for mobile recharge stock. I don’t have the sender’s KYC, only his phone number.', 'message', { h: 16 });
    await attach(g, 'Other', 'invoice-recharge-stock.pdf', 5, 'customer', ['Invoice for recharge stock']);
    await hist(g, 5, 'customer', 'Customer message: Uploading the invoice now. The payment was for mobile recharge stock.', 'customer');
    await msg('ganesh', g, 1, 'legal', 'Thanks, the invoice helps. Our lawyer has spoken to the IO and we expect the NOC this week. Nothing more needed from you for now.', 'message', { unread: true, h: 15 });
    await hist(g, 1, 'legal', 'Message to customer: lawyer has spoken to the IO, NOC expected this week', 'note');
  }
  const sr = await openOf('sunrise') || (await one(`UPDATE cases SET reported_to_customer = true, reported_at = case_date + 1 WHERE id = (SELECT id FROM cases WHERE customer_id = $1 AND status IN ('Open','Under legal') ORDER BY case_date DESC LIMIT 1) RETURNING id`, [C.sunrise]))?.id;
  if (sr) {
    await msg('sunrise', sr, 1, 'customer2', 'We have refunded the full amount to the complainant directly and the complainant has informed the IO. Refund proof is uploaded. Please close this with the bank.', 'settled', { unread: true, h: 12 });
    await attach(sr, 'Settlement / payment proof', 'refund-to-complainant.pdf', 1, 'customer2', ['Refund UTR to complainant']);
    await hist(sr, 1, 'customer2', 'Customer says they have settled the case: refunded the full amount to the complainant directly', 'customer');
  }
  await msg('ganesh', null, 2, 'customer', 'Second instalment towards the HDFC lien costs.', 'payment', { amount: 300, mode: 'USDT', reference: '0x5c2e' + digits(10) + '7d10', paidOn: D(-2), unread: true, h: 13 });
});

/* ---------- v5: customer alerts, inbox emails, a bank hold list check ---------- */
const one1 = async (sql, p) => (await pool.query(sql, p)).rows[0];
const all = async (sql, p) => (await pool.query(sql, p)).rows;
const cid = async name => (await one1('SELECT id FROM customers WHERE name = $1', [name])).id;
const ganesh = await cid('Shree Ganesh Traders');
const opsId = (await one1(`SELECT id FROM users WHERE username = 'demo.ops'`)).id;
await pool.query(`UPDATE customers SET notify_whatsapp = true, whatsapp = '+91 98200 41234' WHERE id = $1`, [ganesh]);
// Alerts already sent: one for each case reported in the last six weeks, plus the recent reply, solves and removals.
for (const c of await all(`SELECT c.id, c.customer_id, c.reported_at, cu.email, cu.notify_whatsapp, cu.whatsapp FROM cases c JOIN customers cu ON cu.id = c.customer_id
    WHERE c.reported_to_customer AND c.reported_at >= current_date - 42 ORDER BY c.reported_at`)) {
  const logins = (await all(`SELECT email FROM users WHERE role = 'customer' AND customer_id = $1`, [c.customer_id])).map(x => x.email);
  const to = [c.email, ...logins].filter(Boolean).join(', ');
  const at = `${c.reported_at} 11:${String(c.id % 50 + 5).padStart(2, '0')}:00+05:30`;
  if (to) await pool.query(`INSERT INTO notify_log(customer_id, case_id, event, channel, to_addr, status, dedupe, created_at) VALUES ($1,$2,'reported','email',$3,'sent',$4,$5)`, [c.customer_id, c.id, to, `reported:${c.id}`, at]);
  if (c.notify_whatsapp) await pool.query(`INSERT INTO notify_log(customer_id, case_id, event, channel, to_addr, status, dedupe, created_at) VALUES ($1,$2,'reported','whatsapp','+919820041234','sent',$3,$4)`, [c.customer_id, c.id, `reported:${c.id}`, at]);
}
for (const c of await all(`SELECT c.id, c.customer_id, c.resolved_date, c.release_date, c.bank_release, cu.email FROM cases c JOIN customers cu ON cu.id = c.customer_id
    WHERE c.reported_to_customer AND c.resolved_date >= current_date - 30 AND cu.email <> ''`)) {
  await pool.query(`INSERT INTO notify_log(customer_id, case_id, event, channel, to_addr, status, dedupe, created_at) VALUES ($1,$2,'solved','email',$3,'sent',$4,$5)`, [c.customer_id, c.id, c.email, `solved:${c.id}`, `${c.resolved_date} 17:20:00+05:30`]);
  if (c.bank_release === 'Removed' && c.release_date) await pool.query(`INSERT INTO notify_log(customer_id, case_id, event, channel, to_addr, status, dedupe, created_at) VALUES ($1,$2,'released','email',$3,'sent',$4,$5)`, [c.customer_id, c.id, c.email, `released:${c.id}`, `${c.release_date} 16:05:00+05:30`]);
}
const replied = await one1(`SELECT case_id FROM case_messages WHERE customer_id = $1 AND NOT from_customer AND read_at IS NULL LIMIT 1`, [ganesh]);
if (replied) {
  await pool.query(`INSERT INTO notify_log(customer_id, case_id, event, channel, to_addr, status, dedupe, created_at) VALUES ($1,$2,'reply','email','accounts@ganesh.example.com, demo.customer@example.com','sent',$3,$4)`, [ganesh, replied.case_id, `reply:${replied.case_id}:x`, TS(-1, 15, 1)]);
  await pool.query(`INSERT INTO notify_log(customer_id, case_id, event, channel, to_addr, status, error, dedupe, created_at) VALUES ($1,$2,'reply','whatsapp','+919820041234','failed','WhatsApp API 400: template case_update not approved yet',$3,$4)`, [ganesh, replied.case_id, `reply:${replied.case_id}:x`, TS(-1, 15, 1)]);
}

// Email setup: one mailbox (switched off, since the demo has no real mail server) and the rules that decide which emails are read.
const mbx = await one1(`INSERT INTO mailboxes(name, host, port, tls, username, password_enc, folder, poll_minutes, only_rules, mark_read, backfill_days, active)
  VALUES ('NOC mailbox', 'imap.zoho.in', 993, true, 'noc@trexo.example', $1, 'INBOX', 5, true, false, 3, false) RETURNING id`, [seal('demo-only')]);
const adminId = (await one1(`SELECT id FROM users WHERE username = 'demo.admin'`)).id;
await pool.query(`INSERT INTO mail_rules(name, mailbox_id, from_list, subject_list, body_list, kind, platform, labels, priority, created_by, auto_others) VALUES
  ('Police notices (NCRP, BNSS)', NULL, $1, $2, '{}', 'auto', '', $3, 10, $7, true),
  ('Bank lien and freeze emails', NULL, $4, $5, '{}', 'lien', 'Bank complaint', $6, 20, $7, false)`,
  [['cyberpolice.example.gov.in', 'police.example.gov.in', 'police.example.in'], ['Notice', 'NCRP', 'Ack', 'Reminder', 'intimation'],
   { caseNo: ['Acknowledgement No', 'Ack No'], caseDate: ['Complaint date'], disputeAmount: ['Fraud amount'], txnAmount: ['Transaction amount'], utr: ['UTR No'], accountNumber: ['Beneficiary Account No', 'Account number'] },
   ['axisbank.example.com', 'hdfcbank.example.com', 'sbi.example.co.in'], ['Lien marked', 'Debit freeze', 'Hold marked'],
   { caseNo: ['Complaint No'], utr: ['UTR'], frozenAmount: ['lien of', 'freeze of'], disputeAmount: ['lien of', 'freeze of'], accountNumber: ['account no.', 'A/c no.'] }, adminId]);
clearRuleCache();

// Inbox: emails from the shared mailbox.
const acct = async bank => one1(`SELECT b.account_number, b.ifsc, cu.name FROM bank_accounts b JOIN customers cu ON cu.id = b.customer_id WHERE b.bank_name = $1 LIMIT 1`, [bank]);
const sbi = await acct('State Bank of India'), axis = await acct('Axis Bank');
const remind = await one1(`SELECT c.case_no, c.utr, c.officer_name, c.officer_email, c.police_station, c.city FROM cases c WHERE c.status = 'Under legal' AND c.utr <> '' AND c.officer_email <> '' ORDER BY c.case_date LIMIT 1`);
const pdfFile = (name, title, lines) => ({ filename: name, contentType: 'application/pdf', content: makePdf(title, lines) });
const at = (n, h, m = 0) => new Date(TS(n, h, m));
const mails = [
  { messageId: '<demo-1@cyberpolice.example.gov.in>', fromAddr: 'rohan.deshmukh@cyberpolice.example.gov.in', fromName: 'PSI Rohan Deshmukh', date: at(0, 9, 40),
    subject: `Notice u/s 94 BNSS - NCRP Ack No 31620455100071 - A/c ${sbi.account_number}`,
    text: `To the Nodal Officer,

A complaint has been registered on NCRP (cybercrime.gov.in) against the account below.

Acknowledgement No: 31620455100071
Complaint date: ${D(-2).split('-').reverse().join('-')}
Fraud amount: Rs. 36,000
Transaction amount: Rs. 36,000
UTR No: 609214837765
Transaction date: ${D(-4).split('-').reverse().join('-')}
Beneficiary Account No: ${sbi.account_number}, IFSC ${sbi.ifsc}
Layer 1

A debit freeze has been marked for Rs. 36,000. Submit KYC, account statement and the transaction trail within 3 days.

PSI Rohan Deshmukh
Cyber Police Station, Nashik, Maharashtra
Mobile: +91 94220 18833
`,
    attachments: [pdfFile('notice-31620455100071.pdf', 'Notice under Section 94 BNSS', ['Ack No 31620455100071', `Account ${sbi.account_number}`, 'Amount Rs. 36,000', 'Cyber Police Station, Nashik'])] },
  { messageId: '<demo-2@axisbank.example.com>', fromAddr: 'nodal.cyber@axisbank.example.com', fromName: 'Axis Bank Nodal Cell', date: at(0, 7, 15),
    subject: 'Lien marked on your account - Complaint No 31620377000418',
    text: `Dear Customer,

As per instructions received from the Cyber Crime Cell, Bengaluru, Karnataka through NCRP, a lien of INR 41,500 has been marked on account no. XXXXXXXXX${axis.account_number.slice(-6)} on ${D(-1).split('-').reverse().join('-')}.

Complaint No: 31620377000418
UTR: 433017729981

Please contact the investigating officer to get the lien removed.

Regards,
Axis Bank Nodal Cell
` },
  ...(remind ? [{ messageId: '<demo-3@cyberpolice.example.gov.in>', fromAddr: remind.officer_email, fromName: remind.officer_name, date: at(-1, 16, 5),
    subject: `Reminder: reply pending - UTR ${remind.utr}`,
    text: `Sir/Madam,

This is a reminder that the documents requested for UTR No: ${remind.utr} (Ack No ${remind.case_no}) are still pending. Please submit them by tomorrow, failing which further action will be taken.

${remind.officer_name}
${remind.police_station || 'Cyber Police Station'}
` }] : []),
  { messageId: '<demo-4@cybercell.example.gov.in>', fromAddr: 'cybercell.jaipur@police.example.gov.in', fromName: 'Cyber Cell Jaipur', date: at(-1, 11, 30),
    subject: 'Debit freeze intimation - Ack 31620290400033',
    text: `This office has marked a debit freeze of Rs. 18,750 on account number 60123456789012 (IFSC KKBK0004321) in connection with NCRP Acknowledgement No: 31620290400033 dated ${D(-3).split('-').reverse().join('-')}.
UTR: 331245678810
Inspector Meena Sharma, Cyber Police Station, Jaipur, Rajasthan
Phone: 94140 22311
` },
  { messageId: '<demo-5@npci.example.org>', fromAddr: 'circulars@npci.example.org', fromName: 'NPCI Circulars', date: at(-2, 10, 0),
    subject: 'Circular: Fraud awareness week, 15 to 21 December', text: 'Dear member,\n\nNPCI will run a fraud awareness week from 15 to 21 December. Please share the attached material with your customers.\n\nRegards' },
  { messageId: '<demo-6@cyberpolice.example.gov.in>', fromAddr: 'ps.cyber.thane@police.example.gov.in', fromName: 'Cyber Police Thane', date: at(-4, 12, 0),
    subject: 'Weekly coordination meeting', text: 'All nodal officers are requested to join the weekly coordination call on Friday at 11 am.' }
];
const inboxIds = [];
for (const m of mails) inboxIds.push(await ingest(m, 'demo', { mailboxId: mbx.id }));
await pool.query(`UPDATE inbox_items SET status = 'ignored', note = 'Meeting invite, not a case', handled_by = $2, handled_at = $3 WHERE id = $1`, [inboxIds[inboxIds.length - 1], opsId, TS(-4, 12, 30)]);
// The Axis Bank lien email has been mapped and checked by Operations, and is waiting for Legal to approve.
{
  const it = await one1('SELECT * FROM inbox_items WHERE id = $1', [inboxIds[1]]);
  if (it?.bank_account_id) {
    const { accountNumber, ifsc, _fromKeywords, ...x } = it.extracted;
    const claim = Object.fromEntries(Object.entries({ ...x, accountAction: 'Lien', actionDate: D(-1), caseDate: D(-1), level: 'Layer 1', state: 'Karnataka', city: 'Bengaluru' }).filter(([, v]) => v));
    await pool.query(`UPDATE inbox_items SET status = 'pending', claim = $2, claim_action = 'create', claim_customer_id = $3, claim_bank_account_id = $4, submitted_by = $5, submitted_at = $6 WHERE id = $1`,
      [it.id, claim, it.customer_id, it.bank_account_id, opsId, TS(0, 10, 20)]);
  }
}

// A bank hold list check: SBI's list compared with our cases, covering every kind of result.
const sbiCases = await all(`SELECT c.case_no, c.utr, c.status, c.account_action, c.frozen_amount, c.bank_release FROM cases c JOIN bank_accounts b ON b.id = c.bank_account_id WHERE b.bank_name = 'State Bank of India' ORDER BY c.frozen_amount DESC, c.id`);
const fmt = d => d.split('-').reverse().join('-');
const lines = ['State Bank of India - Cyber Lien / Debit Freeze Register,,,,,', `As on ${fmt(D(0))},,,,,`, 'A/c No.,Amount on Hold,Type of Hold,Date of Marking,NCRP Ack No,UTR No'];
const openMarked = sbiCases.filter(c => ['Open', 'Under legal'].includes(c.status) && c.account_action !== 'Not marked yet');
openMarked.forEach((c, k) => {
  if (k === openMarked.length - 1) return;                             // left off the list: "the bank list doesn't show it"
  const amt = k === 0 ? Number(c.frozen_amount) - 10000 : Number(c.frozen_amount);   // first one: amount differs
  lines.push(`${sbi.account_number},${amt},${c.account_action},${fmt(D(-20 - k))},${c.case_no},${c.utr}`);
});
sbiCases.filter(c => ['Open', 'Under legal'].includes(c.status) && c.account_action === 'Not marked yet').forEach(c => lines.push(`${sbi.account_number},52000,Lien,${fmt(D(-6))},${c.case_no},${c.utr}`));
sbiCases.filter(c => c.status === 'Closed').slice(0, 1).forEach(c => lines.push(`${sbi.account_number},${Number(c.frozen_amount)},Lien,${fmt(D(-70))},${c.case_no},${c.utr}`));
lines.push(`${sbi.account_number},72000,Debit Freeze,${fmt(D(-3))},31620188800091,`);
lines.push(`30011223344,15500,Lien,${fmt(D(-9))},31619900002210,`);
const result = await reconcile('State Bank of India', parseCSV(lines.join('\n')));
const counts = result.rows.reduce((a, x) => ({ ...a, [x.category]: (a[x.category] || 0) + 1 }), {});
const run = await one1(`INSERT INTO recon_runs(bank_name, file_name, as_of, columns, counts, uploaded_by, created_at) VALUES ('State Bank of India', 'SBI-cyber-lien-register.xlsx', $1, $2, $3, $4, $5) RETURNING id`, [D(0), result.columns, counts, opsId, TS(0, 9, 5)]);
for (const x of result.rows) await pool.query(`INSERT INTO recon_rows(run_id, row_no, account_number, amount, marked_on, ref, utr, hold_type, category, bank_account_id, case_id, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
  [run.id, x.row_no, x.account_number, x.amount, x.marked_on, x.ref, x.utr, x.hold_type, x.category, x.bank_account_id || null, x.case_id || null, x.note]);
await pool.query(`UPDATE recon_rows SET resolved = true, resolved_note = 'Not our account, the bank has been told', resolved_by = $2, resolved_at = $3 WHERE run_id = $1 AND category = 'unknown_account'`, [run.id, opsId, TS(0, 9, 40)]);

const { rows: [s] } = await pool.query(`SELECT (SELECT count(*) FROM cases)::int AS cases, (SELECT count(*) FROM attachments)::int AS files, (SELECT count(*) FROM approvals WHERE status='Pending')::int AS pending`);
console.log(`\nDemo ready: ${s.cases} cases, ${s.files} documents, ${s.pending} approvals waiting, ${inboxIds.filter(Boolean).length - 1} emails in the inbox, one SBI hold list check.\n`);
console.log('Demo logins (password for all: ' + PASS + ')');
console.table([['demo.admin', 'Admin', 'Aisha Khan'], ['demo.ops', 'Operations', 'Rahul Verma'], ['demo.legal', 'Legal', 'Neha Iyer'], ['demo.ceo', 'CEO', 'Vikram Shah'],
  ['demo.lawyer', 'Lawyer', 'Adv. Priya Nair'], ['demo.lawyer2', 'Lawyer', 'Adv. Rakesh Mehta'],
  ['demo.customer', 'Customer', 'Mahesh Patil, Shree Ganesh Traders'], ['demo.customer2', 'Customer', 'Kiran Reddy, Sunrise Payments Hub']].map(([username, role, name]) => ({ username, role, name })));
await pool.end();
