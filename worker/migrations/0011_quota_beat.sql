-- Frequent-cron heartbeat stored on today's quota row: written by the same 30-minute statement that saves the
-- quota meter and Cloudflare's numbers, so the heartbeat costs no billed write of its own.
ALTER TABLE quota_daily ADD COLUMN beat TEXT;
