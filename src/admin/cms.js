import { audit, id, response, text } from "./common.js";

const CONTENT_FIELDS = new Set(["text", "title", "titleLead", "titleAccent", "description", "buttonText", "buttonUrl", "imageUrl", "alt", "seoTitle", "metaDescription"]);

function validateContent(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Object.assign(new Error("Контент должен быть объектом со структурированными полями."), { status: 400 });
  const output = {};
  const keys = Object.keys(value);
  if (!keys.length || keys.length > 20) throw Object.assign(new Error("Добавьте от 1 до 20 полей."), { status: 400 });
  for (const key of keys) {
    if (!CONTENT_FIELDS.has(key)) throw Object.assign(new Error(`Поле «${key}» не поддерживается. HTML не разрешён.`), { status: 400 });
    const max = ["metaDescription", "description", "text"].includes(key) ? 1200 : key === "imageUrl" ? 1000 : 320;
    output[key] = text(value[key], key, max, true);
    if (key === "buttonUrl" && /^#[A-Za-z][\w-]*$/.test(output[key])) continue;
    if (["buttonUrl", "imageUrl"].includes(key)) {
      try {
        const parsed = new URL(output[key]);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error();
      } catch {
        throw Object.assign(new Error(`Поле «${key}» должно быть HTTPS-ссылкой.`), { status: 400 });
      }
    }
  }
  return output;
}

export async function publicContent(env) {
  const [rows, settings] = await Promise.all([
    env.DB.prepare("SELECT content_key, published_json FROM content_entries WHERE published_json IS NOT NULL").all(),
    env.DB.prepare("SELECT setting_key, value_json FROM site_settings WHERE setting_key IN ('seo.title','seo.description')").all(),
  ]);
  const entries = {};
  for (const row of rows?.results || []) {
    try { entries[row.content_key] = JSON.parse(row.published_json); } catch { /* Ignore corrupt content instead of breaking the public site. */ }
  }
  for (const row of settings?.results || []) {
    let value;
    try { value = JSON.parse(row.value_json); } catch { continue; }
    if (typeof value !== "string") continue;
    entries["seo.home"] ||= {};
    entries["seo.home"][row.setting_key === "seo.title" ? "seoTitle" : "metaDescription"] = value;
  }
  return response({ success: true, entries });
}

export async function listContent(env) {
  const rows = await env.DB.prepare("SELECT content_key, draft_json, published_json, updated_at, published_at FROM content_entries ORDER BY content_key").all();
  return response({ success: true, items: (rows?.results || []).map((row) => ({ key: row.content_key, draft: JSON.parse(row.draft_json), published: row.published_json ? JSON.parse(row.published_json) : null, updatedAt: row.updated_at, publishedAt: row.published_at })) });
}

export async function saveContent(env, adminId, key, value) {
  if (!/^[a-z][a-z0-9.-]{1,79}$/.test(key)) return response({ error: "invalid_key" }, 400);
  let content;
  try { content = validateContent(value); } catch (error) { return response({ error: "validation_error", message: error.message }, error.status || 400); }
  const existing = await env.DB.prepare("SELECT draft_json FROM content_entries WHERE content_key = ?").bind(key).first();
  const statements = [];
  if (existing) statements.push(env.DB.prepare("INSERT INTO content_revisions (content_key, value_json, admin_id) VALUES (?, ?, ?)").bind(key, existing.draft_json, adminId));
  statements.push(env.DB.prepare("INSERT INTO content_entries (content_key, draft_json, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(content_key) DO UPDATE SET draft_json = excluded.draft_json, updated_at = excluded.updated_at").bind(key, JSON.stringify(content)));
  const results = await env.DB.batch(statements);
  if (results.some((item) => !item.success)) return response({ error: "save_failed" }, 500);
  await audit(env, adminId, "content.draft_saved", "content", key);
  return response({ success: true, key, draft: content, published: existing?.draft_json === JSON.stringify(content) ? content : undefined });
}

export async function publishContent(env, adminId, key) {
  const entry = await env.DB.prepare("SELECT draft_json, published_json FROM content_entries WHERE content_key = ?").bind(key).first();
  if (!entry) return response({ error: "not_found" }, 404);
  const statements = [
    ...(entry.published_json ? [env.DB.prepare("INSERT INTO content_revisions (content_key, value_json, admin_id) VALUES (?, ?, ?)").bind(key, entry.published_json, adminId)] : []),
    env.DB.prepare("UPDATE content_entries SET published_json = draft_json, published_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE content_key = ?").bind(key),
  ];
  const results = await env.DB.batch(statements);
  if (results.some((item) => !item.success)) return response({ error: "publish_failed" }, 500);
  await audit(env, adminId, "content.published", "content", key);
  return response({ success: true, key, published: JSON.parse(entry.draft_json) });
}

export async function contentHistory(env, key) {
  const rows = await env.DB.prepare("SELECT id, content_key, value_json, admin_id, created_at FROM content_revisions WHERE content_key = ? ORDER BY created_at DESC LIMIT 100").bind(key).all();
  return response({ success: true, items: (rows?.results || []).map((row) => ({ ...row, value: JSON.parse(row.value_json), value_json: undefined })) });
}

export async function restoreContent(env, adminId, key, revisionId) {
  const revision = await env.DB.prepare("SELECT value_json FROM content_revisions WHERE id = ? AND content_key = ?").bind(revisionId, key).first();
  if (!revision) return response({ error: "not_found" }, 404);
  let restored;
  try { restored = validateContent(JSON.parse(revision.value_json)); } catch { return response({ error: "invalid_revision" }, 409); }
  const current = await env.DB.prepare("SELECT draft_json FROM content_entries WHERE content_key = ?").bind(key).first();
  const statements = [];
  if (current) statements.push(env.DB.prepare("INSERT INTO content_revisions (content_key, value_json, admin_id) VALUES (?, ?, ?)").bind(key, current.draft_json, adminId));
  statements.push(env.DB.prepare("INSERT INTO content_entries (content_key, draft_json, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(content_key) DO UPDATE SET draft_json = excluded.draft_json, updated_at = excluded.updated_at").bind(key, JSON.stringify(restored)));
  const results = await env.DB.batch(statements);
  if (results.some((item) => !item.success)) return response({ error: "restore_failed" }, 500);
  await audit(env, adminId, "content.revision_restored", "content", key);
  return response({ success: true, key, draft: restored });
}
