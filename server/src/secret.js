/* Encrypts stored mail passwords (AES-256-GCM). The key comes from MAIL_SECRET, or JWT_SECRET if that isn't set.
   If you change the key, re-enter the mailbox and SMTP passwords. */
import crypto from 'node:crypto';

const key = () => crypto.createHash('sha256').update(String(process.env.MAIL_SECRET || process.env.JWT_SECRET || 'cyber-case-desk')).digest();

export function seal(text) {
  if (!text) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
}

export function open(sealed) {
  if (!sealed) return '';
  const [v, iv, tag, ct] = String(sealed).split(':');
  if (v !== 'v1') return '';
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
  } catch { return ''; }
}
