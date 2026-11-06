-- TightBucket Leads (member app, /app/w/<slug>/leads): weekly packs of harvested stores with proven, evidenced problems.
-- Failing checks that are not low severity, as ",email.spf,ecom.returns,": a lead needs one of these (a DMARC policy that
-- only monitors is true but not worth a stranger's attention), so packs pick candidates in SQL without unpacking findings.
ALTER TABLE stores ADD COLUMN hard_fails TEXT;
-- One row per workspace: what the agency sells and where.
CREATE TABLE IF NOT EXISTS lead_prefs (
  workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id),
  countries TEXT NOT NULL DEFAULT '',          -- "US,CA": ISO 3166 alpha-2, as on the store's /meta.json
  niches TEXT NOT NULL DEFAULT '',             -- "" = any niche, else "beauty,health"
  services TEXT NOT NULL DEFAULT 'email,seo,cro', -- what the agency fixes (leads/plan.ts SERVICES)
  keyword TEXT,                                -- optional, matched in the store's own title and description
  sender TEXT,                                 -- the name openers are signed with
  terms_at TEXT,                               -- when the owner accepted the honest-use terms (no pack before that)
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Every lead a workspace has received. A store is never delivered twice to the same workspace.
CREATE TABLE IF NOT EXISTS lead_deliveries (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL,
  domain TEXT NOT NULL,
  week TEXT NOT NULL,                          -- ISO week of the pack, "2026-W45"
  lead_json TEXT NOT NULL,                     -- the lead finding at delivery: checkId, title, severity, metric, evidence, fix
  also TEXT NOT NULL DEFAULT '',               -- other proven, not-low failing check ids
  status TEXT NOT NULL DEFAULT 'new',          -- new | contacted | replied | won | skip
  report_slug TEXT,                            -- white-label report made from the evidence (audits.slug)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (workspace_id, domain)
);
-- "How many subscribers got this store lately" (a store goes to at most 3 workspaces in 30 days).
CREATE INDEX IF NOT EXISTS idx_lead_deliveries_domain ON lead_deliveries(domain, created_at);
-- Leads Pro: a 30-day exclusive claim. While it runs, no other workspace is sent the store.
CREATE TABLE IF NOT EXISTS lead_claims (
  domain TEXT PRIMARY KEY,
  workspace_id INTEGER NOT NULL,
  until TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lead_claims_ws ON lead_claims(workspace_id, until);
