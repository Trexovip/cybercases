-- Cyber Case Desk schema (PostgreSQL 13+)

CREATE TABLE IF NOT EXISTS lawyers (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL,
  firm        TEXT DEFAULT '',
  phone       TEXT DEFAULT '',
  email       TEXT DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id             SERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  username       TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('admin','ops','legal','ceo','lawyer')),
  lawyer_id      INT REFERENCES lawyers(id) ON DELETE SET NULL,
  active         BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_one_login_per_lawyer ON users(lawyer_id) WHERE lawyer_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS bank_accounts (
  id              SERIAL PRIMARY KEY,
  customer_name   TEXT NOT NULL,
  bank_name       TEXT NOT NULL,
  account_number  TEXT NOT NULL UNIQUE,
  ifsc            TEXT DEFAULT '',
  branch          TEXT DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bank_emails (
  id               SERIAL PRIMARY KEY,
  bank_account_id  INT NOT NULL REFERENCES bank_accounts(id) ON DELETE CASCADE,
  email            TEXT NOT NULL,
  tag              TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS cases (
  id               SERIAL PRIMARY KEY,
  case_no          TEXT NOT NULL UNIQUE,
  case_date        DATE NOT NULL,
  platform         TEXT DEFAULT '',
  country          TEXT DEFAULT 'India',
  state            TEXT DEFAULT '',
  city             TEXT DEFAULT '',
  area             TEXT DEFAULT '',
  police_station   TEXT DEFAULT '',
  bank_account_id  INT NOT NULL REFERENCES bank_accounts(id),
  utr              TEXT DEFAULT '',
  txn_date         DATE,
  txn_amount       NUMERIC(14,2) DEFAULT 0,
  dispute_amount   NUMERIC(14,2) NOT NULL DEFAULT 0,
  account_action   TEXT DEFAULT 'Not marked yet' CHECK (account_action IN ('Debit freeze','Lien','Not marked yet')),
  frozen_amount    NUMERIC(14,2) DEFAULT 0,
  action_date      DATE,
  officer_name     TEXT DEFAULT '',
  officer_phone    TEXT DEFAULT '',
  officer_email    TEXT DEFAULT '',
  level            TEXT DEFAULT 'Layer 1',
  status           TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','Under legal','Solved','Closed')),
  lawyer_id        INT REFERENCES lawyers(id),
  next_follow_up   DATE,
  notes            TEXT DEFAULT '',
  incident_id      TEXT,
  -- costs: entered only when solved; later changes need approval
  lawyer_fees      NUMERIC(14,2) DEFAULT 0,
  dispute_paid     NUMERIC(14,2) DEFAULT 0,
  other_exp        NUMERIC(14,2) DEFAULT 0,
  other_exp_note   TEXT DEFAULT '',
  settlement_note  TEXT DEFAULT '',
  resolved_date    DATE,
  solved_at        TIMESTAMPTZ,
  solved_by        INT REFERENCES users(id),
  -- lien / freeze removal after solving
  bank_release     TEXT CHECK (bank_release IN ('Pending','Removed','NA')),
  release_date     DATE,
  release_note     TEXT DEFAULT '',
  created_by       INT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cases_status_idx ON cases(status);
CREATE INDEX IF NOT EXISTS cases_lawyer_idx ON cases(lawyer_id);
CREATE INDEX IF NOT EXISTS cases_bank_idx ON cases(bank_account_id);
CREATE INDEX IF NOT EXISTS cases_utr_idx ON cases(utr);

CREATE TABLE IF NOT EXISTS case_history (
  id          SERIAL PRIMARY KEY,
  case_id     INT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  user_id     INT REFERENCES users(id) ON DELETE SET NULL,
  type        TEXT NOT NULL DEFAULT 'edit',   -- created | edit | note | file | approval
  text        TEXT NOT NULL,
  mentions    INT[] NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS history_case_idx ON case_history(case_id, created_at DESC);

CREATE TABLE IF NOT EXISTS recoveries (
  id             SERIAL PRIMARY KEY,
  customer_name  TEXT NOT NULL,
  case_id        INT REFERENCES cases(id) ON DELETE SET NULL,
  date           DATE NOT NULL,
  mode           TEXT NOT NULL,
  currency       TEXT NOT NULL DEFAULT 'INR',
  amount         NUMERIC(14,2) NOT NULL,
  rate           NUMERIC(14,4) NOT NULL DEFAULT 1,
  inr_value      NUMERIC(14,2) NOT NULL,
  reference      TEXT DEFAULT '',
  note           TEXT DEFAULT '',
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS attachments (
  id             SERIAL PRIMARY KEY,
  case_id        INT REFERENCES cases(id) ON DELETE CASCADE,
  recovery_id    INT REFERENCES recoveries(id) ON DELETE CASCADE,
  label          TEXT NOT NULL,
  original_name  TEXT NOT NULL,
  stored_name    TEXT NOT NULL,
  mime           TEXT NOT NULL,
  size           INT NOT NULL,
  uploaded_by    INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS promises (
  id             SERIAL PRIMARY KEY,
  customer_name  TEXT NOT NULL,
  date           DATE NOT NULL,
  amount         NUMERIC(14,2) NOT NULL,
  note           TEXT DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'Due' CHECK (status IN ('Due','Kept')),
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One table for every approval: dispute payments above the limit,
-- changes to amounts on solved cases, and lawyer fees.
CREATE TABLE IF NOT EXISTS approvals (
  id             SERIAL PRIMARY KEY,
  case_id        INT NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  type           TEXT NOT NULL CHECK (type IN ('dispute_payment','cost_change','lawyer_fee')),
  status         TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Approved','Rejected','Paid')),
  amount         NUMERIC(14,2) NOT NULL DEFAULT 0,
  payload        JSONB NOT NULL DEFAULT '{}',
  reason         TEXT DEFAULT '',
  requested_by   INT REFERENCES users(id),
  requested_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_by     INT REFERENCES users(id),
  decided_at     TIMESTAMPTZ,
  decision_note  TEXT DEFAULT '',
  paid_date      DATE
);
CREATE INDEX IF NOT EXISTS approvals_case_idx ON approvals(case_id);
CREATE UNIQUE INDEX IF NOT EXISTS approvals_one_pending ON approvals(case_id, type) WHERE status = 'Pending';

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  JSONB NOT NULL
);

-- ---------- v2 additions (safe to re-run) ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_logins INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS saved_views (
  id          SERIAL PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  query       TEXT NOT NULL,          -- URL query string of the Cases page
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS email_log (
  id          SERIAL PRIMARY KEY,
  case_id     INT REFERENCES cases(id) ON DELETE SET NULL,
  to_addrs    TEXT NOT NULL,
  subject     TEXT NOT NULL,
  status      TEXT NOT NULL,          -- sent | failed
  error       TEXT DEFAULT '',
  sent_by     INT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS webhook_log (
  id          SERIAL PRIMARY KEY,
  event       TEXT NOT NULL,
  url         TEXT NOT NULL,
  status      INT,
  error       TEXT DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS job_runs (
  job       TEXT PRIMARY KEY,
  last_run  TIMESTAMPTZ NOT NULL
);

-- ---------- v3: customers, solved by customer, lien / reported flags (safe to re-run) ----------
CREATE TABLE IF NOT EXISTS customers (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  code            TEXT NOT NULL DEFAULT '',
  type            TEXT NOT NULL DEFAULT 'End user' CHECK (type IN ('End user','Reseller','API user','Other')),
  contact_person  TEXT NOT NULL DEFAULT '',
  phone           TEXT NOT NULL DEFAULT '',
  email           TEXT NOT NULL DEFAULT '',
  city            TEXT NOT NULL DEFAULT '',
  notes           TEXT NOT NULL DEFAULT '',
  active          BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS customers_name_uq ON customers (lower(name));

ALTER TABLE bank_accounts ADD COLUMN IF NOT EXISTS customer_id INT REFERENCES customers(id);
ALTER TABLE cases        ADD COLUMN IF NOT EXISTS customer_id INT REFERENCES customers(id);
ALTER TABLE recoveries   ADD COLUMN IF NOT EXISTS customer_id INT REFERENCES customers(id);
ALTER TABLE promises     ADD COLUMN IF NOT EXISTS customer_id INT REFERENCES customers(id);
ALTER TABLE cases ADD COLUMN IF NOT EXISTS solved_by_party TEXT CHECK (solved_by_party IN ('company','customer'));
ALTER TABLE cases ADD COLUMN IF NOT EXISTS reported_to_customer BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE cases ADD COLUMN IF NOT EXISTS reported_at DATE;
CREATE INDEX IF NOT EXISTS cases_customer_idx ON cases(customer_id);

-- Backfill: one customer per existing customer name, then link everything to it.
INSERT INTO customers(name)
  SELECT DISTINCT ON (lower(n)) n FROM (
    SELECT customer_name AS n FROM bank_accounts UNION ALL SELECT customer_name FROM recoveries UNION ALL SELECT customer_name FROM promises) x
  WHERE n <> '' ORDER BY lower(n), n
ON CONFLICT DO NOTHING;
UPDATE bank_accounts b SET customer_id = cu.id FROM customers cu WHERE b.customer_id IS NULL AND lower(cu.name) = lower(b.customer_name);
UPDATE cases c SET customer_id = b.customer_id FROM bank_accounts b WHERE c.customer_id IS NULL AND b.id = c.bank_account_id;
UPDATE recoveries r SET customer_id = cu.id FROM customers cu WHERE r.customer_id IS NULL AND lower(cu.name) = lower(r.customer_name);
UPDATE promises p SET customer_id = cu.id FROM customers cu WHERE p.customer_id IS NULL AND lower(cu.name) = lower(p.customer_name);
UPDATE cases SET solved_by_party = 'company' WHERE solved_by_party IS NULL AND status IN ('Solved','Closed');

-- ---------- v4: customer portal logins (safe to re-run) ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS customer_id INT REFERENCES customers(id);
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','ops','legal','ceo','lawyer','customer'));
ALTER TABLE cases ADD COLUMN IF NOT EXISTS customer_seen_at TIMESTAMPTZ;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS shared_with_customer BOOLEAN NOT NULL DEFAULT false;

-- Messages between the customer and the team. case_id is empty for payments the customer reports.
CREATE TABLE IF NOT EXISTS case_messages (
  id             SERIAL PRIMARY KEY,
  customer_id    INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  case_id        INT REFERENCES cases(id) ON DELETE CASCADE,
  user_id        INT REFERENCES users(id) ON DELETE SET NULL,
  from_customer  BOOLEAN NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'message' CHECK (kind IN ('message','settled','payment')),
  text           TEXT NOT NULL DEFAULT '',
  amount         NUMERIC(14,2),
  mode           TEXT NOT NULL DEFAULT '',
  reference      TEXT NOT NULL DEFAULT '',
  paid_on        DATE,
  read_at        TIMESTAMPTZ,
  handled_by     INT REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_case_idx ON case_messages(case_id, created_at);
CREATE INDEX IF NOT EXISTS messages_customer_idx ON case_messages(customer_id, created_at);

-- ---------- v5: customer alerts, inbox, bank hold list matching (safe to re-run) ----------
ALTER TABLE customers ADD COLUMN IF NOT EXISTS notify_email BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS notify_whatsapp BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS whatsapp TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS notify_log (
  id           SERIAL PRIMARY KEY,
  customer_id  INT REFERENCES customers(id) ON DELETE CASCADE,
  case_id      INT REFERENCES cases(id) ON DELETE SET NULL,
  event        TEXT NOT NULL,
  channel      TEXT NOT NULL CHECK (channel IN ('email','whatsapp')),
  to_addr      TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL CHECK (status IN ('sending','sent','failed')),
  error        TEXT NOT NULL DEFAULT '',
  dedupe       TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS notify_dedupe_uq ON notify_log(dedupe, channel) WHERE dedupe IS NOT NULL;
CREATE INDEX IF NOT EXISTS notify_customer_idx ON notify_log(customer_id, created_at DESC);

-- Emails from the shared mailbox (or uploaded / pasted), waiting to become cases.
CREATE TABLE IF NOT EXISTS inbox_items (
  id               SERIAL PRIMARY KEY,
  message_id       TEXT UNIQUE,
  source           TEXT NOT NULL DEFAULT 'imap' CHECK (source IN ('imap','upload','paste','demo')),
  from_addr        TEXT NOT NULL DEFAULT '',
  from_name        TEXT NOT NULL DEFAULT '',
  subject          TEXT NOT NULL DEFAULT '',
  received_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  body             TEXT NOT NULL DEFAULT '',
  files            JSONB NOT NULL DEFAULT '[]',
  extracted        JSONB NOT NULL DEFAULT '{}',
  kind             TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('notice','lien','followup','other')),
  read_by          TEXT NOT NULL DEFAULT 'rules',
  bank_account_id  INT REFERENCES bank_accounts(id) ON DELETE SET NULL,
  customer_id      INT REFERENCES customers(id) ON DELETE SET NULL,
  match_case_id    INT REFERENCES cases(id) ON DELETE SET NULL,
  match_reason     TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','converted','linked','ignored')),
  case_id          INT REFERENCES cases(id) ON DELETE SET NULL,
  note             TEXT NOT NULL DEFAULT '',
  handled_by       INT REFERENCES users(id) ON DELETE SET NULL,
  handled_at       TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inbox_status_idx ON inbox_items(status, received_at DESC);

-- A bank's list of holds (lien / debit freeze) checked against our cases.
CREATE TABLE IF NOT EXISTS recon_runs (
  id           SERIAL PRIMARY KEY,
  bank_name    TEXT NOT NULL,
  file_name    TEXT NOT NULL DEFAULT '',
  as_of        DATE NOT NULL DEFAULT current_date,
  columns      JSONB NOT NULL DEFAULT '{}',
  counts       JSONB NOT NULL DEFAULT '{}',
  uploaded_by  INT REFERENCES users(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS recon_rows (
  id               SERIAL PRIMARY KEY,
  run_id           INT NOT NULL REFERENCES recon_runs(id) ON DELETE CASCADE,
  row_no           INT,
  account_number   TEXT NOT NULL DEFAULT '',
  amount           NUMERIC(14,2),
  marked_on        DATE,
  ref              TEXT NOT NULL DEFAULT '',
  utr              TEXT NOT NULL DEFAULT '',
  hold_type        TEXT NOT NULL DEFAULT '',
  category         TEXT NOT NULL CHECK (category IN ('ok','amount','not_marked','awaiting','still_held','no_case','unknown_account','missing')),
  bank_account_id  INT REFERENCES bank_accounts(id) ON DELETE SET NULL,
  case_id          INT REFERENCES cases(id) ON DELETE SET NULL,
  note             TEXT NOT NULL DEFAULT '',
  resolved         BOOLEAN NOT NULL DEFAULT false,
  resolved_note    TEXT NOT NULL DEFAULT '',
  resolved_by      INT REFERENCES users(id) ON DELETE SET NULL,
  resolved_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS recon_rows_run_idx ON recon_rows(run_id, category);

-- ---------- v6: mailboxes, sending server and read rules set up in the app (safe to re-run) ----------
CREATE TABLE IF NOT EXISTS mailboxes (
  id             SERIAL PRIMARY KEY,
  name           TEXT NOT NULL,
  host           TEXT NOT NULL,
  port           INT NOT NULL DEFAULT 993,
  tls            BOOLEAN NOT NULL DEFAULT true,
  username       TEXT NOT NULL,
  password_enc   TEXT NOT NULL DEFAULT '',
  folder         TEXT NOT NULL DEFAULT 'INBOX',
  poll_minutes   INT NOT NULL DEFAULT 5 CHECK (poll_minutes BETWEEN 1 AND 1440),
  only_rules     BOOLEAN NOT NULL DEFAULT true,
  mark_read      BOOLEAN NOT NULL DEFAULT false,
  backfill_days  INT NOT NULL DEFAULT 3 CHECK (backfill_days BETWEEN 0 AND 90),
  active         BOOLEAN NOT NULL DEFAULT true,
  uid_validity   TEXT,
  last_uid       BIGINT,
  last_checked_at TIMESTAMPTZ,
  last_error     TEXT NOT NULL DEFAULT '',
  last_counts    JSONB NOT NULL DEFAULT '{}',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mail_rules (
  id              SERIAL PRIMARY KEY,
  name            TEXT NOT NULL,
  active          BOOLEAN NOT NULL DEFAULT true,
  mailbox_id      INT REFERENCES mailboxes(id) ON DELETE CASCADE,   -- empty = every mailbox
  from_list       TEXT[] NOT NULL DEFAULT '{}',                       -- addresses or @domains, any can match
  subject_list    TEXT[] NOT NULL DEFAULT '{}',                       -- words the subject contains, any can match (* = anything)
  body_list       TEXT[] NOT NULL DEFAULT '{}',                       -- optional words the email text contains
  kind            TEXT NOT NULL DEFAULT 'auto' CHECK (kind IN ('auto','notice','lien','followup')),
  platform        TEXT NOT NULL DEFAULT '',
  labels          JSONB NOT NULL DEFAULT '{}',                        -- field -> label text in the email, e.g. {"caseNo":"Acknowledgement No|Ack No"}
  priority        INT NOT NULL DEFAULT 100,
  matched_count   INT NOT NULL DEFAULT 0,
  last_matched_at TIMESTAMPTZ,
  created_by      INT REFERENCES users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS smtp_config (
  id            INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  host          TEXT NOT NULL DEFAULT '',
  port          INT NOT NULL DEFAULT 587,
  secure        BOOLEAN NOT NULL DEFAULT false,
  username      TEXT NOT NULL DEFAULT '',
  password_enc  TEXT NOT NULL DEFAULT '',
  from_addr     TEXT NOT NULL DEFAULT '',
  updated_by    INT REFERENCES users(id) ON DELETE SET NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS mailbox_id INT REFERENCES mailboxes(id) ON DELETE SET NULL;
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS rule_id INT REFERENCES mail_rules(id) ON DELETE SET NULL;

-- ---------- v7: emails are claimed, checked and approved before anything is applied (safe to re-run) ----------
ALTER TABLE inbox_items DROP CONSTRAINT IF EXISTS inbox_items_status_check;
ALTER TABLE inbox_items ADD CONSTRAINT inbox_items_status_check CHECK (status IN ('new','pending','converted','linked','ignored'));
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS claim JSONB NOT NULL DEFAULT '{}';          -- the checked details
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS claim_action TEXT NOT NULL DEFAULT '';       -- create | link
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS claim_customer_id INT REFERENCES customers(id) ON DELETE SET NULL;
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS claim_bank_account_id INT REFERENCES bank_accounts(id) ON DELETE SET NULL;
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS claim_case_id INT REFERENCES cases(id) ON DELETE SET NULL;
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS submitted_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS approved_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE inbox_items ADD COLUMN IF NOT EXISTS review_note TEXT NOT NULL DEFAULT '';
-- Rules: only the chosen fields are read, each found by its keywords. auto_others also fills the rest automatically.
ALTER TABLE mail_rules ADD COLUMN IF NOT EXISTS auto_others BOOLEAN NOT NULL DEFAULT true;

-- ---------- v8: Zoho Mail mailboxes read through the Zoho Mail API (shared mailboxes included) (safe to re-run) ----------
ALTER TABLE inbox_items DROP CONSTRAINT IF EXISTS inbox_items_source_check;
ALTER TABLE inbox_items ADD CONSTRAINT inbox_items_source_check CHECK (source IN ('imap','zoho','upload','paste','demo'));
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'imap';              -- imap | zoho
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS zoho JSONB NOT NULL DEFAULT '{}';                -- dc, clientId, accountId, accountEmail, accountName, folderId, folderName, connectedAs
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS zoho_secret_enc TEXT NOT NULL DEFAULT '';        -- client secret, encrypted
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS zoho_refresh_enc TEXT NOT NULL DEFAULT '';       -- refresh token, encrypted
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS last_received BIGINT;                            -- newest Zoho receivedTime read (ms)
