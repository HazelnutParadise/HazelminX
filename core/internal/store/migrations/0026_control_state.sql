-- 0026: the control generation (ticket 090.1, decision 0040).
--
-- One row: the version of this Core's right to command nodes. Every job is
-- stamped with it when submitted; an agent refuses a step whose generation
-- is below the highest it has journaled. A takeover (start flag) replaces it
-- with a larger value.
CREATE TABLE control_state (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    generation    INTEGER NOT NULL CHECK (generation >= 1),
    taken_over_at TEXT NOT NULL            -- UTC RFC 3339, nine fraction digits
) STRICT;
INSERT INTO control_state (id, generation, taken_over_at)
VALUES (1, 1, strftime('%Y-%m-%dT%H:%M:%S', 'now') || '.000000000Z');

-- What this Core knows about each node and the generation.
--
-- claimed_generation: the highest generation the node accepted a step of.
-- Below the current one, the node is sent a read-only re-check on its next
-- connection so that it journals the new generation.
--
-- refused_generation: the generation of ours the node refused as stale. When
-- it equals the current generation, the node has accepted work from a newer
-- Core, and this one sends it nothing until an operator takes over again.
-- The mark is per node: one node's answer does not stop work for the others.
CREATE TABLE node_control (
    node               TEXT PRIMARY KEY,   -- node fingerprint
    claimed_generation INTEGER NOT NULL DEFAULT 0,
    claimed_at         TEXT,
    refused_generation INTEGER NOT NULL DEFAULT 0,
    refused_at         TEXT
) STRICT;
