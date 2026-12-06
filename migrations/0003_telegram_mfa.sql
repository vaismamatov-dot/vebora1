-- Require a fresh Telegram second factor. Existing password-only sessions are revoked.
ALTER TABLE sessions ADD COLUMN mfa_verified_at TEXT;
ALTER TABLE sessions ADD COLUMN auth_config_hash TEXT;
DELETE FROM sessions;

CREATE TABLE IF NOT EXISTS admin_login_challenges (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES admins(id),
  browser_token_hash TEXT NOT NULL UNIQUE,
  matching_code TEXT NOT NULL,
  telegram_user_id TEXT NOT NULL,
  telegram_message_id INTEGER,
  auth_config_hash TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','expired','consumed','failed','cancelled')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  consumed_at TEXT,
  session_token_hash TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_challenges_admin_date ON admin_login_challenges(admin_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_challenges_expiry ON admin_login_challenges(status,expires_at);
