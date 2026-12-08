// Online demo: mail passwords are only kept for the visit, so they are just encoded.
export const seal = t => (t ? 'v0:' + btoa(unescape(encodeURIComponent(String(t)))) : '');
export const open = s => { try { return s && s.startsWith('v0:') ? decodeURIComponent(escape(atob(s.slice(3)))) : ''; } catch { return ''; } };
