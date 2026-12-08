import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from '@client/src/auth.jsx';
import { ToastProvider } from '@client/src/ui.jsx';
import App from '@client/src/App.jsx';
import '@client/src/styles.css';
import './demo.css';

export function mount() {
  try { const t = localStorage.getItem('ccd-theme'); if (t && t !== 'system') document.documentElement.setAttribute('data-theme', t); } catch { /* storage may be off */ }
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <AuthProvider><ToastProvider><App /></ToastProvider></AuthProvider>
      </MemoryRouter>
    </React.StrictMode>
  );
}
