export const ADMIN_COOKIE = "__Host-vebora_admin";
export const SESSION_TTL_SECONDS = 8 * 60 * 60;
export const LEAD_STATUSES = new Set(["new", "in_progress", "discussion", "in_work", "completed", "rejected"]);
export const MAX_JSON_BYTES = 64 * 1024;

export function response(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...headers,
    },
  });
}

export async function readBoundedText(request, maxBytes) {
  if (Number(request.headers.get("Content-Length") || 0) > maxBytes) throw Object.assign(new Error("Запрос слишком большой."), { status: 413 });
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let output = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw Object.assign(new Error("Запрос слишком большой."), { status: 413 });
      }
      output += decoder.decode(value, { stream: true });
    }
    return output + decoder.decode();
  } finally { reader.releaseLock(); }
}

export async function readJson(request, maxBytes = MAX_JSON_BYTES) {
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    throw Object.assign(new Error("Ожидается JSON."), { status: 415 });
  }
  const body = await readBoundedText(request, maxBytes);
  if (!body || new TextEncoder().encode(body).byteLength > maxBytes) {
    throw Object.assign(new Error("Запрос пустой или слишком большой."), { status: 413 });
  }
  try {
    const data = JSON.parse(body);
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Ожидается JSON-объект.");
    return data;
  } catch (error) {
    if (error?.status) throw error;
    throw Object.assign(new Error("Некорректный JSON."), { status: 400 });
  }
}

export function text(value, field, max = 500, required = false) {
  if (typeof value !== "string") throw Object.assign(new Error(`Поле «${field}» должно быть строкой.`), { status: 400 });
  const result = value.trim();
  if (required && !result) throw Object.assign(new Error(`Заполните поле «${field}».`), { status: 400 });
  if (result.length > max) throw Object.assign(new Error(`Поле «${field}» слишком длинное.`), { status: 400 });
  return result;
}

export function id() {
  return crypto.randomUUID();
}

export async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function safeSameOrigin(request, url) {
  const origin = request.headers.get("Origin");
  return Boolean(origin && origin === url.origin);
}

export async function audit(env, adminId, action, entityType, entityId = "") {
  await env.DB.prepare(
    "INSERT INTO audit_logs (admin_id, action, entity_type, entity_id) VALUES (?, ?, ?, ?)"
  ).bind(adminId, action, entityType, String(entityId).slice(0, 128)).run();
}

export function escapedLike(value) {
  return value.replace(/[\\%_]/g, "\\$&");
}
