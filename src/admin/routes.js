import { authenticate, login, loginStatus, cancelLogin, logout, requireCsrf, sessionInfo } from "./auth.js";
import { adminAiRoute } from "../ai/routes.js";
import { addLeadNote, dashboard, deleteLead, exportLeads, leadDetails, listLeads, updateLead } from "./crm.js";
import { contentHistory, listContent, publishContent, publicContent, restoreContent, saveContent } from "./cms.js";
import { deleteRecord, listRecords, saveRecord } from "./records.js";
import { audit, id, readJson, response, text } from "./common.js";

const analyticsRateByIp = new Map();
const ALLOWED_IMAGE_TYPES = new Map([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"], ["image/avif", "avif"]]);
let analyticsLastCleanup = 0;

async function adminMedia(request, env, adminId, parts) {
  if (parts.length === 2 && request.method === "POST") {
    if (!env.MEDIA) return response({ error: "media_storage_not_configured" }, 503);
    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > 5 * 1024 * 1024 + 16_384) return response({ error: "file_size_invalid", maxBytes: 5242880 }, 413);
    let form;
    try { form = await request.formData(); } catch { return response({ error: "invalid_upload" }, 400); }
    const file = form.get("file");
    if (!(file instanceof File) || file.size < 1 || file.size > 5 * 1024 * 1024) return response({ error: "file_size_invalid", maxBytes: 5242880 }, 400);
    const extension = ALLOWED_IMAGE_TYPES.get(file.type);
    if (!extension) return response({ error: "file_type_not_allowed" }, 415);
    const assetId = id();
    const objectKey = `private/${assetId}.${extension}`;
    const altText = text(String(form.get("altText") || ""), "Alt-текст", 240);
    await env.MEDIA.put(objectKey, file.stream(), { httpMetadata: { contentType: file.type, cacheControl: "private, no-store", contentDisposition: "inline" }, customMetadata: { assetId } });
    const result = await env.DB.prepare("INSERT INTO media_assets (id, object_key, content_type, byte_size, alt_text, created_by) VALUES (?, ?, ?, ?, ?, ?)").bind(assetId, objectKey, file.type, file.size, altText, adminId).run();
    if (!result.success) { await env.MEDIA.delete(objectKey); return response({ error: "media_metadata_save_failed" }, 500); }
    await audit(env, adminId, "media.uploaded", "media", assetId);
    return response({ success: true, item: { id: assetId, altText, contentType: file.type, byteSize: file.size, status: "private" } }, 201);
  }
  if (parts.length === 3 && request.method === "GET") {
    if (!env.MEDIA) return response({ error: "media_storage_not_configured" }, 503);
    const assetId = decodeURIComponent(parts[2]);
    const asset = await env.DB.prepare("SELECT object_key, content_type FROM media_assets WHERE id = ?").bind(assetId).first();
    if (!asset) return response({ error: "not_found" }, 404);
    const object = await env.MEDIA.get(asset.object_key);
    if (!object) return response({ error: "not_found" }, 404);
    return new Response(object.body, { headers: { "Content-Type": asset.content_type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline" } });
  }
  return response({ error: "not_found" }, 404);
}

export async function adminRoute(request, env, url) {
  const path = url.pathname;
  if (!path.startsWith("/api/admin/")) return null;
  const parts = path.slice("/api/admin/".length).split("/").filter(Boolean);
  const resource = parts[0];
  if (resource === "login" && parts.length === 1) return login(request, env, url);
  if (resource === "login" && parts[1] === "status" && parts.length === 2) return loginStatus(request, env, url);
  if (resource === "login" && parts[1] === "cancel" && parts.length === 2) return cancelLogin(request, env, url);
  if (resource === "session") {
    if (request.method !== "GET") return response({ error: "method_not_allowed" }, 405, { Allow: "GET" });
    const session = await authenticate(request, env);
    return session ? sessionInfo(session) : response({ error: "unauthorized" }, 401);
  }
  const session = await authenticate(request, env);
  if (!session) return response({ error: "unauthorized" }, 401);
  if (resource === "logout") return logout(request, env, session, url);
  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    const csrfError = requireCsrf(request, session, url);
    if (csrfError) return csrfError;
  }
  if (resource === "ai-support") return adminAiRoute(request, env, url, session);
  if (resource === "dashboard" && request.method === "GET") return dashboard(env, url);
  if (resource === "leads") {
    if (parts[1] === "export.csv" && request.method === "GET") return exportLeads(env);
    if (parts.length === 1 && request.method === "GET") return listLeads(env, url);
    if (parts[1] && parts[2] === "notes" && request.method === "POST") {
      const payload = await readJson(request);
      return addLeadNote(env, session.admin_id, parts[1], payload);
    }
    if (parts[1] && parts.length === 2 && request.method === "GET") return leadDetails(env, parts[1]);
    if (parts[1] && parts.length === 2 && request.method === "PATCH") return updateLead(env, session.admin_id, parts[1], await readJson(request));
    if (parts[1] && parts.length === 2 && request.method === "DELETE") return deleteLead(env, session.admin_id, parts[1], await readJson(request));
  }
  if (resource === "content") {
    if (parts.length === 1 && request.method === "GET") return listContent(env);
    if (parts[1] && parts[2] === "history" && request.method === "GET") return contentHistory(env, decodeURIComponent(parts[1]));
    if (parts[1] && parts[2] === "publish" && request.method === "POST") return publishContent(env, session.admin_id, decodeURIComponent(parts[1]));
    if (parts[1] && parts[2] === "restore" && request.method === "POST") {
      const payload = await readJson(request);
      const revisionId = Number(payload.revisionId);
      if (!Number.isSafeInteger(revisionId) || revisionId < 1) return response({ error: "invalid_revision" }, 400);
      return restoreContent(env, session.admin_id, decodeURIComponent(parts[1]), revisionId);
    }
    if (parts[1] && parts.length === 2 && request.method === "PUT") return saveContent(env, session.admin_id, decodeURIComponent(parts[1]), await readJson(request));
  }
  if (resource === "media") return adminMedia(request, env, session.admin_id, parts);
  if (["projects", "services", "reviews"].includes(resource)) {
    if (parts.length === 1 && request.method === "GET") return listRecords(env, resource);
    if (parts.length === 1 && request.method === "POST") return saveRecord(env, session.admin_id, resource, "", await readJson(request));
    if (parts.length === 2 && request.method === "PUT") return saveRecord(env, session.admin_id, resource, parts[1], await readJson(request));
    if (parts.length === 2 && request.method === "DELETE") return deleteRecord(env, session.admin_id, resource, parts[1], await readJson(request));
  }
  if (resource === "settings") {
    const allowedSettings = new Set(["seo.title", "seo.description", "site.locale"]);
    if (request.method === "GET") {
      const rows = await env.DB.prepare("SELECT setting_key, value_json, updated_at FROM site_settings ORDER BY setting_key").all();
      return response({ success: true, items: (rows?.results || []).filter((row) => allowedSettings.has(row.setting_key)).map((row) => ({ key: row.setting_key, value: JSON.parse(row.value_json), updatedAt: row.updated_at })) });
    }
    if (request.method === "PUT") {
      const payload = await readJson(request, 4096);
      if (!allowedSettings.has(payload.key) || typeof payload.value !== "string") return response({ error: "setting_not_allowed" }, 400);
      const value = text(payload.value, "Настройка", 320, true);
      await env.DB.prepare("INSERT INTO site_settings (setting_key, value_json) VALUES (?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')").bind(payload.key, JSON.stringify(value)).run();
      await audit(env, session.admin_id, "setting.updated", "setting", payload.key);
      return response({ success: true, key: payload.key, value });
    }
  }
  return response({ error: "not_found" }, 404);
}

export async function publicRoute(request, env, url) {
  if (url.pathname === "/api/content" && request.method === "GET") return publicContent(env);
  if (["/api/projects", "/api/services", "/api/reviews"].includes(url.pathname) && request.method === "GET") {
    const kind = url.pathname.slice("/api/".length);
    return listRecords(env, kind, true);
  }
  if (url.pathname === "/api/analytics/events" && request.method === "POST") {
    const origin = request.headers.get("Origin");
    if (origin && origin !== url.origin) return response({ error: "origin_rejected" }, 403);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const now = Date.now();
    for (const [key, item] of analyticsRateByIp) if (now - item.started > 60_000) analyticsRateByIp.delete(key);
    const rate = analyticsRateByIp.get(ip);
    if (rate?.count >= 90) return response({ error: "rate_limited" }, 429);
    if (rate) rate.count += 1;
    else analyticsRateByIp.set(ip, { started: now, count: 1 });
    let payload;
    try { payload = await readJson(request, 2048); } catch (error) { return response({ error: "invalid_request", message: error.message }, error.status || 400); }
    const allowedEvents = new Set(["page_view", "project_view", "cta_click", "form_start", "lead_success"]);
    if (!allowedEvents.has(payload.event)) return response({ error: "invalid_event" }, 400);
    let path;
    try {
      const parsed = new URL(String(payload.path || "/"), url.origin);
      if (parsed.origin !== url.origin) throw new Error();
      path = parsed.pathname.slice(0, 200) || "/";
    } catch { return response({ error: "invalid_path" }, 400); }
    const result = await env.DB.prepare("INSERT INTO analytics_events (event_name, path) VALUES (?, ?)").bind(payload.event, path).run();
    if (!result.success) return response({ error: "analytics_unavailable" }, 503);
    if (now - analyticsLastCleanup > 24 * 60 * 60_000) {
      await env.DB.prepare("DELETE FROM analytics_events WHERE created_at < ?").bind(new Date(now - 90 * 86_400_000).toISOString()).run();
      analyticsLastCleanup = now;
    }
    return response({ success: true }, 202);
  }
  const publicMedia = url.pathname.match(/^\/api\/media\/([a-f0-9-]{36})$/);
  if (publicMedia && request.method === "GET") {
    if (!env.MEDIA) return response({ error: "media_storage_not_configured" }, 404);
    const asset = await env.DB.prepare("SELECT m.object_key, m.content_type FROM media_assets m JOIN portfolio_projects p ON p.cover_asset_id = m.id WHERE m.id = ? AND p.status = 'published' LIMIT 1").bind(publicMedia[1]).first();
    if (!asset) return response({ error: "not_found" }, 404);
    const object = await env.MEDIA.get(asset.object_key);
    if (!object) return response({ error: "not_found" }, 404);
    return new Response(object.body, { headers: { "Content-Type": asset.content_type, "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline" } });
  }
  return null;
}
