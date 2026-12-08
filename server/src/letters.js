import { inr } from './util.js';

const fmt = d => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
const daysSince = d => (d ? Math.floor((Date.now() - new Date(d).getTime()) / 86400000) : 0);

export const LETTERS = {
  police_noc: 'Request to police to issue NOC to the bank',
  notice_reply: 'Reply to police notice',
  bank_release: 'Request to bank to remove lien / freeze',
  escalation: 'Escalation to bank: removal pending',
  cover: 'Covering letter for documents'
};

/** c: case row joined with bank fields; emails: [{email, tag}]; attachments: [{label, original_name}] */
export function letterText(type, c, { company, emails = [], attachments = [] }) {
  const hold = c.account_action === 'Lien' ? 'lien' : c.account_action === 'Debit freeze' ? 'debit freeze' : 'hold';
  const to = c.officer_name
    ? `To,\n${c.officer_name}\n${c.police_station || 'Cyber Crime Police Station'}${c.city ? ', ' + c.city : ''}${c.state ? ', ' + c.state : ''}`
    : `To,\nThe Investigating Officer\n${c.police_station || 'Cyber Crime Police Station'}${c.city ? ', ' + c.city : ''}`;
  const em = emails.map(x => `${x.email}${x.tag ? ' (' + x.tag + ')' : ''}`).join(', ');
  const toBank = `To,\nThe Nodal Officer\n${c.bank_name}${em ? '\nEmail: ' + em : ''}`;
  const ref = `Ref: Complaint / ACK No. ${c.case_no}${c.case_date ? ' dated ' + fmt(c.case_date) : ''}`;
  const acc = `Account holder: ${c.customer_name}\nBank: ${c.bank_name}${c.branch ? ', ' + c.branch : ''}\nAccount number: ${c.account_number}\nIFSC: ${c.ifsc || ''}\nUTR: ${c.utr || ''}${c.txn_date ? ' dated ' + fmt(c.txn_date) : ''}\nAmount under ${hold}: ${inr(c.frozen_amount || c.dispute_amount)}`;
  const sign = `\n\nYours faithfully,\n\n[Name]\n[Designation]\n${company}`;
  const date = `Date: ${fmt(new Date().toISOString().slice(0, 10))}`;
  switch (type) {
    case 'police_noc':
      return `${date}\n\n${to}\n\nSubject: Request to issue NOC for removal of ${hold} on bank account\n${ref}\n\nRespected Sir/Madam,\n\nWith reference to the above complaint, the following account was marked with a ${hold}:\n\n${acc}\n\nThe matter has been settled${Number(c.dispute_paid) ? ' and ' + inr(c.dispute_paid) + ' has been paid to the complainant' : ''}${c.settlement_note ? ' (' + c.settlement_note + ')' : ''}. Supporting documents are enclosed.\n\nWe request you to kindly issue a No Objection Certificate to the bank for removal of the ${hold}. The NOC may be sent to: ${em || '[bank email]'}.${sign}`;
    case 'notice_reply':
      return `${date}\n\n${to}\n\nSubject: Reply to notice regarding the above complaint\n${ref}\n\nRespected Sir/Madam,\n\nWe acknowledge receipt of your notice regarding the following transaction:\n\n${acc}\n\n${c.customer_name} is a registered business customer of ${company}. The transaction was processed in the normal course of business. We enclose the KYC documents, invoice and transaction statement for your verification, and we will cooperate fully with the investigation.\n\nWe request you to kindly review the enclosed documents and advise on release of the amount held.${sign}`;
    case 'bank_release':
      return `${date}\n\n${toBank}\n\nSubject: Request to remove ${hold} on account ${c.account_number}\n${ref}\n\nDear Sir/Madam,\n\nThe above complaint has been resolved and the investigating officer${c.officer_name ? ', ' + c.officer_name + ',' : ''} has issued / is issuing the NOC for removal of the ${hold} on:\n\n${acc}\n\nWe request you to remove the ${hold} at the earliest and confirm by email. A copy of the NOC is enclosed.${sign}`;
    case 'escalation':
      return `${date}\n\n${toBank}\n\nSubject: ESCALATION: ${hold} removal pending for ${daysSince(c.resolved_date)} days, account ${c.account_number}\n${ref}\n\nDear Sir/Madam,\n\nThe above complaint was resolved on ${fmt(c.resolved_date)}. Despite the resolution${c.release_note ? ' (' + c.release_note + ')' : ''}, the ${hold} on the following account has not been removed:\n\n${acc}\n\nThis is causing hardship to the account holder. We request you to remove it immediately and confirm, or tell us what further document is needed.${sign}`;
    default:
      return `${date}\n\n${to}\n\nSubject: Submission of documents\n${ref}\n\nRespected Sir/Madam,\n\nPlease find enclosed the following documents for the above complaint:\n\n${attachments.map((a, i) => `${i + 1}. ${a.label}: ${a.original_name}`).join('\n') || '1. [Document]'}\n\nDetails of the account:\n\n${acc}${sign}`;
  }
}
