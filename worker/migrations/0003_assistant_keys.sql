-- Rolodex — assistant access keys.
-- A key lets an AI assistant (through the Worker's /mcp/<key> connector) read a short roster and SEND proposals.
-- It cannot save people, read notes or private items, or touch photos. Only the SHA-256 hash is stored.
CREATE TABLE assistant_keys (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_hash     TEXT NOT NULL UNIQUE,
  label        TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at   INTEGER
);
CREATE INDEX idx_assistant_keys_user ON assistant_keys(user_id);
