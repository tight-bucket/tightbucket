-- Store harvest (scripts/harvest, GitHub Actions, daily): Shopify storefronts from the Tranco and CrUX top lists,
-- audited on whole pages. Feeds TightBucket Leads. One index only: every index entry is a billed D1 write.
CREATE TABLE IF NOT EXISTS stores (
  domain TEXT PRIMARY KEY,
  platform TEXT NOT NULL DEFAULT 'shopify',
  rank INTEGER,                 -- best of Tranco rank and CrUX rank bucket
  source TEXT,                  -- tranco | crux | both
  first_seen TEXT NOT NULL DEFAULT (datetime('now')),
  audited_at TEXT,              -- NULL = never audited (first in the queue)
  status TEXT,                  -- ok | closed (password page) | error | optout
  errors INTEGER NOT NULL DEFAULT 0,  -- consecutive failed audits
  error TEXT,
  name TEXT,
  country TEXT,                 -- from the store's public /meta.json
  currency TEXT,
  products INTEGER,
  niche TEXT,
  score INTEGER,
  checks_version TEXT,
  fails TEXT,                   -- ",email.dmarc,ecom.returns," failing check ids, for LIKE filters
  read_full INTEGER,            -- 1 = every audited page was read in full
  findings_z TEXT,              -- packFindings() of every finding, as on audits
  contact_email TEXT,           -- a generic published inbox on the store's own domain, never a person
  contact_url TEXT,             -- the page it was published on
  credit TEXT                   -- third-party builder domain credited on the homepage ("website by ...")
);
CREATE INDEX IF NOT EXISTS idx_stores_due ON stores(audited_at);
