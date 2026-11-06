-- The store's own title and description (<= 300 chars) for keyword search in Leads; the niche label is a coarse hint.
ALTER TABLE stores ADD COLUMN about TEXT;
