-- AI support is disabled until a server provider key and explicit owner configuration exist.
CREATE TABLE IF NOT EXISTS ai_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings_json TEXT NOT NULL CHECK (json_valid(settings_json)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT OR IGNORE INTO ai_settings (id, settings_json) VALUES (1, '{"enabled":false,"provider":"openai","model":"","behavior":"Дружелюбно, кратко и профессионально. Помоги выбрать формат сайта и предложи обсудить задачу.","maxOutputTokens":512,"requestLimitPerMinute":6,"dailyRequestLimit":100,"dailyTokenLimit":300000,"dailyBudgetUsd":0,"inputUsdPerMillion":null,"outputUsdPerMillion":null,"retentionDays":30}');
CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  locale TEXT NOT NULL DEFAULT 'ru',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','handoff','closed')),
  lock_token TEXT,
  lock_until TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_status_date ON ai_conversations(status, updated_at DESC);
CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(conversation_id, request_id, role)
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS ai_daily_usage (
  day TEXT PRIMARY KEY,
  requests INTEGER NOT NULL DEFAULT 0,
  reserved_tokens INTEGER NOT NULL DEFAULT 0,
  reserved_microusd INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_microusd INTEGER NOT NULL DEFAULT 0,
  unknown_cost_requests INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ai_usage (
  request_id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES ai_conversations(id) ON DELETE SET NULL,
  day TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('reserved','success','failed')),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  reserved_tokens INTEGER NOT NULL,
  reserved_microusd INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_microusd INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_day ON ai_usage(day, state);
CREATE TABLE IF NOT EXISTS ai_rate_limits (
  scope TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_knowledge (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'faq',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS ai_lead_drafts (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','confirmed')),
  expires_at TEXT NOT NULL,
  lead_id INTEGER REFERENCES leads(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_drafts_conversation ON ai_lead_drafts(conversation_id, created_at);
INSERT OR IGNORE INTO ai_knowledge(id,title,body,category) VALUES
('faq-timing','Сроки разработки','Срок зависит от объёма, содержания и скорости согласований. Этапы и сроки обсуждаются до начала проекта. Фиксированные сроки не опубликованы.','faq'),
('faq-small-business','Сайт для небольшого бизнеса','VEBORA подбирает формат сайта под задачи бизнеса и то, как клиенты находят и выбирают его услуги.','faq'),
('faq-mobile','Мобильная версия','Адаптивность входит в подход к разработке. Проверяются расположение блоков и удобство взаимодействия на небольших экранах.','faq'),
('faq-after-launch','Изменения после запуска','Состав и формат последующих изменений обсуждаются отдельно после определения задачи.','faq'),
('pricing-policy','Стоимость и отдельная оплата','Цены услуг берутся только из опубликованных тарифов CMS. Это стартовые цены: итог зависит от структуры, дизайна и функций и согласуется после обсуждения. Домен, хостинг, платные сервисы, тексты, сложные интеграции и функции вне согласованного состава оплачиваются отдельно. Не пересчитывать суммы в USD самостоятельно.','policy'),
('process','Как проходит разработка','1. Обсуждение задачи, аудитории, материалов и формата. 2. Согласование структуры, страниц и ключевых действий. 3. Разработка адаптивного интерфейса и согласованных функций. 4. Проверка и публикация. Заказчик получает согласованный сайт, исходники и краткую инструкцию. Доступы, сроки, правки и поддержка обсуждаются до начала.','process'),
('contact','Контакты VEBORA','Для связи с человеком откройте форму #contact на этом сайте. Подтверждённый GitHub: https://github.com/vaismamatov-dot/vebora1 . Публичный Telegram-адрес пока не опубликован, его нельзя придумывать.','contact'),
('lead-policy','Оформление заявки','Заявка требует имени, типа сайта, описания задачи и контакта. Компания и бюджет необязательны. Перед записью показывается резюме и запрашивается явное подтверждение посетителя. Сохранение в CRM не зависит от доставки Telegram-уведомления.','policy');
