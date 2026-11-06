-- Shopify Leak Index (step 7): one row per monthly edition, written by scripts/leak-index/run.ts (Actions),
-- rendered by the Worker at /leak-index/:period. stats_json is growth/leakIndex.ts LeakIndex.
CREATE TABLE IF NOT EXISTS leak_index (
  period TEXT PRIMARY KEY,          -- "2026-11"
  stats_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
