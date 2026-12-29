-- TightBucket tenant pool (additive; drop-in worker/migrations/0019_tenant_pool.sql).
-- Two-level shells: a `members` shell (pool_tier 'free' = member-only,
-- 'paid' = member + pre-bound workspace shell below). workspaces.owner_member_id
-- is NOT NULL UNIQUE, so a paid shell is a member row + workspace row +
-- owner workspace_members row, all pool_state='unclaimed'. Legacy rows keep
-- pool_state=''. See tenant-flows/06-tightbucket-flow.md.
--
-- NOTE for the paid-pair reap: workspace_members.workspace_id has ON DELETE
-- CASCADE, but its member_id FK does not cascade — delete workspace_members
-- rows first, then the workspace, then the member (code/tightbucket-tenants.mjs
-- reapShells does exactly this order).

ALTER TABLE members ADD COLUMN pool_tier TEXT NOT NULL DEFAULT '';
ALTER TABLE members ADD COLUMN pool_state TEXT NOT NULL DEFAULT '';
ALTER TABLE members ADD COLUMN pool_claim_ref TEXT NOT NULL DEFAULT '';
ALTER TABLE members ADD COLUMN pool_precreated_at TEXT NOT NULL DEFAULT '';

ALTER TABLE workspaces ADD COLUMN pool_tier TEXT NOT NULL DEFAULT '';
ALTER TABLE workspaces ADD COLUMN pool_state TEXT NOT NULL DEFAULT '';
ALTER TABLE workspaces ADD COLUMN pool_precreated_at TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_members_pool
  ON members(pool_state, pool_tier, created_at);
CREATE INDEX IF NOT EXISTS idx_workspaces_pool
  ON workspaces(pool_state, pool_tier, created_at);
