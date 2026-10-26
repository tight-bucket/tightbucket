-- One row per Whop membership a member holds. People commonly hold several at once (the Free pass plus a paid plan,
-- or the old and new plan during an upgrade/downgrade). The member's plan is always the highest-ranked LIVE row,
-- so a lower-tier event can't downgrade a payer and the end of one membership never cancels another.
CREATE TABLE IF NOT EXISTS memberships (
  whop_membership_id TEXT PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id),
  plan TEXT NOT NULL,                -- free | pro | agency
  status TEXT NOT NULL,              -- active | ended
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_memberships_member ON memberships(member_id, status);

-- Backfill from the single membership id we tracked before.
INSERT OR IGNORE INTO memberships (whop_membership_id, member_id, plan, status)
  SELECT whop_membership_id, id, COALESCE(plan, 'free'),
         CASE WHEN status IN ('active','trialing','past_due') THEN 'active' ELSE 'ended' END
  FROM members WHERE whop_membership_id IS NOT NULL;
