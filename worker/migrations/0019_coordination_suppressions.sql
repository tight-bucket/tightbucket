-- Draft only: backfill local opt-outs and record subsequent insert/update revisions.
CREATE TABLE IF NOT EXISTS coordination_suppression_outbox (
 email TEXT PRIMARY KEY, reason TEXT, revision INTEGER NOT NULL DEFAULT 1,
 acknowledged_revision INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS coordination_optout_insert AFTER INSERT ON optouts BEGIN
 INSERT INTO coordination_suppression_outbox(email,reason,revision,acknowledged_revision)
 VALUES(NEW.email,NEW.source,1,0)
 ON CONFLICT(email) DO UPDATE SET reason=excluded.reason,revision=revision+1;
END;
CREATE TRIGGER IF NOT EXISTS coordination_optout_update AFTER UPDATE ON optouts BEGIN
 INSERT INTO coordination_suppression_outbox(email,reason,revision,acknowledged_revision)
 VALUES(NEW.email,NEW.source,1,0)
 ON CONFLICT(email) DO UPDATE SET reason=excluded.reason,revision=revision+1;
END;
INSERT OR IGNORE INTO coordination_suppression_outbox(email,reason) SELECT email,source FROM optouts;
