-- Build step 5: "Get this fixed". A store owner asks for help from their report; after they confirm by email, the
-- request goes to one Leads Pro subscriber that covers their country. TightBucket does no fix labour itself.
CREATE TABLE warm_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,     -- sha-256 of the confirm token (the token itself is only in the email)
  domain TEXT NOT NULL,
  audit_slug TEXT,
  email TEXT NOT NULL,
  name TEXT,
  country TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'unconfirmed', -- unconfirmed | waiting | routed | expired
  workspace_id INTEGER,
  created_at TEXT DEFAULT (datetime('now')),
  confirmed_at TEXT,
  routed_at TEXT
);
CREATE INDEX idx_warm_status ON warm_requests(status, created_at);
CREATE INDEX idx_warm_ws ON warm_requests(workspace_id, routed_at);
CREATE INDEX idx_warm_domain ON warm_requests(domain, status);
CREATE INDEX idx_warm_email ON warm_requests(email);
