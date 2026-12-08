import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useLoad, Loading, ErrorBox, inr, Field, useToast } from '../ui.jsx';

export default function Lawyers() {
  const { can, user } = useAuth(); const toast = useToast();
  const { data, error, loading, reload } = useLoad(() => api.get('/lawyers'));
  const add = async e => { e.preventDefault(); const f = e.target; try { await api.post('/lawyers', { name: f.name.value, firm: f.firm.value, phone: f.phone.value, email: f.email.value }); f.reset(); toast('Lawyer added'); reload(); } catch (x) { toast(x.message); } };
  return (
    <>
      {can('lawyer.add') && <form className="panel" onSubmit={add}><h2>Add lawyer</h2><div className="grid">
        <Field label="Name" req><input name="name" required /></Field><Field label="Firm"><input name="firm" /></Field><Field label="Phone"><input name="phone" type="tel" /></Field><Field label="Email"><input name="email" type="email" /></Field>
      </div><div className="actions"><button className="btn">Add lawyer</button></div></form>}
      {loading && !data ? <Loading /> : error ? <ErrorBox error={error} /> : (
        <div className="tablewrap"><table><thead><tr><th>Name</th><th>Firm</th><th>Phone</th><th>Email</th><th className="n">Cases</th><th className="n">Open</th><th className="n">Fees so far</th><th>Login</th>{user.role === 'admin' && <th />}</tr></thead><tbody>
          {data.map(l => <tr key={l.id}><td><b>{l.name}</b></td><td>{l.firm}</td><td>{l.phone}</td><td>{l.email}</td><td className="n">{l.cases}</td><td className="n">{l.openCases}</td><td className="n">{inr(l.fees)}</td>
            <td>{l.login ? <span className={`pill ${l.login.active ? 'green' : 'red'}`}>{l.login.username}</span> : <span className="muted">No login</span>}</td>
            {user.role === 'admin' && <td><button className="btn danger sm" disabled={l.cases > 0} onClick={() => window.confirm('Remove this lawyer?') && api.del(`/lawyers/${l.id}`).then(reload, e => toast(e.message))}>Remove</button></td>}</tr>)}
        </tbody></table></div>)}
    </>
  );
}
