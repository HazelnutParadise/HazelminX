-- 0024: purpose level of nodes and project environments (ticket 017.6,
-- addendum 03 mechanism three, ROB-005). Empty means nobody labelled it:
-- no badge is shown and no confirmation changes. Existing rows start empty.
ALTER TABLE nodes ADD COLUMN purpose TEXT NOT NULL DEFAULT ''
    CHECK (purpose IN ('', 'production', 'test', 'experimental'));
ALTER TABLE project_environments ADD COLUMN purpose TEXT NOT NULL DEFAULT ''
    CHECK (purpose IN ('', 'production', 'test', 'experimental'));
