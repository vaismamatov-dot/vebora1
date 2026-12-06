import { LEAD_STATUSES, audit, escapedLike, id, response, text } from "./common.js";

const STATUSES = [...LEAD_STATUSES];

export async function dashboard(env, url) {
  const range = url.searchParams.get("range") || "7d";
  const days = ({ today: 1, "7d": 7, "30d": 30, "90d": 90 })[range];
  if (!days) return response({ error: "invalid_range" }, 400);
  await env.DB.prepare("DELETE FROM analytics_events WHERE created_at < ?").bind(new Date(Date.now() - 90 * 86_400_000).toISOString()).run();
  const start = new Date(Date.now() - days * 86_400_000).toISOString();
  const previous = new Date(Date.now() - days * 2 * 86_400_000).toISOString();
  const [leadTotals, recentLeads, eventTotals, previousViews, daily] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'new' AND archived = 0 THEN 1 ELSE 0 END) AS new_count, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS period_count, SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS previous_count FROM leads WHERE archived = 0").bind(start, previous, start).first(),
    env.DB.prepare("SELECT id, name, contact, site_type, status, created_at FROM leads WHERE archived = 0 ORDER BY created_at DESC LIMIT 8").all(),
    env.DB.prepare("SELECT SUM(CASE WHEN event_name = 'page_view' THEN 1 ELSE 0 END) AS page_views, SUM(CASE WHEN event_name = 'project_view' THEN 1 ELSE 0 END) AS project_views, SUM(CASE WHEN event_name = 'cta_click' THEN 1 ELSE 0 END) AS cta_clicks, SUM(CASE WHEN event_name = 'form_start' THEN 1 ELSE 0 END) AS form_starts, SUM(CASE WHEN event_name = 'lead_success' THEN 1 ELSE 0 END) AS lead_successes FROM analytics_events WHERE created_at >= ?").bind(start).first(),
    env.DB.prepare("SELECT COUNT(*) AS total FROM analytics_events WHERE event_name = 'page_view' AND created_at >= ? AND created_at < ?").bind(previous, start).first(),
    env.DB.prepare("SELECT substr(created_at, 1, 10) AS day, SUM(CASE WHEN event_name = 'page_view' THEN 1 ELSE 0 END) AS views, SUM(CASE WHEN event_name = 'lead_success' THEN 1 ELSE 0 END) AS leads FROM analytics_events WHERE created_at >= ? GROUP BY substr(created_at, 1, 10) ORDER BY day").bind(start).all(),
  ]);
  return response({
    success: true,
    range,
    leads: { total: Number(leadTotals?.total || 0), new: Number(leadTotals?.new_count || 0), currentPeriod: Number(leadTotals?.period_count || 0), previousPeriod: Number(leadTotals?.previous_count || 0) },
    analytics: { connected: true, pageViews: Number(eventTotals?.page_views || 0), previousPageViews: Number(previousViews?.total || 0), uniqueVisitors: null, counts: { projectViews: Number(eventTotals?.project_views || 0), ctaClicks: Number(eventTotals?.cta_clicks || 0), formStarts: Number(eventTotals?.form_starts || 0), leadSuccesses: Number(eventTotals?.lead_successes || 0) }, daily: daily?.results || [], note: "Просмотры страницы; уникальные посетители не измеряются." },
    recentLeads: recentLeads?.results || [],
    integrations: { d1: "connected", telegram: env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID ? "configured" : "not_configured", r2: env.MEDIA ? "connected" : "not_configured", analytics: "first_party_events" },
    recentChanges: [],
  });
}

