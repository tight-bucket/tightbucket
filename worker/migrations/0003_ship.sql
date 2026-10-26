-- 0003: production hardening (TightBucket launch).

-- Outbound touch lifecycle: queued → sent | failed | skipped, driven by the outbox row that carries it.
ALTER TABLE outbox ADD COLUMN touch_id INTEGER;
CREATE INDEX idx_outbox_touch ON outbox(touch_id);

-- Bot opt-out (promised on /bot): domains we never audit again.
CREATE TABLE bot_optouts (
  domain TEXT PRIMARY KEY,
  source TEXT,                        -- email | cockpit
  created_at TEXT DEFAULT (datetime('now'))
);

-- Data deletion log (Privacy policy: "delete my data"). Stores a hash only, never the address.
CREATE TABLE deletion_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email_sha256 TEXT NOT NULL,
  rows_deleted INTEGER,
  created_at TEXT DEFAULT (datetime('now'))
);

-- Shopify: expiring offline tokens (1h) are stored AES-GCM encrypted with their expiry; billing state.
ALTER TABLE shopify_shops ADD COLUMN token_expires_at TEXT;
ALTER TABLE shopify_shops ADD COLUMN subscription_id TEXT;
ALTER TABLE shopify_shops ADD COLUMN email TEXT;
ALTER TABLE shopify_shops ADD COLUMN domain TEXT;          -- primary storefront host (audited)
ALTER TABLE shopify_shops ADD COLUMN last_score INTEGER;
ALTER TABLE shopify_shops ADD COLUMN last_slug TEXT;
ALTER TABLE shopify_shops ADD COLUMN last_run TEXT;

-- Retention sweeps need these.
CREATE INDEX idx_audits_created ON audits(created_at);
CREATE INDEX idx_errors_at ON errors(at);
