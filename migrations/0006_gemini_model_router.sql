CREATE TABLE IF NOT EXISTS ai_model_health (
  model TEXT PRIMARY KEY CHECK (model IN ('gemini-3.8-flash','gemini-3.6-flash','gemini-3.5-flash')),
  available INTEGER CHECK (available IN (0,1)),
  last_check_at TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  last_error_at TEXT,
  cooldown_until TEXT,
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT
);

ALTER TABLE ai_usage ADD COLUMN usage_known INTEGER NOT NULL DEFAULT 0 CHECK (usage_known IN (0,1));
