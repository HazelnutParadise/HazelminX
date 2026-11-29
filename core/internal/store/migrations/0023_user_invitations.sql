-- 0023: invitations to create an account (ticket 015.2).
--
-- An owner prepares an account's roles and gets a one-time link; the invited
-- person chooses the username and password. Only a hash of the link's token
-- is stored. Re-sending replaces the hash, so the earlier link stops working.
CREATE TABLE user_invitations (
    id               TEXT PRIMARY KEY,
    token_hash       TEXT NOT NULL UNIQUE,   -- SHA-256, hex
    label            TEXT NOT NULL,          -- who it is for, as the inviter wrote it
    grants           TEXT NOT NULL,          -- JSON [{"role":…,"scope":{"kind":…,"id":…}}]
    created_by       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at       TEXT NOT NULL,          -- UTC RFC 3339, nine fraction digits
    expires_at       TEXT NOT NULL,
    sent_count       INTEGER NOT NULL DEFAULT 1,
    last_sent_at     TEXT NOT NULL,
    accepted_at      TEXT,
    accepted_user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
    revoked_at       TEXT,
    revoked_by       TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX user_invitations_created_idx ON user_invitations (created_at);
