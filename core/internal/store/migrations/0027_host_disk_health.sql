-- 0027: disk health readings (ticket 020.3, MON-003).
--
-- The latest SMART / NVMe reading of each node (the privileged executor's
-- JSON: one entry per disk with its state and reason), and the latest
-- failure to get one. A failure keeps the last reading; a new reading
-- clears the failure. health is NULL until a reading arrived.
CREATE TABLE host_disk_health (
    node_id       TEXT PRIMARY KEY REFERENCES nodes(id) ON DELETE RESTRICT,
    health        TEXT,
    collected_at  TEXT,
    received_at   TEXT,
    error_code    TEXT,
    error_message TEXT,
    error_at      TEXT,
    CHECK ((health IS NULL) = (collected_at IS NULL))
) STRICT;
