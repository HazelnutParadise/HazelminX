-- 0029: a host's maintenance window (ticket 021.5, SYS-003): a JSON object
-- with days, start, end and timeZone, or '' when none is set. Existing hosts
-- start without one. Scheduled jobs keep their own times in jobs.doc.
ALTER TABLE nodes ADD COLUMN maintenance_window TEXT NOT NULL DEFAULT ''
    CHECK (maintenance_window = '' OR json_valid(maintenance_window));
