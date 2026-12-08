// multer for the online demo: reads files from the FormData the page sends.
import fs from './fs.js';
import { join } from './path.js';
function multer(opts = {}) {
  const storage = opts.storage || { kind: 'mem' };
  const max = opts.limits?.fileSize || Infinity;
  const take = (pick) => async (req, res, next) => {
    try {
      const form = req._form; const files = [];
      if (form) {
        req.body = req.body || {};
        for (const [k, v] of form.entries()) {
          if (typeof v === 'string') { req.body[k] = v; continue; }
          if (!pick(k)) continue;
          const buffer = Buffer.from(await v.arrayBuffer());
          if (buffer.length > max) { const e = new Error('File too large'); e.code = 'LIMIT_FILE_SIZE'; throw e; }
          const file = { fieldname: k, originalname: v.name || 'file', mimetype: v.type || 'application/octet-stream', size: buffer.length, buffer };
          if (opts.fileFilter) { const ok = await new Promise((resolve, reject) => opts.fileFilter(req, file, (err, yes) => err ? reject(err) : resolve(yes))); if (!ok) continue; }
          if (storage.kind === 'disk') {
            const name = await new Promise(r => storage.filename(req, file, (e, n) => r(n)));
            const dir = typeof storage.destination === 'string' ? storage.destination : '/uploads';
            fs.writeFileSync(join(dir, name), buffer);
            Object.assign(file, { filename: name, destination: dir, path: join(dir, name) }); delete file.buffer;
          }
          files.push(file);
        }
      }
      req.files = files; req.file = files[0];
      next();
    } catch (e) { next(e); }
  };
  return { single: name => take(k => k === name), array: (name) => take(k => k === name), any: () => take(() => true), fields: list => take(k => list.some(f => f.name === k)), none: () => take(() => false) };
}
multer.diskStorage = o => ({ kind: 'disk', ...o });
multer.memoryStorage = () => ({ kind: 'mem' });
export default multer;
