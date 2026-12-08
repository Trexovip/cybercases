// Sends the app's /api requests to the server running in this page, and shows files in a viewer
// (the page can't open new tabs or start downloads).
let handler;
export function installFetch(handle) {
  handler = handle;
  const real = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api')) return real(input, init);
    let body, form;
    if (init.body instanceof FormData) form = init.body;
    else if (typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { body = {}; } }
    const r = await handle({ method: (init.method || 'GET').toUpperCase(), url, body, form });
    const payload = r.body instanceof Uint8Array ? new Blob([r.body], { type: r.headers['content-type'] }) : r.body;
    return new Response(payload ?? '', { status: r.status, headers: { 'content-type': r.headers['content-type'] || 'text/plain' } });
  };
  document.addEventListener('click', onClick, true);
}

async function onClick(e) {
  const a = e.target.closest?.('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  if (href.startsWith('/api/')) {
    e.preventDefault(); e.stopPropagation();
    const res = await window.fetch(href);
    const type = res.headers.get('content-type') || '';
    if (!res.ok) return view(a.textContent.trim() || 'File', { text: (await res.json().catch(() => ({}))).error || 'This file isn’t available.' });
    const blob = await res.blob();
    return view(a.textContent.trim() || 'File', type.startsWith('image/') ? { img: URL.createObjectURL(blob) } : type.includes('pdf') ? { pdf: blob } : { text: await blob.text() });
  }
  if (a.hasAttribute('download') && href.startsWith('blob:')) {
    e.preventDefault(); e.stopPropagation();
    const text = await (await fetch(href)).text();
    view(a.getAttribute('download'), { text: /<html/i.test(text) ? null : text, html: /<html/i.test(text) ? text : null, note: 'In your own installation this downloads as a file. Here it is shown instead.' });
  }
}

async function pdfText(blob) {
  // The sample documents are simple one-page PDFs: show their text.
  const s = await blob.text();
  return [...s.matchAll(/\(((?:\\.|[^\\)])*)\)\s*Tj/g)].map(m => m[1].replace(/\\([()\\])/g, '$1')).join('\n') || 'PDF document.';
}

async function view(title, { img, pdf, text, html, note }) {
  document.getElementById('fileview')?.remove();
  const d = document.createElement('div');
  d.id = 'fileview';
  d.innerHTML = `<div class="fv-back"></div><div class="fv" role="dialog" aria-modal="true" aria-label="File"><div class="fv-head"><b></b><button type="button" aria-label="Close">Close</button></div><div class="fv-body"></div><p class="fv-note"></p></div>`;
  d.querySelector('b').textContent = title;
  const body = d.querySelector('.fv-body');
  if (img) { const i = new Image(); i.src = img; i.alt = title; body.appendChild(i); }
  else if (html) { const f = document.createElement('iframe'); f.srcdoc = html; f.title = title; f.sandbox = ''; body.appendChild(f); }
  else { const p = document.createElement('pre'); p.textContent = pdf ? await pdfText(pdf) : (text ?? ''); body.appendChild(p); }
  d.querySelector('.fv-note').textContent = note || (pdf ? 'Sample PDF: its text is shown here. In your own installation the PDF opens in a new tab.' : 'In your own installation this opens in a new tab.');
  const close = () => d.remove();
  d.querySelector('button').onclick = close; d.querySelector('.fv-back').onclick = close;
  document.addEventListener('keydown', function esc(ev) { if (ev.key === 'Escape') { close(); document.removeEventListener('keydown', esc); } });
  document.body.appendChild(d);
  d.querySelector('button').focus();
}
