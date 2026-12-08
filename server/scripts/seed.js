import 'dotenv/config';
import { pool, tx } from '../src/db.js';
import { hashPassword } from '../src/auth.js';

const demo = process.argv.includes('--demo');
const { ADMIN_NAME = 'Admin', ADMIN_USERNAME = 'admin', ADMIN_PASSWORD } = process.env;
if (!ADMIN_PASSWORD || ADMIN_PASSWORD.length < 8) { console.error('Set ADMIN_PASSWORD (8+ characters) in .env first.'); process.exit(1); }

await tx(async db => {
  const { rows } = await db.query('SELECT id FROM users WHERE lower(username) = lower($1)', [ADMIN_USERNAME]);
  if (rows.length) console.log(`Admin "${ADMIN_USERNAME}" already exists.`);
  else { await db.query(`INSERT INTO users(name, username, password_hash, role) VALUES ($1,$2,$3,'admin')`, [ADMIN_NAME, ADMIN_USERNAME.toLowerCase(), await hashPassword(ADMIN_PASSWORD)]); console.log(`Created admin "${ADMIN_USERNAME}".`); }
  if (!demo) return;

  const { rows: [{ n }] } = await db.query('SELECT count(*)::int AS n FROM cases');
  if (n) { console.log('Cases already exist; demo data skipped.'); return; }
  const admin = (await db.query('SELECT id FROM users WHERE lower(username) = lower($1)', [ADMIN_USERNAME])).rows[0].id;
  const banks = [['Shree Ganesh Traders', 'HDFC Bank', '50100234567812', 'HDFC0001234', 'Andheri East', 'hdfc'], ['Om Sai Enterprises', 'ICICI Bank', '123405006789', 'ICIC0000456', 'Whitefield', 'icici'], ['Kaveri Agencies', 'State Bank of India', '39876543210', 'SBIN0004321', 'T Nagar', 'sbi'], ['Nirmal Retail Pvt Ltd', 'Axis Bank', '920020045678123', 'UTIB0000789', 'Navrangpura', 'axis'], ['BlueLine Distributors', 'Kotak Mahindra Bank', '4612345678', 'KKBK0000654', 'Salt Lake', 'kotak'], ['Patel Mobile Point', 'AU Small Finance Bank', '2201234567891234', 'AUBL0002201', 'Malviya Nagar', 'aubank']];
  const bankIds = [];
  for (const [c, b, a, i, br, k] of banks) {
    const id = (await db.query('INSERT INTO bank_accounts(customer_name, bank_name, account_number, ifsc, branch) VALUES ($1,$2,$3,$4,$5) RETURNING id', [c, b, a, i, br])).rows[0].id;
    bankIds.push(id);
    for (const [t, p] of [['Nodal officer', 'nodal'], ['Grievance cell', 'grievance'], ['Escalation', 'escalation']]) await db.query('INSERT INTO bank_emails(bank_account_id, email, tag) VALUES ($1,$2,$3)', [id, `${p}.${k}@example.com`, t]);
  }
  const lawyerIds = [];
  for (const [nm, firm] of [['Adv. Rakesh Mehta', 'Mehta & Associates'], ['Adv. Priya Nair', ''], ['Adv. Sandeep Kulkarni', 'Kulkarni Legal']]) lawyerIds.push((await db.query('INSERT INTO lawyers(name, firm, phone, email) VALUES ($1,$2,$3,$4) RETURNING id', [nm, firm, '+91 90000 00100', nm.split(' ').pop().toLowerCase() + '@example.com'])).rows[0].id);
  const places = [['Maharashtra', 'Mumbai'], ['Karnataka', 'Bengaluru'], ['Telangana', 'Hyderabad'], ['Gujarat', 'Ahmedabad'], ['Delhi', 'New Delhi'], ['Jharkhand', 'Jamtara']];
  const rnd = a => a[Math.floor(Math.random() * a.length)];
  for (let i = 0; i < 24; i++) {
    const age = Math.floor(Math.random() * 170) + 3;
    const d = new Date(Date.now() - age * 86400000).toISOString().slice(0, 10);
    const amt = rnd([12500, 25000, 48000, 75000, 150000, 325000]);
    const [st, city] = rnd(places);
    const status = age > 100 ? rnd(['Closed', 'Solved', 'Under legal']) : age > 40 ? rnd(['Under legal', 'Open', 'Solved']) : rnd(['Open', 'Open', 'Under legal']);
    const solved = status === 'Solved' || status === 'Closed';
    const lawyer = status === 'Open' && Math.random() < 0.6 ? null : rnd(lawyerIds);
    const action = rnd(['Lien', 'Debit freeze', 'Lien']);
    const resolved = solved ? new Date(Date.now() - Math.floor(age / 3) * 86400000).toISOString().slice(0, 10) : null;
    const fees = solved ? rnd([10000, 15000, 25000]) : 0;
    const { rows: [c] } = await db.query(`INSERT INTO cases(case_no, case_date, platform, state, city, bank_account_id, utr, txn_date, txn_amount, dispute_amount, account_action, frozen_amount, action_date,
        officer_name, officer_phone, officer_email, level, status, lawyer_id, next_follow_up, lawyer_fees, dispute_paid, resolved_date, solved_at, bank_release, release_date, settlement_note, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28) RETURNING id`,
      ['31' + String(Math.floor(Math.random() * 1e12)).padStart(12, '0'), d, rnd(['NCRP (cybercrime.gov.in)', '1930 helpline', 'Police station']), st, city, rnd(bankIds), String(Math.floor(Math.random() * 1e12)).padStart(12, '4'), d, amt, amt, action, amt, d,
        rnd(['SI Anil Yadav', 'Inspector R. Kumar', 'SI Meena Joshi']), '+91 90000 00200', 'cyber.cell@example.in', rnd(['Layer 1', 'Layer 2', 'Layer 3']), status, lawyer,
        solved ? null : new Date(Date.now() + (Math.floor(Math.random() * 20) - 5) * 86400000).toISOString().slice(0, 10), fees, solved ? Math.round(amt / 2) : 0, resolved, resolved,
        solved ? (status === 'Closed' ? 'Removed' : 'Pending') : null, status === 'Closed' ? resolved : null, solved ? 'Refund paid to complainant' : '', admin]);
    await db.query(`INSERT INTO case_history(case_id, user_id, type, text, created_at) VALUES ($1,$2,'created','Case registered',$3)`, [c.id, admin, d]);
  }
  console.log('Demo data added: 6 bank accounts, 3 lawyers, 24 cases.');
});
await pool.end();
