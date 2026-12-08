import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useAuth, ROLE_LABEL } from './auth.jsx';
import { api } from './api.js';
import { ago } from './ui.jsx';
import AskClaude from './pages/AskClaude.jsx';
import CommandPalette from './CommandPalette.jsx';

const THEMES = ['system', 'light', 'dark'];
const getTheme = () => { try { return localStorage.getItem('ccd-theme') || 'system'; } catch { return 'system'; } };
export function applyTheme(t) { if (t === 'system') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t); }

const P = {
  home: 'M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z', register: 'M12 8v8M8 12h8M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z',
  cases: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', pool: 'M22 12h-6l-2 3h-4l-2-3H2M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z',
  reports: 'M4 20V10M10 20V4M16 20v-7M2 20h20', recoveries: 'M20 7H5a2 2 0 0 1 0-4h13v4zM3 5v14a2 2 0 0 0 2 2h15V7M16 14h.01', ledger: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5',
  lawyers: 'M12 3v18M5 7h14M5 7l-3 7a3.5 3.5 0 0 0 6 0zM19 7l-3 7a3.5 3.5 0 0 0 6 0zM8 21h8', banks: 'M3 10h18M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 21h18M12 3l9 5H3z',
  staff: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8', audit: 'M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11',
  key: 'M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4', out: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  calendar: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', theme: 'M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z', search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0', menu: 'M3 6h18M3 12h18M3 18h18',
  inbox: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6', recon: 'M9 11l3 3 8-8M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9'
};
export const Icon = ({ k }) => <svg className="ico" viewBox="0 0 24 24" aria-hidden="true"><path d={P[k]} /></svg>;

