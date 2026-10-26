-- The plan an owner-comped account keeps no matter what Whop says. Once a comped portal account is linked to a Whop
-- user (Sign in with Whop), that user's membership webhooks also reach it; the comp plan is the floor they can't
-- go below (a cancelled purchase falls back to the comp, not to free/inactive).
ALTER TABLE members ADD COLUMN comp_plan TEXT;
UPDATE members SET comp_plan = plan WHERE comped = 1 AND comp_plan IS NULL;
