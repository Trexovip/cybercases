// A small Express-compatible router so the real route files run inside the page.
const cache = new Map();
function compile(path, end) {
  const k = path + '|' + end; if (cache.has(k)) return cache.get(k);
  const keys = [];
  const src = String(path).replace(/\/$/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/:(\w+)/g, (_, n) => { keys.push(n); return '([^/]+)'; });
  const c = { re: new RegExp('^' + src + (end ? '/?$' : '(?=/|$)'), 'i'), keys };
  cache.set(k, c); return c;
}
export class Router {
  constructor() { this.stack = []; const fn = (req, res, next) => fn.handle(req, res, next); Object.setPrototypeOf(fn, Router.prototype); fn.stack = []; return fn; }
  use(...a) { const path = typeof a[0] === 'string' ? a.shift() : '/'; for (const fn of a.flat()) this.stack.push({ path, end: false, fn }); return this; }
  route(method, path, fns) { for (const fn of fns.flat()) this.stack.push({ path, end: true, fn, method }); return this; }
  get(p, ...f) { return this.route('GET', p, f); }
  post(p, ...f) { return this.route('POST', p, f); }
  put(p, ...f) { return this.route('PUT', p, f); }
  patch(p, ...f) { return this.route('PATCH', p, f); }
  delete(p, ...f) { return this.route('DELETE', p, f); }
  all(p, ...f) { return this.route(null, p, f); }
  handle(req, res, done) {
    let i = 0; const stack = this.stack;
    const next = (err) => {
      if (res.headersSent) return;
      while (i < stack.length) {
        const L = stack[i++];
        if (L.method && L.method !== req.method) continue;
        let m;
        if (!L.end && L.path === '/') m = [''];
        else { const c = compile(L.path, L.end); m = req.path.match(c.re); if (!m) continue; if (L.end) req.params = Object.fromEntries(c.keys.map((k, j) => [k, decodeURIComponent(m[j + 1])])); }
        const isErr = L.fn.length === 4;
        if (!!err !== isErr) continue;
        try {
          // Like Express: inside a mounted middleware or router, req.path is relative to the mount point.
          const mounted = !L.end && L.path !== '/';
          const savePath = req.path, saveBase = req.baseUrl;
          if (mounted) { const cut = m[0].replace(/\/$/, ''); req.path = savePath.slice(cut.length) || '/'; req.baseUrl = (saveBase || '') + cut; }
          const after = mounted ? (e => { req.path = savePath; req.baseUrl = saveBase; next(e); }) : next;
          if (L.fn instanceof Router) return L.fn.handle(req, res, after);
          const out = isErr ? L.fn(err, req, res, after) : L.fn(req, res, after);
          if (out && typeof out.catch === 'function') out.catch(after);
          return;
        } catch (e) { return next(e); }
      }
      done && done(err);
    };
    next();
  }
}
function express() { const app = new Router(); app.set = () => app; app.listen = () => {}; app.disable = () => app; return app; }
express.Router = () => new Router();
express.json = () => (req, res, next) => next();
express.urlencoded = () => (req, res, next) => next();
express.static = () => (req, res, next) => next();
export default express;
