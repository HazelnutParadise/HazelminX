-- 0028: a deployment that brought back an earlier revision on purpose
-- (ticket 046.2) records which deployment it restored, and carries that
-- deployment's revision. So a revision can now appear in more than one
-- row: the column loses its UNIQUE, which SQLite can only do by rebuilding
-- the table. Nothing references compose_deployments. Rows keep their
-- order (rowid), which "the deployment before this one" relies on.
CREATE TABLE compose_deployments_v3 (
    id               TEXT PRIMARY KEY,
    unit_id          TEXT    NOT NULL REFERENCES compose_units(id) ON DELETE CASCADE,
    unit_version     INTEGER NOT NULL,
    compose_project  TEXT    NOT NULL,
    revision         TEXT    NOT NULL,
    manifest_digest  TEXT    NOT NULL,
    node_id          TEXT    NOT NULL REFERENCES nodes(id) ON DELETE RESTRICT,
    engine_env_id    TEXT    NOT NULL,
    job_id           TEXT    NOT NULL UNIQUE,
    plan_id          TEXT    NOT NULL DEFAULT '',
    state            TEXT    NOT NULL CHECK (state IN ('running', 'succeeded', 'failed')),
    result           TEXT    NOT NULL DEFAULT '{}',
    error_code       TEXT    NOT NULL DEFAULT '',
    error_message    TEXT    NOT NULL DEFAULT '',
    created_by       TEXT    NOT NULL,
    started_at       TEXT    NOT NULL,
    finished_at      TEXT,
    source_repo      TEXT    NOT NULL DEFAULT '',  -- GitHub full name or URL without credentials
    source_ref       TEXT    NOT NULL DEFAULT '',
    source_commit    TEXT    NOT NULL DEFAULT '',  -- 40 hex characters
    rolled_back_to   TEXT    NOT NULL DEFAULT '',  -- the deployment a failed one was rolled back to
    restored_from    TEXT    NOT NULL DEFAULT ''   -- the deployment this one brought back on purpose
) STRICT;
INSERT INTO compose_deployments_v3 (rowid, id, unit_id, unit_version, compose_project, revision, manifest_digest, node_id,
    engine_env_id, job_id, plan_id, state, result, error_code, error_message, created_by, started_at, finished_at,
    source_repo, source_ref, source_commit, rolled_back_to)
SELECT rowid, id, unit_id, unit_version, compose_project, revision, manifest_digest, node_id,
    engine_env_id, job_id, plan_id, state, result, error_code, error_message, created_by, started_at, finished_at,
    source_repo, source_ref, source_commit, rolled_back_to
FROM compose_deployments ORDER BY rowid;

DROP TABLE compose_deployments;
ALTER TABLE compose_deployments_v3 RENAME TO compose_deployments;
CREATE INDEX compose_deployments_unit ON compose_deployments (unit_id, started_at);
CREATE INDEX compose_deployments_node ON compose_deployments (node_id, state);
CREATE INDEX compose_deployments_revision ON compose_deployments (revision);
