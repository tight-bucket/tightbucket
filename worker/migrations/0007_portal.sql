-- Customer portal (/app) + review fixes.
-- outbox.to_email had no index: opt-outs, bounce handling, the "is this a reply to us?" check and data deletion all
-- scanned the whole outbox. Addresses are stored lowercased by enqueue(), so a plain index serves `to_email = ?`.
CREATE INDEX IF NOT EXISTS idx_outbox_to ON outbox(to_email);

-- Portal sign-in for members (Whop OAuth, email link, optional password).
ALTER TABLE members ADD COLUMN password_hash TEXT;                         -- pbkdf2$100000$salt$hash, NULL = no password
ALTER TABLE members ADD COLUMN session_ver INTEGER NOT NULL DEFAULT 0;     -- bump = sign out every device
ALTER TABLE members ADD COLUMN last_link_at INTEGER NOT NULL DEFAULT 0;    -- unix time of the last USED email link (single use)
ALTER TABLE members ADD COLUMN comped INTEGER NOT NULL DEFAULT 0;          -- complimentary plan granted by the owner (not revenue)