export async function listLeads(env, url) {
  const search = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const status = url.searchParams.get("status") || "all";
  const archived = url.searchParams.get("archived") === "1" ? 1 : 0;
  if (status !== "all" && !LEAD_STATUSES.has(status)) return response({ error: "invalid_status", allowed: STATUSES }, 400);
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 25, 1), 100);
  const offset = Math.min(Math.max(Number(url.searchParams.get("offset")) || 0, 0), 100_000);
  const conditions = ["archived = ?"];
  const values = [archived];
  if (status !== "all") { conditions.push("status = ?"); values.push(status); }
  if (search) {
    const term = `%${escapedLike(search)}%`;
    conditions.push("(name LIKE ? ESCAPE '\\' OR contact LIKE ? ESCAPE '\\' OR business LIKE ? ESCAPE '\\' OR task LIKE ? ESCAPE '\\')");
    values.push(term, term, term, term);
  }
  const where = conditions.join(" AND ");
  const [rows, count] = await Promise.all([
    env.DB.prepare(`SELECT id, name, business, site_type, budget, task, contact, plan, source, status, archived, created_at, updated_at FROM leads WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(...values, limit, offset).all(),
    env.DB.prepare(`SELECT COUNT(*) AS total FROM leads WHERE ${where}`).bind(...values).first(),
  ]);
  return response({ success: true, items: rows?.results || [], total: Number(count?.total || 0), limit, offset, statuses: STATUSES });
}

export async function leadDetails(env, leadId) {
  const [lead, notes] = await Promise.all([
    env.DB.prepare("SELECT * FROM leads WHERE id = ?").bind(leadId).first(),
    env.DB.prepare("SELECT id, note, admin_id, created_at FROM lead_notes WHERE lead_id = ? ORDER BY created_at DESC").bind(leadId).all(),
  ]);
  if (!lead) return response({ error: "not_found" }, 404);
  return response({ success: true, lead, notes: notes?.results || [] });
}

export async function updateLead(env, adminId, leadId, payload) {
  const fields = [];
  const values = [];
  if (Object.hasOwn(payload, "status")) {
    const status = text(payload.status, "Статус", 30, true);
    if (!LEAD_STATUSES.has(status)) return response({ error: "invalid_status", allowed: STATUSES }, 400);
    fields.push("status = ?"); values.push(status);
  }
  if (Object.hasOwn(payload, "archived")) {
    if (typeof payload.archived !== "boolean") return response({ error: "invalid_archived" }, 400);
    fields.push("archived = ?"); values.push(payload.archived ? 1 : 0);
  }
  if (!fields.length) return response({ error: "no_changes" }, 400);
  fields.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  const result = await env.DB.prepare(`UPDATE leads SET ${fields.join(", ")} WHERE id = ?`).bind(...values, leadId).run();
  if (!result.success || !result.meta?.changes) return response({ error: "not_found" }, 404);
  await audit(env, adminId, "lead.updated", "lead", leadId);
  return leadDetails(env, leadId);
}

export async function addLeadNote(env, adminId, leadId, payload) {
  const note = text(payload.note, "Заметка", 4000, true);
  const lead = await env.DB.prepare("SELECT id FROM leads WHERE id = ?").bind(leadId).first();
  if (!lead) return response({ error: "not_found" }, 404);
  await env.DB.prepare("INSERT INTO lead_notes (lead_id, admin_id, note) VALUES (?, ?, ?)").bind(leadId, adminId, note).run();
  await audit(env, adminId, "lead.note_added", "lead", leadId);
  return leadDetails(env, leadId);
}

export async function deleteLead(env, adminId, leadId, payload) {
  if (String(payload.confirmId ?? "") !== String(leadId)) return response({ error: "confirmation_required" }, 400);
  const result = await env.DB.prepare("DELETE FROM leads WHERE id = ?").bind(leadId).run();
  if (!result.success || !result.meta?.changes) return response({ error: "not_found" }, 404);
  await audit(env, adminId, "lead.deleted", "lead", leadId);
  return response({ success: true });
}

function csvCell(value) {
  let safe = String(value ?? "").replace(/[\r\n]+/g, " ");
  if (/^[=+@\-\t]/.test(safe)) safe = `'${safe}`;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function exportLeads(env) {
  const rows = await env.DB.prepare("SELECT id, name, contact, business, site_type, budget, task, source, status, archived, created_at FROM leads ORDER BY created_at DESC LIMIT 10000").all();
  const headings = ["id", "name", "contact", "business", "site_type", "budget", "task", "source", "status", "archived", "created_at"];
  const csv = [headings.join(","), ...(rows?.results || []).map((row) => headings.map((key) => csvCell(row[key])).join(","))].join("\r\n");
  return new Response(`\uFEFF${csv}`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="vebora-leads.csv"', "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
