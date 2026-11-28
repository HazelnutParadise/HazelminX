-- 0020: a failed Compose deployment records the earlier deployment it was
-- rolled back to (ticket 046); empty when it was not rolled back.
ALTER TABLE compose_deployments ADD COLUMN rolled_back_to TEXT NOT NULL DEFAULT '';
