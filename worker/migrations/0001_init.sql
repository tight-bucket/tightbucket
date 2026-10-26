-- TightBucket: D1 schema v1
-- D1 is the source of truth. Page views go to Cloudflare Web Analytics, NOT here (100k writes/day cap).

CREATE TABLE companies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL UNIQUE,
  name TEXT,
  audience TEXT CHECK (audience IN ('ecom','saas','sales','agency')),
  source TEXT,                       -- ats | hn | funding | compare | manual | instant
  icp_fit REAL DEFAULT 0.5,
  priority REAL DEFAULT 0,
  status TEXT DEFAULT 'new',         -- new | queued | contacted | customer | partner | retired
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_companies_priority ON companies(status, priority DESC);

CREATE TABLE signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  type TEXT NOT NULL,                -- hiring_sales | hiring_cs | hiring_ecom | funded | launched | no_dmarc | slow_mobile | stated_pain
  strength REAL DEFAULT 0.5,
  detail TEXT,
  evidence_url TEXT,
  seen_at TEXT DEFAULT (datetime('now')),
  UNIQUE(company_id, type, detail)
);

CREATE TABLE audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  company_id INTEGER REFERENCES companies(id),
  domain TEXT NOT NULL,
  url TEXT NOT NULL,
  module TEXT NOT NULL,
  score INTEGER,
  checks_version TEXT,
  facts_json TEXT,
  summary TEXT,
  source TEXT,                       -- instant | auto | compare | member | api | monitor
  member_id INTEGER,                 -- requesting member (white-label owner for agency)
  created_at TEXT DEFAULT (datetime('now')),
  opened_at TEXT,
  open_count INTEGER DEFAULT 0
);
CREATE INDEX idx_audits_domain ON audits(domain, created_at DESC);

CREATE TABLE findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id INTEGER NOT NULL REFERENCES audits(id),
  check_id TEXT NOT NULL,
  title TEXT,
  pass INTEGER NOT NULL,
  severity TEXT,
  metric TEXT,
  evidence TEXT,
  fix TEXT
);
CREATE INDEX idx_findings_audit ON findings(audit_id);
CREATE INDEX idx_findings_check ON findings(check_id, pass);

CREATE TABLE contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id),
  kind TEXT DEFAULT 'buyer',         -- buyer | partner
  name TEXT,
  role TEXT,
  linkedin_url TEXT,
  email TEXT,
  email_source TEXT,                 -- site | hunter | manual
  verified INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_contacts_company ON contacts(company_id);
CREATE INDEX idx_contacts_email ON contacts(email);

CREATE TABLE touches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id),
  contact_id INTEGER REFERENCES contacts(id),
  channel TEXT NOT NULL,             -- linkedin | email
  step INTEGER NOT NULL DEFAULT 1,
  variant TEXT,
  audit_slug TEXT,
  body TEXT,
  status TEXT DEFAULT 'queued',      -- queued | sent | accepted | replied | positive | skipped
  queued_for TEXT,                   -- YYYY-MM-DD
  sent_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_touches_queue ON touches(queued_for, status);

CREATE TABLE members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  whop_user_id TEXT UNIQUE,
  whop_membership_id TEXT,
  email TEXT,
  name TEXT,
  plan TEXT DEFAULT 'free',          -- free | pro | agency
  status TEXT DEFAULT 'active',      -- active | trialing | past_due | inactive
  audience TEXT,
  branding_json TEXT,                -- agency white-label: {name, logoUrl, color}
  ref_code TEXT UNIQUE,
  referred_by TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_members_email ON members(email);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  whop_payment_id TEXT UNIQUE,
  member_id INTEGER,
  amount_cents INTEGER,
  currency TEXT,
  status TEXT,
  plan_id TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  webhook_id TEXT NOT NULL UNIQUE,   -- idempotency (Whop retries with same webhook-id)
  type TEXT,
  payload_json TEXT,
  received_at TEXT DEFAULT (datetime('now')),
  processed_at TEXT,
  error TEXT
);

