const norm = p => { const out = []; for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); } return '/' + out.join('/'); };
export const join = (...p) => norm(p.filter(Boolean).join('/'));
export const resolve = (...p) => { let acc = '/'; for (const x of p) { if (!x) continue; acc = String(x).startsWith('/') ? x : acc + '/' + x; } return norm(acc); };
export const dirname = p => { const n = norm(p); return n.slice(0, n.lastIndexOf('/')) || '/'; };
export const basename = (p, ext) => { const b = String(p).split('/').pop(); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; };
export const extname = p => { const b = basename(p); const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i) : ''; };
export const sep = '/';
export default { join, resolve, dirname, basename, extname, sep };
