-- 0025: labels on jobs (ticket 017.1): what a job is about beyond its node,
-- so the work centre can filter by project and find jobs by commit or
-- branch. The feature that submits a job sets them; a request cannot.
-- Jobs recorded before this migration have none and are found by neither.
CREATE TABLE job_labels (
    job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    key    TEXT NOT NULL,  -- "project", "environment", "commit", "ref"
    value  TEXT NOT NULL,
    PRIMARY KEY (job_id, key)
) STRICT;
CREATE INDEX job_labels_key_value_idx ON job_labels (key, value);
