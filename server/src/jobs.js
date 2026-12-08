import { query } from './db.js';
import { getSettings, isEscalated, today } from './util.js';
import { sendMail, emailEnabled } from './mailer.js';
import { emit } from './webhooks.js';
import { runPromiseReminders } from './notify.js';
import { pollInbox, imapReady, pollMailbox } from './inbox.js';

const APP = () => process.env.APP_URL || 'http://localhost:5173';

// Ensures a job runs once per period even if several server processes are running.
async function claim(job, hours) {
  const { rows } = await query(`INSERT INTO job_runs(job, last_run) VALUES ($1, now())
    ON CONFLICT (job) DO UPDATE SET last_run = now() WHERE job_runs.last_run < now() - ($2 || ' hours')::interval RETURNING job`, [job, String(hours)]);
  return rows.length > 0;
}

/** Daily summary emails: lawyers get their follow-ups; staff also get escalations and approvals waiting for them. */
export async function runDigest({ force = false } = {}) {
  const s = await getSettings();
  if ((!s.digestEnabled && !force) || !emailEnabled()) return { sent: 0, skipped: !emailEnabled() ? 'Email is not set up.' : 'Daily summary is switched off.' };
  const users = (await query(`SELECT id, name, role, email, lawyer_id FROM users WHERE active AND email <> '' AND role <> 'customer'`)).rows;
  const cases = (await query(`SELECT c.id, c.case_no, c.status, c.lawyer_id, c.next_follow_up, c.bank_release, c.resolved_date, b.bank_name
    FROM cases c JOIN bank_accounts b ON b.id = c.bank_account_id`)).rows;
  const pending = (await query(`SELECT a.type, a.amount, a.requested_by, c.case_no FROM approvals a JOIN cases c ON c.id = a.case_id WHERE a.status = 'Pending'`)).rows;
  const open = c => c.status === 'Open' || c.status === 'Under legal';
  const t = today();
  const esc = cases.filter(c => isEscalated(c, s));
  let sent = 0;
  for (const u of users) {
    const lines = [];
    const mine = u.role === 'lawyer' ? cases.filter(c => c.lawyer_id === u.lawyer_id) : cases;
    const due = mine.filter(c => open(c) && c.next_follow_up && c.next_follow_up <= t);
    if (due.length) lines.push(`Follow-ups due or overdue (${due.length}):`, ...due.slice(0, 25).map(c => `  ${c.case_no}  ${c.next_follow_up < t ? 'overdue since' : 'due'} ${c.next_follow_up}  ${APP()}/cases/${c.id}`));
    if (u.role !== 'lawyer') {
      if (esc.length) lines.push('', `Lien / freeze removal overdue, escalate (${esc.length}):`, ...esc.slice(0, 25).map(c => `  ${c.case_no}  ${c.bank_name}  solved ${c.resolved_date}  ${APP()}/cases/${c.id}`));
      const money = u.role === 'admin' || u.role === 'ceo', fee = u.role === 'admin' || u.role === 'legal';
      const appr = pending.filter(a => a.requested_by !== u.id && (a.type === 'lawyer_fee' ? fee : money));
      if (appr.length) lines.push('', `Waiting for your approval (${appr.length}):`, ...appr.map(a => `  ${a.case_no}  ${a.type.replace('_', ' ')}  ₹${Number(a.amount).toLocaleString('en-IN')}`));
    }
    if (!lines.length) continue;
    const r = await sendMail({ to: u.email, subject: `Cyber Case Desk: your summary for ${t}`, text: `Hello ${u.name},\n\n${lines.join('\n')}\n\nOpen the desk: ${APP()}\n` });
    if (r.ok) sent++;
  }
  esc.forEach(c => emit('escalation.due', { caseId: c.id, caseNo: c.case_no, bank: c.bank_name, solvedOn: c.resolved_date }));
  return { sent };
}

export function startJobs() {
  const hour = Number(process.env.DIGEST_HOUR ?? 9);
  const tick = async () => {
    try {
      if (new Date().getHours() >= hour && await claim('daily-digest', 20)) {
        const r = await runDigest();
        if (r.sent) console.log(`Daily summary sent to ${r.sent} people.`);
      }
      if (new Date().getHours() >= hour && await claim('promise-reminders', 20)) {
        const r = await runPromiseReminders();
        if (r.sent) console.log(`Payment reminders sent to ${r.sent} customers.`);
      }
    } catch (e) { console.error('jobs', e.message); }
  };
  setTimeout(tick, 10_000).unref();
  // The shared mailbox is checked every IMAP_POLL_MINUTES (default 5).
  if (imapReady()) {
    const mins = Math.max(1, Number(process.env.IMAP_POLL_MINUTES || 5));
    const poll = async () => {
      try { if (await claim('inbox-poll', (mins - 0.5) / 60)) { const r = await pollInbox(); if (r.added) console.log(`Inbox: ${r.added} new emails.`); } }
      catch (e) { console.error('inbox poll', e.message); }
    };
    setTimeout(poll, 20_000).unref();
    setInterval(poll, mins * 60 * 1000).unref();
  }
  setInterval(tick, 15 * 60 * 1000).unref();
  // Mailboxes set up in the app: each is read every poll_minutes. The claim stops two servers reading the same one.
  const mailTick = async () => {
    try {
      const { rows } = await query(`SELECT * FROM mailboxes WHERE active AND (last_checked_at IS NULL OR last_checked_at < now() - make_interval(mins => poll_minutes) + interval '20 seconds')`);
      for (const mb of rows) {
        if (!(await claim(`mailbox-${mb.id}`, Math.max(0.5, mb.poll_minutes - 0.5) / 60))) continue;
        const r = await pollMailbox(mb);
        if (r.added) console.log(`Mailbox ${mb.name}: ${r.added} new email${r.added > 1 ? 's' : ''}.`);
        else if (!r.ok) console.error(`Mailbox ${mb.name}: ${r.error}`);
      }
    } catch (e) { console.error('mailboxes', e.message); }
  };
  setTimeout(mailTick, 15_000).unref();
  setInterval(mailTick, 60_000).unref();
}
