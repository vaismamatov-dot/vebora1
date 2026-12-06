-- Additive admin foundation. Existing lead rows and their identifiers are preserved.
ALTER TABLE leads ADD COLUMN status TEXT NOT NULL DEFAULT 'new';
ALTER TABLE leads ADD COLUMN source TEXT NOT NULL DEFAULT 'website';
ALTER TABLE leads ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1));
ALTER TABLE leads ADD COLUMN idempotency_key TEXT;
ALTER TABLE leads ADD COLUMN updated_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.000Z';
UPDATE leads SET updated_at = created_at WHERE updated_at = '1970-01-01T00:00:00.000Z';
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_idempotency_key ON leads(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_leads_status_created ON leads(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_archived_created ON leads(archived, created_at DESC);

CREATE TABLE IF NOT EXISTS admins (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT OR IGNORE INTO admins (id, username) VALUES ('owner', 'admin');

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  csrf_token TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS auth_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_auth_attempts_recent ON auth_attempts(ip_hash, created_at DESC);

CREATE TABLE IF NOT EXISTS lead_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  admin_id TEXT NOT NULL REFERENCES admins(id),
  note TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 4000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_lead_notes_lead_created ON lead_notes(lead_id, created_at DESC);

CREATE TABLE IF NOT EXISTS portfolio_projects (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  cover_asset_id TEXT,
  technologies_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(technologies_json)),
  details_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details_json)),
  site_url TEXT NOT NULL DEFAULT '',
  demo_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_projects_public_order ON portfolio_projects(status, sort_order, created_at);

CREATE TABLE IF NOT EXISTS services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  included_text TEXT NOT NULL DEFAULT '',
  price_display TEXT NOT NULL DEFAULT '',
  price_usd TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  features_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(features_json)),
  is_popular INTEGER NOT NULL DEFAULT 0 CHECK (is_popular IN (0,1)),
  is_visible INTEGER NOT NULL DEFAULT 0 CHECK (is_visible IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_services_public_order ON services(is_visible, sort_order);

CREATE TABLE IF NOT EXISTS content_entries (
  content_key TEXT PRIMARY KEY,
  draft_json TEXT NOT NULL CHECK (json_valid(draft_json)),
  published_json TEXT CHECK (published_json IS NULL OR json_valid(published_json)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  published_at TEXT
);

CREATE TABLE IF NOT EXISTS content_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content_key TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  admin_id TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_content_revisions_key_created ON content_revisions(content_key, created_at DESC);

CREATE TABLE IF NOT EXISTS reviews (
  id TEXT PRIMARY KEY,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  source_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','hidden')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_reviews_status_created ON reviews(status, created_at DESC);

CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
  alt_text TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES admins(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS site_settings (
  setting_key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id TEXT NOT NULL REFERENCES admins(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS analytics_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_name TEXT NOT NULL CHECK (event_name IN ('page_view','project_view','cta_click','form_start','lead_success')),
  path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_analytics_events_name_date ON analytics_events(event_name, created_at);

-- Copy the currently published portfolio and service presentation into D1 so the first admin view is populated.
-- These are the existing site records, not claims of real client work.
INSERT OR IGNORE INTO portfolio_projects (id, slug, name, category, description, technologies_json, details_json, site_url, demo_url, status, sort_order) VALUES
('seed-vebora-coffee','vebora-coffee','Vebora Coffee','Кофейня','Концепция сайта кофейни с меню и информацией о заведении.','["HTML","CSS","JavaScript","Bootstrap"]','{"visual":"cafe","coverAlt":"Концептуальная обложка кофейни с чашкой кофе и тёплой типографикой.","objective":"Показать, как небольшая кофейня может представить атмосферу, напитки и важную информацию на одном сайте.","solution":"Контрастный кофейный интерфейс с отдельными экранами меню и контактов. Интерактивное демо доступно в Hero этого сайта.","features":["Интерактивное демо кофейни в первом экране","Переключение меню и контактов","Режимы Desktop и Mobile","Демонстрационные цены в сумах"],"note":"Concept / Demo — демонстрационный проект, а не заказ реальной кофейни. Цены и контакты в демо приведены для примера; заказ, бронирование и оплата не реализованы.","previewItems":["Главный экран кофейни","Меню напитков с примерами цен","Контактный экран с демонстрационными данными"]}','https://aurora-coffee.pages.dev/','#heroDemo','published',10),
('seed-vebora-barber','vebora-barber','Vebora Barber','Барбершоп','Концепт сайта барбершопа с услугами и демонстрационными ценами.','["HTML","CSS","JavaScript","Bootstrap"]','{"visual":"barber","coverAlt":"Концептуальная обложка сайта барбершопа с типографикой CUT THE NOISE.","objective":"Для посетителей локального барбершопа: быстро понять стиль, посмотреть услуги и получить ориентир по стоимости.","solution":"Сдержанная палитра и выразительная типографика объединены с адаптивным превью списка услуг внутри карточки кейса.","features":["Адаптивная обложка и превью","Карточки услуг и демонстрационных цен","Переход к форме обсуждения проекта"],"note":"Concept / Demo — демонстрационный проект, а не реальный барбершоп. Ссылка ведёт на отдельную концепцию BLACKLINE; цены там приведены для примера, запись не подключена.","previewItems":["Мужская стрижка — 120 000 сум · пример","Стрижка и оформление бороды — 180 000 сум · пример","Оформление бороды — 70 000 сум · пример"]}','https://blackline.vaismamatov.workers.dev/','','published',20),
('seed-developer-portfolio','developer-portfolio','Developer Portfolio','Портфолио разработчика','Публичная страница разработчика с личными проектами, используемыми технологиями и контактами.','["HTML","CSS","JavaScript","Bootstrap"]','{"visual":"portrait","coverAlt":"Обложка портфолио разработчика с типографикой Made to matter.","objective":"Помочь начинающему разработчику представить себя, личные проекты и способы связи в одной понятной структуре.","solution":"Компактная обложка и тематические блоки показывают, как можно объединить описание, работы, стек и контакты.","features":["Концептуальная обложка портфолио","Блоки проектов и технологий","Переход на существующее портфолио разработчика"],"note":"Карточка VEBORA — Concept / Demo. Демо ведёт на предоставленное портфолио разработчика; вымышленные клиентские работы и результаты не заявляются.","previewItems":["О себе и направления работы","Личные проекты и используемые технологии","Контакты разработчика"]}','https://3.vaismamatov.workers.dev/','https://3.vaismamatov.workers.dev/','published',30),
('seed-autoform','autoform','AUTOFORM','Automotive / Detailing','Концептуальный сайт премиальной детейлинг-студии с презентацией услуг по уходу за автомобилем, полировке кузова и защитным покрытиям.','[]','{"visual":"autoform","coverAlt":"Тематическое превью AUTOFORM; это не скриншот опубликованного сайта.","objective":"Представить концепцию сайта детейлинг-студии.","solution":"Тематическая визуальная обложка карточки ведёт на опубликованный сайт AUTOFORM.","features":["Уход за автомобилем","Полировка кузова","Защитные покрытия"],"note":"Concept Project. Превью в этой карточке — тематическая иллюстрация, а не скриншот опубликованного сайта."}','https://autoform-studio.pages.dev/','','published',40),
('seed-noire','noire','NOIRE','Ресторан','Концептуальный сайт ресторана.','[]','{"visual":"noire","coverAlt":"Тематическая типографическая обложка проекта NOIRE.","note":"Concept Project. Карточка ведёт на предоставленный сайт NOIRE."}','https://noire-restaurant-74y.pages.dev/','','published',50);

-- Keep the current UZS price labels verbatim. USD fields remain empty until an owner confirms a mapping.
INSERT OR IGNORE INTO services (id, name, included_text, price_display, price_usd, description, features_json, is_popular, is_visible, sort_order) VALUES
('seed-start','Сайт-визитка','структура одной страницы, адаптивная вёрстка и размещение согласованного контента.','от 300 000 сум','', 'Компактное представление бизнеса, услуг и контактов.','["Блоки о бизнесе и услугах","Адаптация для смартфонов","Кнопки связи","Базовые состояния интерфейса"]',0,1,10),
('seed-landing','Продающий лендинг','согласованная структура секций, адаптивный дизайн, CTA и форма заявки с подключённым API.','от 700 000 сум','', 'Одна страница, которая последовательно раскрывает предложение.','["Блоки под продукт или услугу","Навигация по странице","Форма заявки на базе текущей архитектуры","Проверка основных сценариев"]',1,1,20),
('seed-multipage','Многостраничный сайт','согласование навигации, шаблоны страниц, адаптивная вёрстка и согласованный контент.','от 1 200 000 сум','', 'Несколько связанных страниц для услуг, информации и проектов.','["Несколько страниц по объёму проекта","Общее меню и визуальная система","Адаптация для смартфонов","Проверка ссылок и форм"]',0,1,30);

-- Initial editable examples are structured text fields. Rendering uses textContent; no HTML snippets are accepted.
INSERT OR IGNORE INTO content_entries (content_key, draft_json, published_json, published_at) VALUES
('hero.title','{"titleLead":"Ваш бизнес.","titleAccent":"цифрового присутствия."}','{"titleLead":"Ваш бизнес.","titleAccent":"цифрового присутствия."}',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('hero.description','{"text":"Создаём современные сайты для бизнеса, которые выделяют вас среди конкурентов, формируют доверие и помогают клиентам сделать первый шаг."}','{"text":"Создаём современные сайты для бизнеса, которые выделяют вас среди конкурентов, формируют доверие и помогают клиентам сделать первый шаг."}',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('hero.cta','{"buttonText":"Создать мой сайт","buttonUrl":"#contact"}','{"buttonText":"Создать мой сайт","buttonUrl":"#contact"}',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('hero.image','{"imageUrl":"https://images.unsplash.com/photo-1727080409436-356bdc609899?auto=format&fit=crop&w=1000&q=82","alt":"Чашка авторского кофе с рисунком на молочной пене"}','{"imageUrl":"https://images.unsplash.com/photo-1727080409436-356bdc609899?auto=format&fit=crop&w=1000&q=82","alt":"Чашка авторского кофе с рисунком на молочной пене"}',strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('seo.home','{"seoTitle":"VEBORA DIGITAL STUDIO — сайты для бизнеса и портфолио","metaDescription":"VEBORA — дизайн и разработка современных сайтов для малого бизнеса, локальных компаний и личных брендов."}','{"seoTitle":"VEBORA DIGITAL STUDIO — сайты для бизнеса и портфолио","metaDescription":"VEBORA — дизайн и разработка современных сайтов для малого бизнеса, локальных компаний и личных брендов."}',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE INDEX IF NOT EXISTS idx_analytics_events_date ON analytics_events(created_at);
