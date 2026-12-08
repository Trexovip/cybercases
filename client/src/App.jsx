import { Routes, Route, Navigate } from 'react-router-dom';
import { useAuth } from './auth.jsx';
import { Loading } from './ui.jsx';
import Layout from './Layout.jsx';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Cases from './pages/Cases.jsx';
import RegisterCase from './pages/RegisterCase.jsx';
import CaseDetail from './pages/CaseDetail.jsx';
import Pool from './pages/Pool.jsx';
import Recoveries from './pages/Recoveries.jsx';
import Customers, { CustomerDetail } from './pages/Customers.jsx';
import CustomerReport from './pages/CustomerReport.jsx';
import Reports from './pages/Reports.jsx';
import Audit from './pages/Audit.jsx';
import Lawyers from './pages/Lawyers.jsx';
import Banks from './pages/Banks.jsx';
import Staff from './pages/Staff.jsx';
import Account from './pages/Account.jsx';
import Import from './pages/Import.jsx';
import Calendar from './pages/Calendar.jsx';
import Portal from './pages/Portal.jsx';
import Inbox from './pages/Inbox.jsx';
import Recon, { ReconRun } from './pages/Recon.jsx';
import EmailSetup from './pages/EmailSetup.jsx';

export default function App() {
  const { user, can } = useAuth();
  if (user === undefined) return <Loading />;
  if (!user) return <Login />;
  if (user.role === 'customer') return <Portal />;
  const admin = user.role === 'admin';
  const lawyer = user.role === 'lawyer';
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="cases" element={<Cases />} />
        <Route path="cases/:id" element={<CaseDetail />} />
        {can('case.create') && <Route path="register" element={<RegisterCase />} />}
        {can('case.ops') && <Route path="import" element={<Import />} />}
        {lawyer && <Route path="pool" element={<Pool />} />}
        {!lawyer && <Route path="inbox" element={<Inbox />} />}
        {['admin', 'ops', 'legal'].includes(user.role) && <Route path="email-setup" element={<EmailSetup />} />}
        {!lawyer && <Route path="recon" element={<Recon />} />}
        {!lawyer && <Route path="recon/:id" element={<ReconRun />} />}
        {!lawyer && <Route path="recoveries" element={<Recoveries />} />}
        {!lawyer && <Route path="customers" element={<Customers />} />}
        {!lawyer && <Route path="customers/:id" element={<CustomerDetail />} />}
        {!lawyer && <Route path="customer-report" element={<CustomerReport />} />}
        {!lawyer && <Route path="ledger/*" element={<Navigate to="/customer-report" replace />} />}
        {can('reports') && <Route path="reports" element={<Reports />} />}
        {can('audit') && <Route path="audit" element={<Audit />} />}
        {!lawyer && <Route path="lawyers" element={<Lawyers />} />}
        {admin && <Route path="banks" element={<Banks />} />}
        {admin && <Route path="staff" element={<Staff />} />}
        <Route path="calendar" element={<Calendar />} />
        <Route path="account" element={<Account />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
