import { audit, id, response, text } from "./common.js";

const TABLES = {
  projects: { table: "portfolio_projects", publicWhere: "status = 'published'", orderBy: "sort_order ASC, created_at DESC", columns: ["slug", "name", "category", "description", "cover_asset_id", "technologies_json", "details_json", "site_url", "demo_url", "status", "sort_order"] },
  services: { table: "services", publicWhere: "is_visible = 1", orderBy: "sort_order ASC, updated_at DESC", columns: ["name", "included_text", "price_display", "price_usd", "description", "features_json", "is_popular", "is_visible", "sort_order"] },
  reviews: { table: "reviews", publicWhere: "status = 'published'", orderBy: "created_at DESC", columns: ["author_name", "body", "source_url", "status"] },
};

function httpsOrEmpty(value, field) {
  const result = text(value ?? "", field, 1000);
  if (!result) return "";
  try {
    const url = new URL(result);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) throw new Error();
    return url.href;
  } catch {
    throw Object.assign(new Error(`Поле «${field}» должно содержать HTTPS-ссылку.`), { status: 400 });
  }
}

function httpsOrFragment(value, field) {
  const result = text(value ?? "", field, 1000);
  if (/^#[A-Za-z][\w-]*$/.test(result)) return result;
  return httpsOrEmpty(result, field);
}

function stringArray(value, field, maxItems = 20) {
  if (!Array.isArray(value) || value.length > maxItems) throw Object.assign(new Error(`Поле «${field}» должно быть списком до ${maxItems} пунктов.`), { status: 400 });
  return value.map((item) => text(item, field, 120, true));
}

function integer(value, field, min = 0, max = 10000) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw Object.assign(new Error(`Некорректное поле «${field}».`), { status: 400 });
  return number;
}

function projectValues(payload) {
  const slug = text(payload.slug, "slug", 80, true);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw Object.assign(new Error("Slug должен содержать только латинские буквы, цифры и дефисы."), { status: 400 });
  const status = payload.status ?? "draft";
  if (!["draft", "published", "archived"].includes(status)) throw Object.assign(new Error("Недопустимый статус проекта."), { status: 400 });
  const details = payload.details ?? {};
  if (!details || typeof details !== "object" || Array.isArray(details)) throw Object.assign(new Error("Детали проекта должны быть структурированными полями."), { status: 400 });
  const allowedDetails = new Set(["visual", "type", "coverAlt", "objective", "solution", "cardTask", "cardSolution", "features", "note", "previewItems"]);
  for (const key of Object.keys(details)) if (!allowedDetails.has(key)) throw Object.assign(new Error("В деталях проекта есть неподдерживаемое поле."), { status: 400 });
  const normalizedDetails = { ...details };
  for (const key of ["coverAlt", "objective", "solution", "note"]) if (Object.hasOwn(normalizedDetails, key)) normalizedDetails[key] = text(normalizedDetails[key], key, 2000);
  // Короткие строки «задача → решение» для карточки проекта.
  for (const key of ["cardTask", "cardSolution"]) if (Object.hasOwn(normalizedDetails, key)) normalizedDetails[key] = text(normalizedDetails[key], key, 200);
  if (Object.hasOwn(normalizedDetails, "type")) normalizedDetails.type = text(normalizedDetails.type, "Тип проекта", 40);
  for (const key of ["features", "previewItems"]) if (Object.hasOwn(normalizedDetails, key)) normalizedDetails[key] = stringArray(normalizedDetails[key], key);
  if (Object.hasOwn(normalizedDetails, "visual") && !["atelier", "cafe", "barber", "portrait", "autoform", "noire"].includes(normalizedDetails.visual)) throw Object.assign(new Error("Недопустимый тип превью."), { status: 400 });
  return { slug, name: text(payload.name, "Название", 120, true), category: text(payload.category ?? "", "Категория", 100), description: text(payload.description ?? "", "Описание", 1000), cover_asset_id: text(payload.coverAssetId ?? "", "Обложка", 64), technologies_json: JSON.stringify(stringArray(payload.technologies ?? [], "Технологии")), details_json: JSON.stringify(normalizedDetails), site_url: httpsOrEmpty(payload.siteUrl ?? "", "Ссылка сайта"), demo_url: httpsOrFragment(payload.demoUrl ?? "", "Демо-ссылка"), status, sort_order: integer(payload.sortOrder ?? 0, "Порядок") };
}

function serviceValues(payload) {
  const price = text(payload.priceUsd ?? "", "Цена USD", 40);
  if (price && !/^\$?\s*\d{1,6}(?:\s*[–-]\s*\$?\s*\d{1,6})?\+?$/.test(price)) throw Object.assign(new Error("Укажите цену в формате USD, например $100–250."), { status: 400 });
  return { name: text(payload.name, "Название", 120, true), included_text: text(payload.includedText ?? "", "Состав тарифа", 1000), price_display: text(payload.priceDisplay ?? "", "Текущая цена", 80), price_usd: price, description: text(payload.description ?? "", "Описание", 1000), features_json: JSON.stringify(stringArray(payload.features ?? [], "Возможности")), is_popular: payload.isPopular === true ? 1 : 0, is_visible: payload.isVisible === true ? 1 : 0, sort_order: integer(payload.sortOrder ?? 0, "Порядок") };
}

