// In-memory file system: uploaded files and generated PDFs live here for the visit.
import { resolve, dirname } from './path.js';
import schema from '../../../server/src/schema.sql?raw';
export const files = new Map();
const dirs = new Set(['/']);
const key = p => resolve(String(p));
const bytes = d => (typeof d === 'string' ? Buffer.from(d, 'utf8') : Buffer.from(d));
export function writeFileSync(p, d) { files.set(key(p), bytes(d)); }
export function readFileSync(p, enc) {
  if (String(p).endsWith('schema.sql')) return schema;
  const b = files.get(key(p)); if (!b) { const e = new Error('ENOENT: ' + p); e.code = 'ENOENT'; throw e; }
  return enc ? b.toString(enc) : b;
}
export const existsSync = p => files.has(key(p)) || dirs.has(key(p));
export function mkdirSync(p) { dirs.add(key(p)); }
export const readdirSync = p => { const d = key(p).replace(/\/$/, '') + '/'; return [...files.keys()].filter(k => k.startsWith(d) && !k.slice(d.length).includes('/')).map(k => k.slice(d.length)); };
export function unlinkSync(p) { files.delete(key(p)); }
export function unlink(p, cb) { files.delete(key(p)); cb && cb(null); }
export const statSync = p => ({ size: (files.get(key(p)) || []).length, isFile: () => files.has(key(p)) });
/** Only ever piped into a response. */
export const createReadStream = p => ({ pipe(res) { res.send(files.get(key(p)) || Buffer.alloc(0)); return res; } });
export const promises = { readFile: async (p, e) => readFileSync(p, e), writeFile: async (p, d) => writeFileSync(p, d), unlink: async p => unlinkSync(p) };
export default { files, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, unlink, statSync, createReadStream, promises, dirname };
