-- Leads Pro embeddable audit widget (after step 7): an agency puts a two-line snippet on its own site; visitors audit
-- their store there, see the result under the agency's brand, and the agency gets the lead. leads/widget.ts.
CREATE TABLE IF NOT EXISTS widgets (
  workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id),
  wkey TEXT NOT NULL UNIQUE,                  -- public id in the snippet; rotating it breaks old copies
  domains TEXT NOT NULL DEFAULT '',           -- sites allowed to show it ("agency.com,www.agency.com"); '' = not live
  module TEXT NOT NULL DEFAULT 'ecom',        -- which audit visitors run
  gate TEXT NOT NULL DEFAULT 'email',         -- email: an email address before the result | none: result straight away
  heading TEXT,                               -- the line above the form
  cta_label TEXT,                             -- the agency's button under the result ("Book a call")
  cta_url TEXT,                               -- where it goes (https only)
  color TEXT,                                 -- button colour (#rrggbb)
  notify INTEGER NOT NULL DEFAULT 1,          -- email the owner for each lead that left an address
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS widget_leads (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL,
  site TEXT NOT NULL,                         -- the domain the visitor audited
  email TEXT,                                 -- NULL when the widget doesn't ask
  name TEXT,
  score INTEGER,
  report_slug TEXT,
  page TEXT,                                  -- the agency page it was embedded on (Referer origin), if sent
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_widget_leads_ws ON widget_leads(workspace_id, created_at);
