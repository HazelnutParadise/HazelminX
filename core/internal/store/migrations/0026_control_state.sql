-- 0026: the control generation (ticket 090.1, decision 0040).
--
-- One row: the version of this Core's right to command nodes. Every job is
-- stamped with it when submitted; an agent refuses a step whose generation
-- is below the highest it has journaled. A takeover (start flag) replaces it
-- with a larger value. superseded_at is set when a node refused a step that
-- carried the current generation: a newer Core has taken over, and this one
-- stops sending work to nodes until an operator takes over again.
CREATE TABLE control_state (
    id                 INTEGER PRIMARY KEY CHECK (id = 1),
    generation         INTEGER NOT NULL CHECK (generation >= 1),
    taken_over_at      TEXT NOT NULL,          -- UTC RFC 3339, nine fraction digits
    superseded_at      TEXT,
    superseded_by_node TEXT NOT NULL DEFAULT '' -- fingerprint of the node that refused
) STRICT;
INSERT INTO control_state (id, generation, taken_over_at)
VALUES (1, 1, strftime('%Y-%m-%dT%H:%M:%S', 'now') || '.000000000Z');

-- The generation each node has accepted a step of, as far as this Core
-- knows: below the current one, the node is sent a read-only re-check on
-- its next connection so it journals the new generation.
CREATE TABLE node_control_claims (
    node       TEXT PRIMARY KEY,               -- node fingerprint
    generation INTEGER NOT NULL,
    claimed_at TEXT NOT NULL
) STRICT;
