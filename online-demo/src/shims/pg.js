// The 'pg' driver, backed by PGlite: real PostgreSQL compiled to WebAssembly, running in this page.
import { PGlite } from '@electric-sql/pglite';
// PostgreSQL's file bundle, shipped as a .wasm-named file because the page host only serves known file types.
const fsBundleUrl = new URL('pglite-fs.wasm', document.baseURI).href;

let db = null;
export async function initDb() {
  const fsBundle = await (await fetch(fsBundleUrl)).blob();
  db = await PGlite.create({ fsBundle, parsers: { 1082: v => v, 1700: v => (v === null ? null : Number(v)), 20: v => Number(v) } });
  return db;
}
const isPlain = v => v && typeof v === 'object' && !(v instanceof Date) && !(v instanceof Uint8Array) && !Array.isArray(v);
const prep = v => v === undefined ? null : v instanceof Date ? v.toISOString() : isPlain(v) ? JSON.stringify(v)
  : Array.isArray(v) && v.some(x => x && typeof x === 'object') ? JSON.stringify(v) : v;
const shape = r => ({ rows: r.rows, rowCount: r.affectedRows || r.rows.length, fields: r.fields });

async function run(text, params) {
  if ((!params || !params.length) && /;\s*\S/.test(String(text).trim().replace(/;\s*$/, ''))) {
    const all = await db.exec(text);
    return shape(all[all.length - 1] || { rows: [] });
  }
  return shape(await db.query(text, (params || []).map(prep)));
}

// One transaction at a time (the page has a single connection).
let chain = Promise.resolve();
class Pool {
  constructor() {}
  query(text, params) { return run(text, params); }
  async connect() {
    let release; const turn = new Promise(r => { release = r; });
    const prev = chain; chain = prev.then(() => turn);
    await prev;
    return { query: (t, p) => run(t, p), release: () => release() };
  }
  async end() {}
  on() {}
}
const types = { setTypeParser() {} };
export default { Pool, types };
export { Pool, types };
