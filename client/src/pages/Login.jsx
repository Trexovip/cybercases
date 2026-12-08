import { useEffect, useState } from 'react';
import { useAuth } from '../auth.jsx';
import { api } from '../api.js';

export default function Login() {
  const { login } = useAuth();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [show, setShow] = useState(false);
  const [demo, setDemo] = useState(null);
  useEffect(() => { api.get('/auth/demo').then(setDemo).catch(() => {}); }, []);

  const go = async (username, password) => {
    setErr(''); setBusy(username || 'form');
    try { await login(username, password); } catch (x) { setErr(x.message); setBusy(''); }
  };
  const submit = e => { e.preventDefault(); go(e.target.username.value, e.target.password.value); };

  return (
    <div className="login">
      <div className="lside">
        <div><div className="seal" style={{ width: 64, height: 64, fontSize: 20 }}>CC</div><h1>Cyber Case Desk</h1><p>Register cyber complaints, track what each case costs, and record what’s recovered from clients.</p></div>
        <div style={{ opacity: .8, fontWeight: 600, fontSize: 14 }}>Trexo Global</div>
      </div>
      <div className="lform">
        {demo?.enabled && (
          <section className="demobox" aria-label="Demo logins">
            <h2>Try the demo</h2>
            <p className="hint">Sample data only. Pick a role to sign in. Every demo login uses the password <b>{demo.password}</b>.</p>
            <div className="demogrid">
              {demo.users.map(u => (
                <button key={u.username} className="democard" disabled={!!busy} onClick={() => go(u.username, demo.password)}>
                  <b>{u.role}</b><span className="muted">{u.username}</span><small>{u.about}</small>
                  {busy === u.username && <small className="green">Signing in…</small>}
                </button>))}
            </div>
            <div className="err" role="alert">{busy !== 'form' ? err : ''}</div>
          </section>)}
        <form onSubmit={submit}>
          <h2>{demo?.enabled ? 'Or sign in with a username' : 'Sign in'}</h2>
          <p className="hint">Use the username and password your admin gave you.</p>
          <label className="f">Username<input name="username" autoComplete="username" required autoCapitalize="none" spellCheck="false" /></label>
          <label className="f">Password
            <span style={{ position: 'relative' }}><input name="password" type={show ? 'text' : 'password'} autoComplete="current-password" required style={{ paddingRight: 64 }} />
              <button type="button" className="linkbtn" style={{ position: 'absolute', right: 10, top: 10 }} onClick={() => setShow(s => !s)}>{show ? 'Hide' : 'Show'}</button></span></label>
          <div className="err" role="alert">{busy === 'form' || !demo?.enabled ? err : ''}</div>
          <button className="btn" disabled={!!busy} style={{ justifyContent: 'center', padding: 12 }}>{busy === 'form' ? 'Checking…' : 'Sign in'}</button>
        </form>
      </div>
    </div>
  );
}
