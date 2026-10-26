-- Shopify app installs (integrations/shopify-app shares this D1 database).
CREATE TABLE shopify_shops (
  shop TEXT PRIMARY KEY,
  access_token TEXT,
  scope TEXT,
  state TEXT,
  plan TEXT DEFAULT 'free',
  installed_at TEXT,
  uninstalled_at TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