function reviewValues(payload, partial = false) {
  const result = {};
  if (!partial || Object.hasOwn(payload, "authorName")) result.author_name = text(payload.authorName, "Имя автора", 120, true);
  if (!partial || Object.hasOwn(payload, "body")) result.body = text(payload.body, "Отзыв", 3000, true);
  if (!partial || Object.hasOwn(payload, "sourceUrl")) result.source_url = httpsOrEmpty(payload.sourceUrl ?? "", "Источник отзыва");
  if (Object.hasOwn(payload, "status")) {
    if (!["pending", "published", "hidden"].includes(payload.status)) throw Object.assign(new Error("Недопустимый статус отзыва."), { status: 400 });
    result.status = payload.status;
  } else if (!partial) result.status = "pending";
  return result;
}

const VALIDATORS = { projects: projectValues, services: serviceValues, reviews: reviewValues };

function serialize(kind, row) {
  if (!row) return row;
  if (kind === "projects") return { ...row, technologies: JSON.parse(row.technologies_json || "[]"), details: JSON.parse(row.details_json || "{}"), siteUrl: row.site_url, demoUrl: row.demo_url, details_json: undefined, technologies_json: undefined, site_url: undefined, demo_url: undefined, coverUrl: row.cover_asset_id ? `/api/media/${encodeURIComponent(row.cover_asset_id)}` : "" };
  if (kind === "services") return { ...row, includedText: row.included_text, priceDisplay: row.price_display, priceUsd: row.price_usd, features: JSON.parse(row.features_json || "[]"), features_json: undefined, included_text: undefined, price_display: undefined, price_usd: undefined, isPopular: Boolean(row.is_popular), isVisible: Boolean(row.is_visible) };
  return row;
}

export async function listRecords(env, kind, publishedOnly = false) {
  const resource = TABLES[kind];
  if (!resource) return response({ error: "not_found" }, 404);
  const where = publishedOnly ? ` WHERE ${resource.publicWhere}` : "";
  const rows = await env.DB.prepare(`SELECT * FROM ${resource.table}${where} ORDER BY ${resource.orderBy}`).all();
  return response({ success: true, items: (rows?.results || []).map((row) => serialize(kind, row)) });
}

export async function saveRecord(env, adminId, kind, recordId, payload) {
  const resource = TABLES[kind];
  const validate = VALIDATORS[kind];
  if (!resource || !validate) return response({ error: "not_found" }, 404);
  let values;
  try { values = validate(payload); } catch (error) { return response({ error: "validation_error", message: error.message }, error.status || 400); }
  if (kind === "projects" && values.cover_asset_id) {
    if (!/^[a-f0-9-]{36}$/.test(values.cover_asset_id)) return response({ error: "invalid_cover_asset" }, 400);
    const asset = await env.DB.prepare("SELECT object_key FROM media_assets WHERE id = ?").bind(values.cover_asset_id).first();
    if (!asset) return response({ error: "cover_asset_not_found" }, 400);
    if (values.status === "published") {
      if (!env.MEDIA) return response({ error: "media_storage_not_configured" }, 503);
      if (!await env.MEDIA.head(asset.object_key)) return response({ error: "cover_object_not_found" }, 400);
    }
  }
  const now = new Date().toISOString();
  if (!recordId) {
    const newId = id();
    const columns = ["id", ...resource.columns];
    const params = [newId, ...resource.columns.map((column) => values[column])];
    if (kind === "projects") columns.push("created_at", "updated_at"), params.push(now, now);
    if (kind === "services") columns.push("updated_at"), params.push(now);
    if (kind === "reviews") columns.push("created_at", "updated_at"), params.push(now, now);
    const result = await env.DB.prepare(`INSERT INTO ${resource.table} (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`).bind(...params).run();
    if (!result.success) return response({ error: "save_failed" }, 500);
    await audit(env, adminId, `${kind}.created`, kind, newId);
    const created = await env.DB.prepare(`SELECT * FROM ${resource.table} WHERE id = ?`).bind(newId).first();
    return response({ success: true, item: serialize(kind, created) }, 201);
  }
  const allowed = resource.columns.filter((column) => Object.hasOwn(values, column));
  if (!allowed.length) return response({ error: "no_changes" }, 400);
  const updateFields = allowed.map((column) => `${column} = ?`);
  if (kind === "projects" || kind === "reviews") updateFields.push("updated_at = ?");
  if (kind === "services") updateFields.push("updated_at = ?");
  const params = [...allowed.map((column) => values[column]), now, recordId];
  const result = await env.DB.prepare(`UPDATE ${resource.table} SET ${updateFields.join(",")} WHERE id = ?`).bind(...params).run();
  if (!result.success || !result.meta?.changes) return response({ error: "not_found" }, 404);
  await audit(env, adminId, `${kind}.updated`, kind, recordId);
  const updated = await env.DB.prepare(`SELECT * FROM ${resource.table} WHERE id = ?`).bind(recordId).first();
  return response({ success: true, item: serialize(kind, updated) });
}

export async function deleteRecord(env, adminId, kind, recordId, payload) {
  const resource = TABLES[kind];
  if (!resource) return response({ error: "not_found" }, 404);
  if (String(payload.confirmId ?? "") !== recordId) return response({ error: "confirmation_required" }, 400);
  const result = await env.DB.prepare(`DELETE FROM ${resource.table} WHERE id = ?`).bind(recordId).run();
  if (!result.success || !result.meta?.changes) return response({ error: "not_found" }, 404);
  await audit(env, adminId, `${kind}.deleted`, kind, recordId);
  return response({ success: true });
}
