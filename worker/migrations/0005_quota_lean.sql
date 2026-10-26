-- 0005: quota-lean storage. Every index adds a billed row write to each INSERT/UPDATE that touches it,
-- and every row scanned is a billed read. This migration removes the biggest sources of both.

-- 1) Daily usage meter for the quota governor (lib/quota.ts). One row per UTC day, WITHOUT ROWID: every flush
--    of measured usage (or Cloudflare analytics snapshot) costs exactly one billed row write.
CREATE TABLE IF NOT EXISTS quota_daily (
  day TEXT PRIMARY KEY,           -- YYYY-MM-DD, UTC (matches Cloudflare's quota reset)
  d1r REAL NOT NULL DEFAULT 0,    -- measured by the Worker (D1 meta.rows_read)
  d1w REAL NOT NULL DEFAULT 0,    -- measured (meta.rows_written, index writes included)
  ai REAL NOT NULL DEFAULT 0,     -- measured Workers AI neurons
  cf_d1r REAL, cf_d1w REAL, cf_ai REAL, cf_req REAL,  -- reported by Cloudflare GraphQL analytics
  cf_at TEXT
) WITHOUT ROWID;

-- 2) Findings move onto the audit row: ~38 rows × 3 billed writes per audit become 0 extra rows.
ALTER TABLE audits ADD COLUMN findings_z TEXT;   -- gzip+base64 JSON (legacy rows: 'j:' + plain JSON)
ALTER TABLE audits ADD COLUMN checks TEXT;       -- {"check_id": 1|0}, queryable with json_each()

UPDATE audits SET
  findings_z = 'j:' || (SELECT json_group_array(json_object('checkId', f.check_id, 'title', f.title, 'pass', f.pass,
                 'severity', f.severity, 'metric', f.metric, 'evidence', f.evidence, 'fix', f.fix)) FROM findings f WHERE f.audit_id = audits.id),
  checks = (SELECT json_group_object(f.check_id, f.pass) FROM findings f WHERE f.audit_id = audits.id)
WHERE EXISTS (SELECT 1 FROM findings f WHERE f.audit_id = audits.id);

DROP INDEX IF EXISTS idx_findings_check;
DROP INDEX IF EXISTS idx_findings_audit;
DROP TABLE IF EXISTS findings;

-- 3) Email lookups use lower(email); a plain index on email can't serve them (full scans).
DROP INDEX IF EXISTS idx_contacts_email;
CREATE INDEX IF NOT EXISTS idx_contacts_email_lc ON contacts(lower(email));
DROP INDEX IF EXISTS idx_members_email;
CREATE INDEX IF NOT EXISTS idx_members_email_lc ON members(lower(email));
