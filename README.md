# Cyber Case Desk — Node.js + React

Full-stack version of Cyber Case Desk for tracking cyber-crime complaints: case registration, debit freeze / lien tracking, lawyers, the solve → proof → lien-removal workflow, approvals, recoveries from clients, reports and Claude-powered helpers.

```
server/   Node.js 20+, Express, PostgreSQL (pg), JWT cookie auth, multer uploads, Anthropic SDK
client/   React 18 + Vite + React Router
```

## Quick start (local)

**1. PostgreSQL**: create a database and user:

```sql
CREATE USER ccd WITH PASSWORD 'ccd_password';
CREATE DATABASE cyber_case_desk OWNER ccd;
```

Or run `docker compose up -d db` to start one in Docker.

**2. API server**

```bash
cd server
cp .env.example .env        # set DATABASE_URL, JWT_SECRET, ADMIN_PASSWORD
npm install
npm run db:init             # creates tables
npm run seed                # creates the first admin from .env
npm run seed:demo           # optional: admin + demo banks, lawyers and 24 cases
npm run dev                 # http://localhost:4000
```

**3. React client**

```bash
cd client
npm install
npm run dev                 # http://localhost:5173 (proxies /api to :4000)
```

Sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD` from `server/.env`, then create staff logins under **Staff & settings**.

## Customers (v3)

- **Customers page:** add customers with code, type (End user, Reseller, API user, Other), contact person, phone, email and city. Admin and Operations can add and edit; only an admin can delete, and only a customer with nothing linked to it. Mark a customer inactive instead.
- **Cases belong to a customer.** Each bank account belongs to a customer, and a case takes its customer from its bank account. On Register case, pick the customer first; the bank account list then shows only that customer's accounts. Moving an account to another customer moves its cases too.
- **Customer page:** totals (disputed, paid, recovered, balance), where the money went, risk signals, every case with its lien and reported status, bank accounts, recoveries, payment promises, a downloadable statement, and **Register a case** for that customer.
- **Customer report** (Customers & money → Customer report): per customer, cases, cases solved by the customer, disputed, dispute paid, lawyer fees, other costs, total paid, recovered, still to recover and cases not yet reported. Filter by case date and customer type, sort any column, export CSV.
- **Solved by the customer:** when marking a case solved, choose *Solved by us* or *Solved by the customer*. Solved by the customer records no legal fees (the server forces lawyer fees to ₹0, including on later change requests); only what we paid, if anything, is entered.
- **Lien marked Yes/No** and **Reported to customer Yes/No:** quick updates on every case page without opening Edit case, each with a date and logged in the case history. Lien can be changed only while the case is open; after solving, the bank removal step takes over. The case list has filters and quick chips for both, and the dashboard counts cases not yet reported.

Upgrading an existing install: run `npm run db:init`. It creates one customer per existing customer name and links all bank accounts, cases, recoveries and promises to it.

## Customer portal logins (v4)

Customers can sign in and see their own account. An admin creates the login under **Staff & settings → Create a login → Role: Customer** and picks the customer (or uses **Create a portal login** on the customer's page). A customer can have several logins.

What a customer sees, at the same address as the desk:
- **My cases:** every case on their accounts, with disputed amount, lien or freeze on the account, where it stands, our costs, and a red count of unread replies.
- **Case page:** complaint details (police station, officer contacts, UTR), their bank account and whether a lien is marked, progress, the outcome and costs once solved, documents shared with them, an upload for their own proof, and messages with your team. On an open case they can press **I have settled this case** to tell you they refunded the complainant themselves.
- **Balance and payments:** what you paid to settle, what they paid back, the balance, payments received, promises, a downloadable statement, and **Tell us about a payment** (USDT, cash or bank transfer, with TXID or receipt number).

What they never see: other customers, internal notes and history, priority, approvals, lawyer details, staff names other than who wrote to them, files you have not shared, and (by default) cases not yet marked **Reported to customer**. The admin can change that last rule under Rules → Customer portal.

What your team sees:
- On each case: **Messages with the customer** (Admin, Operations and Legal can reply; the case must be reported to the customer first), whether the customer has opened the case, a **Customer can see** tick on every document, and a green banner when the customer says they settled it, with *Solved by the customer* preselected under Solve the case.
- In the bell: new customer messages, settlement claims, and payments customers reported.
- On the customer page: **Payments the customer reported** with **Record** (opens Recoveries filled in, and marks the report checked when saved) or **Dismiss**, and the customer's portal logins.

How it's enforced: a customer login can call only `/api/portal/*`; every other API route returns 403 for them (see `src/index.js`), and every portal query is limited to the login's own customer. Disabling the customer, or the login, blocks sign-in immediately. Customer logins can't be turned into staff logins or the other way round, can't be @mentioned, and don't get the staff daily email. New webhook events: `customer.message`, `customer.settled`, `customer.payment_reported`.

Upgrading: run `npm run db:init` (adds the customer role, `case_messages`, document sharing and the seen-by-customer date).

## Alerts, inbox and bank hold check (v5)

**Customer alerts by email and WhatsApp.** Customers are told when a case is reported to them, when a lien or freeze is marked on their account, when your team replies, when a case is solved, when the bank removes the hold, and the day before and the day a payment promise is due. Messages show only the last four digits of an account and point to the customer portal.
- Email uses the SMTP settings. WhatsApp needs `WHATSAPP_PROVIDER` (see `.env.example`): `meta` for the WhatsApp Cloud API (create and get approved a template named `case_update` with two body variables, `Hello {{1}}, {{2}}`), `http` to post to Gupshup, Interakt, WATI or your own gateway, or `console` to test.
- Per customer: email and WhatsApp on or off, and the WhatsApp number, on the customer's page (Edit) or by the customer in their portal under *Alerts and password*.
- Admin can switch each kind of alert off under Staff & settings → Rules → Alerts to customers.
- Every alert is logged on the customer's page (sent or failed, with the reason), and **Send a test alert** checks their details. The same alert is never sent twice; replies send at most one alert per case per hour.
- Alerts only go out for cases the customer can see in their portal.

**Inbox: cases from your email.** Police notices and bank lien emails become draft cases.
- Connect a shared mailbox with `IMAP_HOST`, `IMAP_USER`, `IMAP_PASS` (Gmail and Zoho need an app password). Unread mail is fetched every `IMAP_POLL_MINUTES` and marked read. Without a mailbox, upload saved emails (.eml) or paste the text.
- Each email is read for the case/ACK number, dates, UTR, account, IFSC, amounts, lien or freeze, officer, police station, state and city. With `ANTHROPIC_API_KEY`, Claude reads the email and its PDF and photo attachments too; otherwise rules read the email text.
- It is matched to your bank accounts (full or masked numbers like XXXXXX7812) and to existing cases by case number or UTR, and sorted as *Police notice*, *Lien or freeze from bank*, *About an existing case*, or *Other*.
- **Create case from this email** opens Register case filled in; the email and its attachments are added to the new case. **Add to that case** files reminders on the existing case. **Ignore** keeps a note of why. The sidebar shows how many are waiting.

**Bank hold check.** Upload a bank's list of liens and debit freezes (CSV or .xlsx, most bank formats; there's a template). Every row is matched to our accounts and cases, and every case where we expect a hold is checked against the list:
- *Bank has a hold, our case says no lien* → **Mark lien on case** in one click.
- *We closed it, the bank still holds it* → escalate from the case.
- *Hold on our account, no case* → **Create case**, filled in from the row.
- *We expect a hold, the bank list doesn't show it* → get the removal letter, or check whether it was ever marked.
- *Held amount differs* → **Use bank's amount**.
- *Account not in Bank accounts*, *Solved, waiting for removal*, *Matches*.
Each problem is marked done with a note; past checks are kept per bank.

Upgrading: run `npm install` in `server` (adds imapflow, mailparser, exceljs) and `npm run db:init`.

## Email setup (v6)

Everything about email is set up in the app under **Setup → Email setup**, no server restart needed.

**Mailboxes (admin).** Add as many mailboxes as you like (NOC, legal, each region). For each: IMAP server, port, SSL, login, password (stored encrypted with `MAIL_SECRET`, never shown again), folder, how often to check, how many days to look back the first time, whether to pick up only emails that match a rule (recommended), and whether to mark them read. Quick-fill buttons for Zoho, Gmail and Microsoft 365. **Test connection** checks the login and folder before saving; **Check now** reads straight away. Each mailbox shows when it was last checked, what it found, and any problem in plain words (wrong password, wrong port, folder not found). Only new mail is read: the app remembers the last message it saw, and only the sender and subject are downloaded until a rule matches.

**Which emails to read (admin, Operations, Legal).** Each rule has:
- **Sender email IDs or domains**, as many as you need: a full address (`cybercell@mahapolice.gov.in`) matches that sender only; `@police.gov.in` or `police.gov.in` matches the whole domain and its sub-domains.
- **Subject contains any of**, as many words as you need, not case-sensitive; `*` stands for anything (`NCRP*Notice`).
- Optional words the email text must contain, which mailbox it applies to, and the order rules are tried in.
- How to treat the emails (police notice, lien from bank, about an existing case, or work it out) and the platform for new cases.
- **Where to find each detail (optional):** the heading the emails use for each field, e.g. Case / ACK no. = `Acknowledgement No | Ack No`, Dispute amount = `Fraud Amount`. The value after the heading, on the same line or the next, is taken. These win over automatic reading; anything left blank is still found automatically (or by Claude when a key is set).
**Try an email** pastes a sample email and shows which rule picks it up, why, and every detail that would be filled in, before you save. Each rule counts how many emails it has picked up.

**Sending email (admin).** SMTP server, port, SSL, login, password and From address, with **Send test**. Overrides `SMTP_*` in `.env`; remove it to go back to the server settings.

Upgrading: `npm run db:init`. The older `IMAP_*` settings in `.env` still work alongside mailboxes added in the app.

## Unclaimed emails: map, check, approve (v7)

Nothing read from an email reaches a case on its own. Every email a rule picks up lands in **Inbox → Unclaimed**:
1. **Map to a customer.** Choose the customer (suggested from the account number in the email), then either *Create a new case* on one of their bank accounts, or *Add to an existing case* of theirs (suggested when the case number or UTR matches).
2. **Check the details.** Every field is shown editable next to the email: case/ACK no., dates, amounts, UTR, lien, officer, police station, place. Each is tagged *keyword* (read with your rule's keywords), *found* (read automatically) or empty. The same checks as Register case run here, including duplicate case numbers.
3. **Send for approval.** It moves to *Waiting approval*. A different person (Admin, Operations or Legal) sees the checked values beside what the email said, with corrections highlighted, and either **Approves and applies** or **Sends back** with a reason (back to Unclaimed, with the reason shown). The person who checked it can take it back to edit.
4. **Applied.** Only now is the case created (or the email filed on the existing case, marking a lien if the email reports one the case doesn't show), with the attachments and "Checked by X, approved by Y" in its history.
The second approver can be switched off under Staff & settings → Rules (then the checker applies it directly). Register case no longer accepts emails directly, so the approval can't be skipped.

**Fields to read.** In each rule, choose the fields to read and mark the keywords that come before each one in the email (several per field, e.g. Case / ACK no. = *Acknowledgement No*, *Ack No*). Only those fields are read, unless *Also fill in other details automatically* is ticked. **Try an email** shows which chosen fields weren't found with your keywords.

## Zoho shared mailbox (v8)

Email setup → Mailboxes → **Add Zoho mailbox (shared mailbox)** reads a Zoho Mail shared mailbox (for example noc@ or cyber@)
through Zoho's own API, with no IMAP and no password. The same read rules decide which emails are picked up, and the emails
land in the Inbox as Unclaimed like any other.

1. Pick a Zoho user who is a **member of the shared mailbox** (a dedicated user such as cyberdesk@ is best).
2. Signed in as that user, open the Zoho API console for your data centre (api-console.zoho.in, .com, .ae …) →
   **Add Client → Self Client**. Copy the Client ID and Client Secret.
3. **Generate Code** tab, scope:
   `ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.messages.READ,ZohoMail.messages.UPDATE`,
   10 minutes → Create, copy the code.
4. In the app: data centre, Client ID, Client secret, code → **Connect**. Then choose **A shared mailbox**, type its address,
   **Test connection**, **Save**.

A second Zoho mailbox can reuse the same connection (no new code). The refresh token and client secret are stored encrypted.
The mailbox can also read a user's own Zoho mailbox (any folder) where IMAP is switched off.
Emails are left unread and unassigned in Zoho unless "mark as read" is ticked (which marks them read for everyone in the shared mailbox).

## Deploy on Railway (one service, database built in)

The Docker image carries its own PostgreSQL, so there is nothing else to create or connect.
On the first visit the app asks you to create the admin username and password.

1. Put this folder in a private GitHub repository (`Dockerfile` and `railway.json` at the top).
2. railway.app → **New Project → Deploy from GitHub repo** → pick the repository.
3. On the new service: right-click → **Attach volume**, mount path **`/data`**.
   The database, uploaded files and the generated login secret all live there; without the volume they are lost on every redeploy.
4. Service → **Settings → Networking → Generate Domain**.
5. Open the address. The **Set up Cyber Case Desk** page asks for company name, your name, admin username and password.
   After that the page is the normal sign-in, and the setup page can never be used again.

No variables are required. Optional ones:

| Variable | What it does |
|---|---|
| `SETUP_CODE` | The setup page also asks for this code, so nobody else can claim a fresh installation before you |
| `APP_URL` | Your web address, used for links in emails |
| `ANTHROPIC_API_KEY` | Turns on the Claude features |
| `JWT_SECRET`, `MAIL_SECRET` | Set your own instead of the generated ones |
| `DATABASE_URL` | Use an outside PostgreSQL instead of the built-in one |

Any other Docker host works the same way:
```
docker build -t cyber-case-desk .
docker run -d -p 4000:4000 -v ccd-data:/data --name ccd cyber-case-desk
```
Back up the `/data` volume (Railway: volume → Backups) before entering real cases.

## Try the demo

**On your computer, one command** (needs Docker Desktop):
```
docker compose -f docker-compose.demo.yml up --build
```
Open http://localhost:4000 and click any demo login (password `Demo@1234`). The first build takes a few minutes. Every restart reloads the sample data; `docker compose -f docker-compose.demo.yml down -v` removes everything. Emails and WhatsApp messages are printed in the log, not sent.

**Online, with a link you can share (Render, free):**
1. Put this folder in a GitHub repository (private is fine).
2. On render.com: **New → Blueprint**, choose the repository. `render.yaml` creates the database and the app.
3. After the first deploy (about 5 to 10 minutes) Render shows the link, like `https://cyber-case-desk-demo.onrender.com`.
The free plan sleeps after 15 minutes without visitors and takes about a minute to wake; the demo data reloads when it wakes. It is demo mode: anyone with the link can use the one-click logins, so never put real cases on it.

**For real use** run the same image without `DEMO_MODE`, with your own `DATABASE_URL`, a long `JWT_SECRET`, `MAIL_SECRET`, and HTTPS in front.

## Demo with sample data

Shows every role and every stage of the workflow without real data.

```bash
cd server
# in .env:  DEMO_MODE=true   (DEMO_PASSWORD defaults to Demo@1234)
npm run demo          # WIPES the database and uploads, then loads the demo
npm run dev
```

The sign-in page then shows one-click demo logins, and a "Demo data" badge sits in the top bar.

| Username | Role | Who |
|---|---|---|
| demo.admin | Admin | Aisha Khan |
| demo.ops | Operations | Rahul Verma |
| demo.legal | Legal | Neha Iyer |
| demo.ceo | CEO | Vikram Shah |
| demo.lawyer | Lawyer | Adv. Priya Nair |
| demo.lawyer2 | Lawyer | Adv. Rakesh Mehta |
| demo.customer | Customer | Mahesh Patil, Shree Ganesh Traders |
| demo.customer2 | Customer | Kiran Reddy, Sunrise Payments Hub |

The 38 sample cases, across 9 customers, include: a fresh case in the lawyers' pool, an old case with no lawyer, a lawyer fee waiting for Legal, an @mention for Operations, two complaints on one UTR linked as an incident, an ₹85,000 dispute payment waiting for the CEO, a lien removal overdue for escalation, a change to amounts waiting for approval, a fully closed case, a case solved by the customer with no legal fees, customer messages, a customer saying they settled a case, a USDT payment reported in the portal, alerts already sent (one failed WhatsApp), five emails in the Inbox (a police notice, a bank lien email already checked by Operations and waiting for approval, a reminder about an existing case, a notice on an unknown account, a circular), an SBI hold list check with every kind of result, plus six months of history for charts. All dates are relative to the day you run it, and running it again resets everything.

Never set DEMO_MODE on a server with real cases: `npm run demo` deletes all data, and demo mode publishes the demo password on the sign-in page.

## Production

```bash
cd client && npm run build      # builds client/dist
cd ../server && NODE_ENV=production npm start
```

The server serves `client/dist` itself, so one Node process hosts both. Put it behind HTTPS (Nginx or a load balancer). Cookies are `Secure` when `NODE_ENV=production`.

Checklist before go-live:
- Set a long random `JWT_SECRET` and a strong `ADMIN_PASSWORD`. The server refuses to start in production without a proper secret.
- Set `CLIENT_ORIGIN` to your site's URL.
- Point `UPLOAD_DIR` at persistent storage, or swap the multer disk storage in `server/src/routes/attachments.js` for S3.
- Back up PostgreSQL and the uploads folder.
- Optional: set `ANTHROPIC_API_KEY` to turn on notice reading, case summaries, Ask Claude and the management report.

## Roles and what the server enforces

| Role | Can do |
|---|---|
| Admin | Everything: staff logins, bank accounts, settings, delete and reopen cases |
| Operations | Register and edit cases, solve cases, record recoveries and promises, import, add lawyers (setting) |
| Legal | Edit legal fields, solve cases, approve and pay lawyer fees |
| CEO | Register cases; approve dispute payments over the limit and changes to amounts; audit log |
| Lawyer | Only cases assigned to them, plus the pool of unassigned cases they can pick; add notes, propose fees, attach proof |
| Customer | The customer portal only: their own reported cases, shared documents, messages, balance and payments |

Lawyer isolation is enforced in SQL on every case, attachment, report and AI endpoint (`accessClause` in `src/util.js`). The pool endpoint hides customer names and account numbers. Account numbers are masked for everyone except Admin and Operations. Letters include the full account number because the police and bank need it.

## Workflow rules

- Fees and costs are entered only when a case is marked solved (`POST /api/cases/:id/solve`).
- A dispute payment above the approval limit (default ₹50,000) creates a **dispute_payment** approval for the CEO/Admin instead of solving.
- After solving, amounts can only change through a **cost_change** approval with a reason. The requester can never approve their own request.
- Bank removal (`/release`) needs proof uploaded after the solve. Removed or "nothing to remove" closes the case.
- Picking a case is atomic (`UPDATE ... WHERE lawyer_id IS NULL`), so two lawyers can't get the same case.
- Every change is written to `case_history`, which feeds the timeline, notifications (including @mentions) and the audit log.

## API overview

| Method & path | Purpose |
|---|---|
| `POST /api/auth/login`, `/logout`, `GET /me`, `POST /change-password` | Sessions (httpOnly cookie) |
| `GET /api/cases` | List with `q, status, lawyer, bank, state, level, quick, sort, dir, page, pageSize` |
| `GET /api/cases/:id` | Detail with NOC emails, history, attachments, checklist, approvals, related cases |
| `POST /api/cases`, `PATCH /api/cases/:id`, `DELETE` | Create / edit (role-based fields) / delete |
| `POST /api/cases/:id/notes` | Update note, optional follow-up date, @mentions |
| `POST /api/cases/:id/solve`, `/cost-change`, `/release`, `/reopen` | Solve workflow |
| `POST /api/cases/:id/pick`, `/return`, `GET /api/cases/pool/list` | Lawyer pool |
| `POST /api/cases/:id/fee`, `/link`, `GET /api/cases/:id/letters/:type` | Fees, incidents, letters |
| `POST /api/cases/:id/attachments`, `GET/DELETE /api/attachments/:id` | Files |
| `GET /api/approvals`, `POST /api/approvals/:id/decide`, `/paid` | Approvals |
| `/api/customers`, `/api/customers/:id` | Customers: list with totals, detail, add, edit, delete |
| `GET /api/reports/customers?from&to&type` | Customer report |
| `POST /api/cases/:id/flags` | Lien marked Yes/No, reported to customer Yes/No |
| `POST /api/cases/:id/messages`, `PATCH /api/attachments/:id` (`shared`) | Message the customer, share a file with them |
| `POST /api/customers/:id/payment-reports/:mid/done` | Mark a payment the customer reported as checked |
| `/api/portal/me`, `/summary`, `/cases/:id`, `/cases/:id/messages`, `/cases/:id/files`, `/files/:id`, `/payments` | Customer portal (customer logins only) |
| `/api/inbox`, `/upload`, `/paste`, `/check`, `/:id`, `/:id/claim`, `/:id/approve`, `/:id/send-back`, `/:id/ignore`, `/:id/reread` | Inbox |
| `/api/recon/runs`, `/api/recon/rows/:id/apply`, `/resolve`, `/api/recon/template.csv` | Bank hold check |
| `POST /api/customers/:id/test-alert`, `PUT /api/portal/alerts` | Alerts |
| `/api/mail/mailboxes` (+ `/test`, `/:id/check`), `/api/mail/rules` (+ `/test`), `/api/mail/smtp` (+ `/test`) | Email setup |
| `/api/banks`, `/api/lawyers`, `/api/users`, `/api/settings` | Setup |
| `/api/recoveries`, `/api/recoveries/promises/*` | Money recovered and promises |
| `/api/reports/dashboard`, `/ledger`, `/customer/:name`, `/groups`, `/payables`, `/audit`, `/notifications` | Reporting |
| `POST /api/import/cases` | CSV import (dry run, then `commit: true`) |
| `POST /api/ai/read-notice`, `/case-summary/:id`, `/ask`, `/management-report` | Claude features |
| `POST /api/cases/:id/email`, `GET /api/cases/:id/emails` | Send a letter by email; sent log |
| `GET /api/cases/lookup/utr/:utr` | Transaction details from your API |
| `GET /api/reports/calendar?month=YYYY-MM` | Calendar events |
| `GET/POST/DELETE /api/views` | Saved views |
| `GET /api/admin/integrations`, `POST /api/admin/test-email`, `/test-webhook`, `/run-digest` | Admin tools |

## Email, reminders and integrations (v2)

All optional. Each one switches on when its setting is in `server/.env`; the **Staff & settings** page shows what's connected.

| Feature | How to turn it on |
|---|---|
| Send letters by email from a case (NOC request, escalation, notice reply), with a sent log on the case | Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`. Use `SMTP_HOST=console` to print emails in the server log while testing. |
| Daily summary email: each person's follow-ups due, escalations and approvals waiting for them | Email set up, an email address on each login, then tick **Daily summary** in Staff & settings. Runs once a day at `DIGEST_HOUR`. |
| Webhooks to your FRM / FinTick | Set `WEBHOOK_SECRET`, then enter the URL and pick events in Staff & settings. Every call is signed (`X-CCD-Signature` = HMAC-SHA256 of the raw body) and logged. |
| Fetch transaction details by UTR on Register case | Set `TXN_LOOKUP_URL` (and `TXN_LOOKUP_TOKEN`). The server calls `GET {URL}?utr=...` and maps common field names (`amount`, `transactionDate`, `account_number`, `merchantName` and similar). Change the mapping in `routes/cases.js` → `/lookup/utr`. |

Webhook events: `case.created`, `case.picked`, `case.solved`, `case.closed`, `approval.requested`, `approval.decided`, `escalation.due` (daily), `customer.repeat_complaints` (3+ complaints in 180 days). Example receiver check in Node:

```js
const ok = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(rawBody).digest('hex') === req.headers['x-ccd-signature'];
```

Other additions in v2:
- **Calendar** of follow-ups, hearings and client payment promises (lawyers see only their own).
- **Saved views** on the Cases page, stored per user on the server.
- **Quick search** with Ctrl K / ⌘K: jump to any case or page.
- **Theme switch** (system, light, dark) in the sidebar.
- **Login lockout**: 5 wrong passwords lock a login for 15 minutes. An admin resetting the password unlocks it.
- **Print** button on the case page with a print-friendly layout.

After upgrading an existing install, run `npm run db:init` again. The new tables and columns are added safely; existing data isn't touched.

## Next steps your team may want

- Inbound email: read police and bank replies into the case automatically.
- WhatsApp / SMS reminders using the same daily job as the email summary (`src/jobs.js`).
- Database migrations tool (e.g. node-pg-migrate) once the schema starts changing.

## Online demo (browser-only)

`online-demo/` builds a static, self-contained demo of the whole app (no server, no database).
See `online-demo/README.md`.
