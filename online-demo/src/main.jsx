import './shims/globals.js';
import { initDb } from './shims/pg.js';

const step = (pct, msg) => { const b = document.getElementById('bootbar'); const m = document.getElementById('bootmsg'); if (b) b.style.width = pct + '%'; if (m) m.textContent = msg; };
const fail = e => { console.error(e); step(100, 'The demo couldn’t start: ' + (e?.message || e) + '. Reload the page to try again.'); };

(async () => {
  try {
    await initDb();
    step(35, 'Loading the sample cases, customers and emails…');
    const quiet = console.table; console.table = () => {};
    await import('@server/scripts/demo.js');
    console.table = quiet;
    step(80, 'Starting the app…');
    const { handle } = await import('./server.js');
    const { installFetch } = await import('./bridge.js');
    installFetch(handle);
    const { mount } = await import('./client.jsx');
    mount();
    step(100, 'Ready');
    document.getElementById('boot')?.remove();
  } catch (e) { fail(e); }
})();
