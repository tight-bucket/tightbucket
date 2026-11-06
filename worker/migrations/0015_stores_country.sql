-- Leads packs filter stores by country and freshness. Without an index every pack reads the whole table (about 55k rows
-- once the harvest has done its first pass), so 50 Monday packs would read ~2.75M rows: over TightBucket's 20% share of
-- D1's 5M daily reads. With it, a pack reads only fresh stores in its countries. Cost: about one extra billed write per
-- harvested store (the harvest's UPDATE sets country), ~620-1,240 a day, inside the 20% write share.
CREATE INDEX IF NOT EXISTS idx_stores_country ON stores(country, audited_at);
