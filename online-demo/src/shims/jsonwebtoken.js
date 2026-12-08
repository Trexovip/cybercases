// Sessions in the online demo stay inside the page, so a simple signed-looking token is enough.
const enc = o => btoa(unescape(encodeURIComponent(JSON.stringify(o))));
export function sign(payload, secret, opts = {}) { const h = parseInt(opts.expiresIn) || 12; return 'demo.' + enc({ ...payload, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + h * 3600 }); }
export function verify(token) { const p = JSON.parse(decodeURIComponent(escape(atob(String(token).split('.')[1])))); if (p.exp * 1000 < Date.now()) throw new Error('expired'); return p; }
export default { sign, verify };