export default function Layout() {
  const { user, settings, logout, can } = useAuth();
  const nav = useNavigate(); const loc = useLocation();
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState(false);
  const [notif, setNotif] = useState(null);
  const [showN, setShowN] = useState(false);
  const [cmd, setCmd] = useState(false);
  const [theme, setTheme] = useState(getTheme);
  useEffect(() => { applyTheme(theme); try { localStorage.setItem('ccd-theme', theme); } catch { /* private mode */ } }, [theme]);
  useEffect(() => { const k = e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setCmd(v => !v); } }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  const lawyer = user.role === 'lawyer';
  const seenKey = `ccd-seen-${user.id}`;

  useEffect(() => { setOpen(false); setShowN(false); }, [loc.pathname]);
  useEffect(() => {
    const load = () => api.get('/reports/notifications?since=' + encodeURIComponent(localStorage.getItem(seenKey) || '')).then(setNotif).catch(() => {});
    load(); const t = setInterval(load, 60000); return () => clearInterval(t);
  }, [seenKey, loc.pathname]);

  const groups = lawyer
    ? [['My work', [['/', 'home', 'My dashboard'], ['/cases', 'cases', 'My cases'], ['/calendar', 'calendar', 'Calendar'], ...(settings.lawyerPick ? [['/pool', 'pool', 'Available cases']] : [])]]]
    : [['Cases', [['/', 'home', 'Dashboard'], ['/inbox', 'inbox', 'Inbox', notif?.inboxNew], ['/register', 'register', 'Register case'], ['/cases', 'cases', 'All cases'], ['/recon', 'recon', 'Bank hold check'], ['/calendar', 'calendar', 'Calendar']]],
       ['Customers & money', [['/customers', 'staff', 'Customers'], ['/customer-report', 'ledger', 'Customer report'], ['/recoveries', 'recoveries', 'Recoveries']]],
       ['Insights', [['/reports', 'reports', 'Reports'], ...(can('audit') ? [['/audit', 'audit', 'Audit log']] : [])]],
       ['Setup', [['/lawyers', 'lawyers', 'Lawyers'], ...(['admin', 'ops', 'legal'].includes(user.role) ? [['/email-setup', 'inbox', 'Email setup']] : []), ...(user.role === 'admin' ? [['/banks', 'banks', 'Bank accounts'], ['/staff', 'staff', 'Staff & settings']] : [])]]];
  const count = notif ? notif.action.length + notif.feed.length : 0;

  return (
    <div className={`app${open ? ' navopen' : ''}`}>
      <aside className="side" aria-label="Sections">
        <div className="brand"><div className="seal" aria-hidden="true">CC</div><h1>Cyber Case Desk<small>{settings.companyName}</small></h1></div>
        {groups.map(([g, items]) => (
          <div key={g}><div className="navgrp">{g}</div>
            {items.map(([to, ic, label, badge]) => <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => `navbtn${isActive ? ' active' : ''}`}><Icon k={ic} /><span>{label}</span>{badge > 0 && <span className="navcount" aria-label={`${badge} waiting`}>{badge}</span>}</NavLink>)}
          </div>))}
        <div className="sidefoot">
          <div className="me"><div className="avatar" aria-hidden="true">{user.name[0]?.toUpperCase()}</div><div>{user.name}<small>{ROLE_LABEL[user.role]}{user.lawyer_name ? `, ${user.lawyer_name}` : ''}</small></div></div>
          <button className="navbtn" onClick={() => setTheme(THEMES[(THEMES.indexOf(theme) + 1) % 3])}><Icon k="theme" /><span>Theme: {theme}</span></button>
          <NavLink to="/account" className="navbtn"><Icon k="key" /><span>Change password</span></NavLink>
          <button className="navbtn" onClick={logout}><Icon k="out" /><span>Log out</span></button>
        </div>
      </aside>
      <button className="scrim" aria-label="Close menu" onClick={() => setOpen(false)} />
      <div className="maincol">
        <div className="topbar">
          <button className="btn ghost sm menubtn" aria-label="Open menu" onClick={() => setOpen(true)}><Icon k="menu" /></button>
          <h1>{TITLES[loc.pathname.split('/')[1] || ''] || 'Case details'}</h1>
          {settings.demoMode && <span className="demobanner" title="Sample data. It resets when the demo is reloaded.">Demo data</span>}
          <form className="gq" onSubmit={e => { e.preventDefault(); const v = e.target.q.value.trim(); if (v) nav(`/cases?q=${encodeURIComponent(v)}`); }}>
            <input name="q" type="search" placeholder="Find case no. or UTR" aria-label="Find a case" />
          </form>
          <button className="btn ghost sm" onClick={() => setCmd(true)} aria-label="Quick search (Ctrl K)"><Icon k="search" /><span className="kbd">Ctrl K</span></button>
          <button className="btn ghost sm" onClick={() => setAsk(true)}>✦ Ask Claude</button>
          <div style={{ position: 'relative' }}>
            <button className="btn ghost sm bell" aria-label={`Notifications${count ? ', ' + count + ' new' : ''}`} onClick={() => setShowN(v => !v)}><Icon k="bell" />{count > 0 && <span className="bc">{count > 99 ? '99+' : count}</span>}</button>
            {showN && notif && (
              <div className="npanel" role="dialog" aria-label="Notifications">
                <div className="rhead" style={{ padding: '12px 14px 0' }}><b>Notifications</b><button className="linkbtn" onClick={() => { localStorage.setItem(seenKey, new Date().toISOString()); setNotif({ action: notif.action, feed: [] }); setShowN(false); }}>Mark all read</button></div>
                {notif.action.length > 0 && <div className="hint" style={{ padding: '8px 14px 0', margin: 0 }}>Needs your action</div>}
                {notif.action.map((a, i) => <button key={'a' + i} className="nitem act" onClick={() => nav(a.path || (a.caseId ? `/cases/${a.caseId}` : `/customers/${a.customerId}`))}>{a.caseNo && <span className="stamp">{a.caseNo.slice(-6)}</span>} {a.text}</button>)}
                <div className="hint" style={{ padding: '8px 14px 0', margin: 0 }}>New activity</div>
                {notif.feed.length ? notif.feed.map((f, i) => <button key={'f' + i} className="nitem" onClick={() => nav(`/cases/${f.caseId}`)}><span className="stamp">{f.caseNo.slice(-6)}</span> {f.text}<small>{f.by}, {ago(f.at)}</small></button>) : <p className="hint" style={{ padding: '0 14px 12px' }}>Nothing new.</p>}
              </div>)}
          </div>
        </div>
        <main className="main"><Outlet /></main>
      </div>
      {ask && <AskClaude onClose={() => setAsk(false)} />}
      {cmd && <CommandPalette pages={groups.flatMap(([, items]) => items.map(([to, , l]) => [to, l]))} onClose={() => setCmd(false)} onAsk={() => setAsk(true)} />}
    </div>
  );
}

const TITLES = { 'email-setup': 'Email setup', inbox: 'Inbox', recon: 'Bank hold check', calendar: 'Calendar', '': 'Dashboard', cases: 'Cases', register: 'Register a case', pool: 'Available cases', recoveries: 'Recoveries', customers: 'Customers', 'customer-report': 'Customer report', reports: 'Reports', audit: 'Audit log', lawyers: 'Lawyers', banks: 'Bank accounts', staff: 'Staff & settings', account: 'Change password', import: 'Import cases' };
