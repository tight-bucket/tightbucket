-- Tenant workspaces: every Pro / Agency / Fix Sprint buyer gets one, created by the Whop webhook at purchase and
-- handed over by email (one-time sign-in link) and inside the Whop app. The workspace's data (sites, monitors,
-- reports, branding, API key, usage) is the owner's member account; teammates are invited by email and act on it.
CREATE TABLE IF NOT EXISTS workspaces (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,                         -- /app/w/<slug>/
  name TEXT NOT NULL,
  owner_member_id INTEGER NOT NULL UNIQUE REFERENCES members(id),
  sprint_status TEXT,                                -- NULL | intake | scheduled | in_progress | delivered
  sprint_notes TEXT,                                 -- written by the TightBucket team in the cockpit, shown to the client
  sprint_updated_at TEXT,
  handed_over_at TEXT,                               -- last handover email queued
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL REFERENCES members(id),
  role TEXT NOT NULL DEFAULT 'member',               -- owner | member
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (workspace_id, member_id)
);
CREATE INDEX IF NOT EXISTS idx_wsm_member ON workspace_members(member_id);
CREATE TABLE IF NOT EXISTS workspace_invites (
  id INTEGER PRIMARY KEY,
  workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT NOT NULL,                               -- lowercased
  invited_by INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at TEXT,
  UNIQUE (workspace_id, email)
);
CREATE INDEX IF NOT EXISTS idx_wsi_email ON workspace_invites(email);