CREATE TABLE monitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id),
  url TEXT NOT NULL,
  domain TEXT NOT NULL,
  module TEXT NOT NULL,
  last_score INTEGER,
  last_slug TEXT,
  last_run TEXT,
  active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE usage (
  key TEXT NOT NULL,                 -- e.g. ip:1.2.3.4:instant | member:12:audit | hunter
  period TEXT NOT NULL,              -- YYYY-MM-DD or YYYY-MM
  count INTEGER DEFAULT 0,
  PRIMARY KEY (key, period)
);

CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,                -- audit | enrich | rescan | ...
  payload_json TEXT,
  status TEXT DEFAULT 'pending',     -- pending | running | done | failed
  attempts INTEGER DEFAULT 0,
  run_after TEXT DEFAULT (datetime('now')),
  last_error TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX idx_jobs_pending ON jobs(status, run_after);

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  body_html TEXT,
  class TEXT NOT NULL,               -- transactional | reply | digest | nurture | cold
  priority INTEGER DEFAULT 5,        -- lower = sooner
  thread_id TEXT,
  in_reply_to TEXT,
  references_hdr TEXT,
  status TEXT DEFAULT 'pending',     -- pending | sent | failed | skipped
  send_after TEXT DEFAULT (datetime('now')),
  contact_id INTEGER,
  member_id INTEGER,
  gmail_message_id TEXT,
  error TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  sent_at TEXT
);
CREATE INDEX idx_outbox_pending ON outbox(status, priority, send_after);
CREATE INDEX idx_outbox_sent ON outbox(status, sent_at);

CREATE TABLE email_threads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gmail_message_id TEXT UNIQUE,
  gmail_thread_id TEXT,
  rfc_message_id TEXT,
  from_email TEXT,
  subject TEXT,
  snippet TEXT,
  contact_id INTEGER,
  member_id INTEGER,
  intent TEXT,                       -- interested | pricing | link_request | not_now | unsubscribe | wrong_person | question | other
  draft_id TEXT,
  suggested_reply TEXT,
  status TEXT DEFAULT 'new',         -- new | drafted | sent | skipped | auto
  received_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE optouts (
  email TEXT PRIMARY KEY,
  at TEXT DEFAULT (datetime('now')),
  source TEXT
);

CREATE TABLE pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,                -- problem | benchmark | alternative
  slug TEXT NOT NULL UNIQUE,
  template_id TEXT,
  title TEXT,
  data_json TEXT,
  status TEXT DEFAULT 'draft',       -- draft | approved | published
  indexable INTEGER DEFAULT 1,
  published_at TEXT
);

CREATE TABLE shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id INTEGER,
  channel TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE compares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id INTEGER,
  competitor_domain TEXT,
  competitor_slug TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE badges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL UNIQUE,
  score INTEGER,
  slug TEXT,
  module TEXT,
  issued_at TEXT DEFAULT (datetime('now')),
  active INTEGER DEFAULT 1
);

CREATE TABLE referrals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  referrer_member_id INTEGER,
  referred_member_id INTEGER UNIQUE,
  status TEXT DEFAULT 'signed_up',   -- signed_up | activated | rewarded
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE partners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT,                         -- agency | newsletter | tool | community
  name TEXT,
  url TEXT,
  contact_id INTEGER,
  terms TEXT,
  status TEXT DEFAULT 'prospect',    -- prospect | pitched | active | declined
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE community_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT,
  url TEXT NOT NULL UNIQUE,
  title TEXT,
  module TEXT,
  matched_terms TEXT,
  suggested_answer TEXT,
  status TEXT DEFAULT 'new',         -- new | answered | skipped
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE content_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,             -- linkedin | x | newsletter
  body TEXT NOT NULL,
  status TEXT DEFAULT 'draft',       -- draft | scheduled | posted | failed
  scheduled_for TEXT,
  posted_ref TEXT,
  source_ref TEXT,
  error TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE attribution (
  member_id INTEGER PRIMARY KEY,
  first_touch TEXT,
  last_touch TEXT,
  utm_json TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE ats_boards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,            -- greenhouse | lever | ashby
  slug TEXT NOT NULL,
  company_name TEXT,
  domain TEXT,
  last_polled TEXT,
  active INTEGER DEFAULT 1,
  UNIQUE(provider, slug)
);

CREATE TABLE data_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period TEXT NOT NULL UNIQUE,       -- YYYY-MM
  stats_json TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE errors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT,
  message TEXT,
  at TEXT DEFAULT (datetime('now'))
);
