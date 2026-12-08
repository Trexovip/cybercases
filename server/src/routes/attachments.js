import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { query, tx } from '../db.js';
import { h, fail, can, addHistory, PROOF_TYPES } from '../util.js';
import { loadCase } from './cases.js';

const DIR = process.env.UPLOAD_DIR || './uploads';
fs.mkdirSync(DIR, { recursive: true });
export const ALLOWED = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'application/pdf': '.pdf', 'text/plain': '.txt', 'text/csv': '.csv' };

export const upload = multer({
  storage: multer.diskStorage({ destination: DIR, filename: (req, file, cb) => cb(null, crypto.randomUUID() + (ALLOWED[file.mimetype] || '')) }),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 20) * 1024 * 1024, files: 10 },
  fileFilter: (req, file, cb) => (ALLOWED[file.mimetype] ? cb(null, true) : cb(Object.assign(new Error('Only photos, PDFs and text files can be attached. Save Word or Excel files as PDF first.'), { status: 400 })))
});

const r = express.Router();

// Upload one or more files to a case: multipart field "files", text field "label".
export const uploadToCase = [upload.array('files', 10), h(async (req, res) => {
  const c = await loadCase(req.params.id, req.user);
  const label = PROOF_TYPES.includes(req.body.label) ? req.body.label : 'Other';
  if (!req.files?.length) fail(400, 'Choose a file to attach.');
  const ids = await tx(async db => {
    const out = [];
    for (const f of req.files) {
      const { rows } = await db.query('INSERT INTO attachments(case_id, label, original_name, stored_name, mime, size, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id',
        [c.id, label, f.originalname.slice(0, 200), f.filename, f.mimetype, f.size, req.user.id]);
      out.push(rows[0].id);
    }
    await addHistory(db, c.id, req.user.id, `Attached ${req.files.length} file${req.files.length > 1 ? 's' : ''}: ${label}`, 'file');
    return out;
  });
  res.status(201).json({ ids });
})];

async function loadAttachment(id, user) {
  const { rows: [a] } = await query('SELECT a.*, r.customer_name FROM attachments a LEFT JOIN recoveries r ON r.id = a.recovery_id WHERE a.id = $1', [id]);
  if (!a) fail(404, 'File not found.');
  if (a.case_id) await loadCase(a.case_id, user);          // enforces lawyer access
  else if (user.role === 'lawyer') fail(403, 'Not available.');
  return a;
}

r.get('/:id', h(async (req, res) => {
  const a = await loadAttachment(req.params.id, req.user);
  const file = path.resolve(DIR, a.stored_name);
  if (!fs.existsSync(file)) fail(404, 'The file is missing from storage.');
  res.setHeader('Content-Type', a.mime);
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(a.original_name)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(file).pipe(res);
}));

// Share a file with the customer (or stop sharing). Files the customer uploaded are always visible to them.
r.patch('/:id', h(async (req, res) => {
  if (!can(req.user, 'case.legal')) fail(403, 'You can’t change sharing.');
  const shared = req.body?.shared === true;
  const a = await loadAttachment(req.params.id, req.user);
  if (!a.case_id) fail(400, 'Only case documents can be shared.');
  await tx(async db => {
    await db.query('UPDATE attachments SET shared_with_customer = $2 WHERE id = $1', [a.id, shared]);
    await addHistory(db, a.case_id, req.user.id, `${shared ? 'Shared with the customer' : 'Stopped sharing with the customer'}: ${a.label} (${a.original_name})`, 'file');
  });
  res.json({ ok: true });
}));

r.delete('/:id', h(async (req, res) => {
  const a = await loadAttachment(req.params.id, req.user);
  if (req.user.role !== 'admin' && a.uploaded_by !== req.user.id) fail(403, 'You can remove only files you uploaded.');
  await tx(async db => {
    await db.query('DELETE FROM attachments WHERE id = $1', [a.id]);
    if (a.case_id) await addHistory(db, a.case_id, req.user.id, `Removed file: ${a.label} (${a.original_name})`, 'file');
  });
  fs.unlink(path.resolve(DIR, a.stored_name), () => {});
  res.json({ ok: true });
}));

export default r;
