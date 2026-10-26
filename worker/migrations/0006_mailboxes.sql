-- Multi-mailbox sending lanes (Gmail API + SMTP/IMAP mailboxes such as inbox.lv).
-- outbox.mailbox: the lane that must send this row (sticky per thread); NULL = "Gmail, or any fallback lane".
-- On send it is set to the lane actually used, so per-lane caps and reputation are measured on real sends.
ALTER TABLE outbox ADD COLUMN mailbox TEXT;
-- Our own Message-ID for SMTP sends: follow-ups and replies thread on it (In-Reply-To / References).
ALTER TABLE outbox ADD COLUMN rfc_message_id TEXT;

-- Inbound replies remember which mailbox they arrived in, so the answer leaves from the same address.
ALTER TABLE email_threads ADD COLUMN mailbox TEXT;
ALTER TABLE email_threads ADD COLUMN references_hdr TEXT;

-- Contact provenance: where the address was published (CASL/GDPR legitimate-interest record) and how good it is
-- for a first touch (3 = a named person, 2 = founder/hello-style inbox, 1 = generic info/contact, 0 = support-ish).
ALTER TABLE contacts ADD COLUMN source_url TEXT;
ALTER TABLE contacts ADD COLUMN quality INTEGER DEFAULT 1;
