import express from 'express';
import { z } from 'zod';
import { query, tx } from '../db.js';
import { h, fail, can, addHistory, inr, accessClause } from '../util.js';
import { applySolve, loadCase } from './cases.js';
import { alertCase, later } from '../notify.js';
import { emit } from '../webhooks.js';

const r = express.Router();
const TYPE_LABEL = { dispute_payment: 'Dispute payment', cost_change: 'Change to amounts', lawyer_fee: 'Lawyer fee' };
const mayDecide = (user, type) => type === 'lawyer_fee' ? can(user, 'approve.fee') : can(user, 'approve.money');

// Pending approvals the current user can act on (or all pending, for admins).
r.get('/', h(async (req, res) => {
  const p = []; const acc = accessClause(req.user, p);
  const { rows } = await query(`SELECT a.*, c.case_no, u.name AS requested_by_name, l.name AS lawyer_name FROM approvals a
    JOIN cases c ON c.id = a.case_id LEFT JOIN users u ON u.id = a.requested_by LEFT JOIN lawyers l ON l.id = c.lawyer_id
    WHERE a.status = 'Pending' AND ${acc} ORDER BY a.requested_at`, p);
  res.json(rows.map(a => ({ id: a.id, caseId: a.case_id, caseNo: a.case_no, type: a.type, typeLabel: TYPE_LABEL[a.type], amount: a.amount, reason: a.reason, lawyerName: a.lawyer_name,
    requestedBy: a.requested_by_name, requestedAt: a.requested_at, canDecide: mayDecide(req.user, a.type) && a.requested_by !== req.user.id })));
}));

r.post('/:id/decide', h(async (req, res) => {
  const { decision, note } = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().max(500).optional().default('') }).parse(req.body);
  const { rows: [a] } = await query('SELECT * FROM approvals WHERE id = $1', [req.params.id]);
  if (!a || a.status !== 'Pending') fail(404, 'This request is no longer pending.');
  if (!mayDecide(req.user, a.type)) fail(403, 'You can’t decide this request.');
  if (a.requested_by === req.user.id) fail(403, 'Another approver must decide your own request.');
  if (decision === 'reject' && note.trim().length < 3) fail(400, 'Give a reason for rejecting.');
  const c = await loadCase(a.case_id, req.user);
  await tx(async db => {
    const { rowCount } = await db.query(`UPDATE approvals SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1 AND status = 'Pending'`,
      [a.id, decision === 'approve' ? 'Approved' : 'Rejected', req.user.id, note]);
    if (!rowCount) fail(409, 'Someone else just decided this request.');
    if (decision === 'reject') return addHistory(db, c.id, req.user.id, `${TYPE_LABEL[a.type]} of ${inr(a.amount)} rejected: ${note}`, 'approval');
    if (a.type === 'dispute_payment') {
      if (c.status === 'Solved' || c.status === 'Closed') fail(409, 'The case is already solved.');
      await applySolve(db, c, a.payload.costs, a.requested_by, `Dispute payment of ${inr(a.amount)} approved`);
    } else if (a.type === 'cost_change') {
      const n = a.payload.new;
      await db.query(`UPDATE cases SET resolved_date = $2, lawyer_fees = $3, dispute_paid = $4, other_exp = $5, other_exp_note = $6, settlement_note = $7, updated_at = now() WHERE id = $1`,
        [c.id, n.resolvedDate, n.lawyerFees, n.disputePaid, n.otherExp, n.otherExpNote, n.settlementNote]);
      await addHistory(db, c.id, req.user.id, `Change to amounts approved. Total spent now ${inr(n.lawyerFees + n.disputePaid + n.otherExp)}`, 'approval');
    } else {
      await addHistory(db, c.id, req.user.id, `Lawyer fee of ${inr(a.amount)} approved`, 'approval');
    }
  });
  emit('approval.decided', { caseId: c.id, caseNo: c.case_no, type: a.type, amount: a.amount, decision, note });
  if (decision === 'approve' && a.type === 'dispute_payment') later(() => alertCase(c.id, 'solved'));
  res.json({ ok: true });
}));

r.post('/:id/paid', h(async (req, res) => {
  const { paidDate } = z.object({ paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD.') }).parse(req.body);
  const { rows: [a] } = await query('SELECT * FROM approvals WHERE id = $1', [req.params.id]);
  if (!a || a.type !== 'lawyer_fee' || a.status !== 'Approved') fail(400, 'Only an approved fee can be marked paid.');
  if (!can(req.user, 'approve.fee')) fail(403, 'You can’t mark fees paid.');
  await tx(async db => {
    await db.query(`UPDATE approvals SET status = 'Paid', paid_date = $2 WHERE id = $1`, [a.id, paidDate]);
    await addHistory(db, a.case_id, req.user.id, `Lawyer fee of ${inr(a.amount)} paid on ${paidDate}`, 'approval');
  });
  res.json({ ok: true });
}));

export default r;
