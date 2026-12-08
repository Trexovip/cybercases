import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

const EXAMPLES = ['Which cases need escalation and who should I email?', 'How much is still held with HDFC Bank?', 'Which lawyer has the most open cases?', 'Summarise open cases older than 90 days'];

export default function AskClaude({ onClose }) {
  const [msgs, setMsgs] = useState([]); const [busy, setBusy] = useState(false); const box = useRef(null);
  useEffect(() => { box.current?.scrollTo(0, box.current.scrollHeight); }, [msgs]);
  useEffect(() => { const k = e => e.key === 'Escape' && onClose(); window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [onClose]);
  const ask = async q => {
    q = q.trim(); if (!q || busy) return;
    const next = [...msgs, { role: 'user', content: q }];
    setMsgs([...next, { role: 'assistant', content: 'Thinking…' }]); setBusy(true);
    try { const r = await api.post('/ai/ask', { messages: next }); setMsgs([...next, { role: 'assistant', content: r.text }]); }
    catch (e) { setMsgs([...next, { role: 'assistant', content: e.message }]); }
    setBusy(false);
  };
  return (
    <aside className="drawer" role="dialog" aria-label="Ask Claude">
      <header><b>Ask Claude about your cases</b><button className="linkbtn" onClick={onClose}>Close</button></header>
      <div className="msgs" ref={box}>
        {!msgs.length && <><p className="hint">Ask in plain words. For example:</p>{EXAMPLES.map(q => <button key={q} className="chip" style={{ textAlign: 'left' }} onClick={() => ask(q)}>{q}</button>)}</>}
        {msgs.map((m, i) => <div key={i} className={`msg ${m.role}`}>{m.content}</div>)}
      </div>
      <form onSubmit={e => { e.preventDefault(); ask(e.target.q.value); e.target.reset(); }}>
        <textarea name="q" rows="2" placeholder="Ask a question" aria-label="Your question" onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.form.requestSubmit(); } }} style={{ minHeight: 44 }} />
        <button className="btn" disabled={busy}>Ask</button>
      </form>
      <p className="hint" style={{ margin: '0 14px 12px' }}>Claude reads only the cases you can see. Check important figures before acting.</p>
    </aside>
  );
}
