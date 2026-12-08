import { useEffect, useState } from 'react';
import { useAuth } from '../auth.jsx';
import { api } from '../api.js';

// First run: no logins exist yet, so ask for the first admin's details.
function FirstSetup({ codeRequired }) {
  const { refresh } = useAuth();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const submit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    if (f.password !== f.confirm) return setErr('The two passwords don’t match.');
    setErr(''); setBusy(true);
    try { await api.post('/auth/setup', f); await refresh(); }
    catch (x) { setErr(x.message); setBusy(false); }
  };
  return (
    <form onSubmit={submit}>
      <h2>Set up Cyber Case Desk</h2>
      <p className="hint">Welcome. Create the admin login to get started. You’ll add staff, lawyers and customers after you sign in.</p>
      <label className="f">Company name<input name="companyName" placeholder="Trexo Global" /></label>
      <label className="f">Your name<input name="name" required autoComplete="name" /></label>
      <label className="f">Email (optional)<input name="email" type="email" autoComplete="email" /></label>
      <label className="f">Admin username<input name="username" required minLength={3} autoComplete="username" autoCapitalize="none" spellCheck="false" placeholder="admin" /></label>
      <label className="f">Password
        <span style={{ position: 'relative' }}><input name="password" type={show ? 'text' : 'password'} required minLength={8} autoComplete="new-password" style={{ paddingRight: 64 }} />
          <button type="button" className="linkbtn" style={{ position: 'absolute', right: 10, top: 10 }} onClick={() => setShow(s => !s)}>{show ? 'Hide' : 'Show'}</button></span></label>
      <label className="f">Confirm password<input name="confirm" type={show ? 'text' : 'password'} required minLength={8} autoComplete="new-password" /></label>
      {codeRequired && <label className="f">Setup code<input name="code" required autoComplete="off" /></label>}
      <p className="hint">At least 8 characters. Keep this password safe: it controls everything in the app.</p>
      <div className="err" role="alert">{err}</div>
      <button className="btn" disabled={busy} style={{ justifyContent: 'center', padding: 12 }}>{busy ? 'Creating…' : 'Create admin and sign in'}</button>
    </form>
  );
}

export default function Login() {
  const { login } = useAuth();
  const [setup, setSetup] = useState(null);
  useEffect(() => { api.get('/auth/setup').then(setSetup).catch(() => {}); }, []);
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
        {setup?.needed ? <FirstSetup codeRequired={setup.codeRequired} /> : <>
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
        </>}
      </div>
    </div>
  );
}
