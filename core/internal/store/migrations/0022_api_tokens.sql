-- 0022: API tokens and the account time zone (ticket 015.1).
--
-- A token belongs to the account that created it and carries its own list of
-- role grants, never more than that account holds. Only a hash of the token
-- is stored; hint is its last four characters, for telling tokens apart.
CREATE TABLE api_tokens (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name         TEXT NOT NULL,          -- what the token is for
    token_hash   TEXT NOT NULL UNIQUE,   -- SHA-256, hex
    hint         TEXT NOT NULL,
    grants       TEXT NOT NULL,          -- JSON [{"role":…,"scope":{"kind":…,"id":…}}]
    created_at   TEXT NOT NULL,          -- UTC RFC 3339, nine fraction digits
    expires_at   TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at   TEXT,
    revoked_by   TEXT NOT NULL DEFAULT '',
    revoke_reason TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX api_tokens_user_idx ON api_tokens (user_id, created_at);

-- IANA name such as Asia/Taipei; empty means "use the browser's".
ALTER TABLE users ADD COLUMN time_zone TEXT NOT NULL DEFAULT '';
