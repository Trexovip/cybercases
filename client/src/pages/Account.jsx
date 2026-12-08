import { useState } from 'react';
import { api } from '../api.js';
import { useToast, Field } from '../ui.jsx';

export default function Account() {
  const toast = useToast(); const [err, setErr] = useState('');
  const submit = async e => {
    e.preventDefault(); setErr('');
    const f = e.target;
    if (f.password.value !== f.confirm.value) return setErr('The new passwords don’t match.');
    try { await api.post('/auth/change-password', { current: f.current.value, password: f.password.value }); f.reset(); toast('Password changed'); } catch (x) { setErr(x.message); }
  };
  return (
    <form className="panel" style={{ maxWidth: 460 }} onSubmit={submit}>
      <h2>Change password</h2>
      <Field label="Current password"><input name="current" type="password" required autoComplete="current-password" /></Field>
      <Field label="New password (at least 8 characters)"><input name="password" type="password" minLength={8} required autoComplete="new-password" /></Field>
      <Field label="Confirm new password"><input name="confirm" type="password" required autoComplete="new-password" /></Field>
      <div className="err" role="alert">{err}</div>
      <button className="btn">Change password</button>
    </form>
  );
}
