# Online demo (runs fully in the browser)

This folder builds the same app as a static website: the real server routes run in the
browser on PGlite (PostgreSQL compiled to WebAssembly), with fresh demo data on each visit.
No server or database is needed to host it.

```bash
cd online-demo
npm install
npm run build        # output in online-demo/dist — upload that folder to any static host
npm run preview      # or try it locally
```

Logins: demo.admin, demo.ops, demo.legal, demo.ceo, demo.lawyer, demo.customer — password Demo@1234.

Limits in the browser version: emails are logged but not sent, mailboxes cannot connect,
Claude features are off, Excel uploads are not read (use CSV), and reloading resets the data.
