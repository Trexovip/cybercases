import crypto from 'node:crypto';
import { query } from './db.js';
import { getSettings } from './util.js';

export const WEBHOOK_EVENTS = ['case.created', 'case.picked', 'case.solved', 'case.closed', 'approval.requested', 'approval.decided', 'escalation.due', 'customer.repeat_complaints', 'customer.message', 'customer.settled', 'customer.payment_reported', 'inbox.received'];

/**
 * Fire-and-forget POST to the webhook URL set in Settings, signed with HMAC-SHA256.
 * Your FRM / FinTick verifies:  hex(hmac_sha256(WEBHOOK_SECRET, rawBody)) === header "X-CCD-Signature"
 */
export function emit(event, data) {
  (async () => {
    const s = await getSettings();
    if (!s.webhookUrl || (s.webhookEvents?.length && !s.webhookEvents.includes(event))) return;
    const body = JSON.stringify({ event, at: new Date().toISOString(), data });
    const sig = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET || '').update(body).digest('hex');
    let status = null, error = '';
    try {
      const res = await fetch(s.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CCD-Event': event, 'X-CCD-Signature': sig }, body, signal: AbortSignal.timeout(8000) });
      status = res.status;
    } catch (e) { error = e.message.slice(0, 300); }
    await query('INSERT INTO webhook_log(event, url, status, error) VALUES ($1,$2,$3,$4)', [event, s.webhookUrl, status, error]);
  })().catch(e => console.error('webhook', e.message));
}
