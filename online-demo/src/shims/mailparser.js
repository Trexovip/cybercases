// Small .eml reader for the online demo: headers and the plain-text part (attachments are skipped).
const unfold = s => s.replace(/\r?\n[ \t]+/g, ' ');
function headers(block) { const h = {}; for (const line of unfold(block).split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim(); } return h; }
const qp = s => s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));
function decode(body, h) { const te = (h['content-transfer-encoding'] || '').toLowerCase(); if (te === 'base64') { try { return decodeURIComponent(escape(atob(body.replace(/\s+/g, '')))); } catch { return ''; } } if (te === 'quoted-printable') return qp(body); return body; }
function textOf(raw) {
  const split = raw.search(/\r?\n\r?\n/); const h = headers(raw.slice(0, split)); const body = raw.slice(split).replace(/^\r?\n\r?\n/, '');
  const ct = h['content-type'] || 'text/plain';
  const b = (ct.match(/boundary="?([^";]+)"?/i) || [])[1];
  if (/multipart\//i.test(ct) && b) { for (const part of body.split('--' + b).slice(1)) { const t = textOf(part.replace(/^\r?\n/, '')); if (t.text) return { h, text: t.text }; } return { h, text: '' }; }
  if (/text\/plain/i.test(ct)) return { h, text: decode(body, h) };
  if (/text\/html/i.test(ct)) return { h, text: decode(body, h).replace(/<[^>]+>/g, ' ') };
  return { h, text: '' };
}
export async function simpleParser(buf) {
  const raw = typeof buf === 'string' ? buf : Buffer.from(buf).toString('utf8');
  const { h, text } = textOf(raw);
  const top = headers(raw.slice(0, raw.search(/\r?\n\r?\n/)));
  const m = (top.from || '').match(/^\s*"?([^"<]*)"?\s*<([^>]+)>/);
  return { from: { value: [{ name: m ? m[1].trim() : '', address: m ? m[2].trim() : (top.from || '').trim() }] }, subject: top.subject || '', messageId: top['message-id'] || undefined,
    date: top.date ? new Date(top.date) : new Date(), text, attachments: [] };
}
export default { simpleParser };
