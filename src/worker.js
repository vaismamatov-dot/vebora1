import { validateLead, persistLead } from "./leads.js";
const MAX_BODY_BYTES = 16_384;
const MIN_FORM_AGE_MS = 2_500;
const MAX_FORM_AGE_MS = 24 * 60 * 60 * 1000;
const RATE_LIMIT = new Map();
import { adminRoute, publicRoute } from "./admin/routes.js";
import { publicAiRoute } from "./ai/routes.js";
import { telegramWebhook } from "./admin/telegram.js";
import { readJson } from "./admin/common.js";
import { cleanupAiData } from "./ai/routes.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function submitLead(request, env, url) {
  if (request.method !== "POST") {
    return json({ success: false, message: "Используйте POST." }, 405);
  }
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) {
    return json({ success: false, message: "Недопустимый источник запроса." }, 403);
  }
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    return json({ success: false, message: "Используйте JSON." }, 415);
  }
  const contentLength = Number(request.headers.get("Content-Length") || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return json({ success: false, message: "Заявка слишком большая." }, 413);
  }
  let payload;
  try {
    payload = await readJson(request, MAX_BODY_BYTES);
  } catch (error) {
    return json({ success: false, message: "Не удалось прочитать данные формы." }, error.status || 400);
  }
  let lead;
  try {
    if (typeof payload.website !== "string" || payload.website.trim()) {
      return json({ success: false, message: "Запрос отклонён." }, 400);
    }
    const formAge = Date.now() - Number(payload.formStartedAt);
    if (!Number.isFinite(formAge) || formAge < MIN_FORM_AGE_MS || formAge > MAX_FORM_AGE_MS) {
      return json({ success: false, message: "Форма отправлена слишком быстро. Обновите страницу и попробуйте снова." }, 400);
    }
    lead = validateLead(payload);
  } catch (error) {
    return json({ success: false, message: error.message }, 400);
  }
  const now = Date.now();
  for (const [key, window] of RATE_LIMIT) if (now - window.startedAt > 60_000) RATE_LIMIT.delete(key);
  const clientKey = request.headers.get("CF-Connecting-IP") || "unknown";
  const attempt = RATE_LIMIT.get(clientKey);
  if (attempt && now - attempt.startedAt < 60_000 && attempt.count >= 3) {
    return json({ success: false, message: "Слишком много заявок. Подождите минуту." }, 429);
  }
  if (!attempt || now - attempt.startedAt >= 60_000) RATE_LIMIT.set(clientKey, { startedAt: now, count: 1 });
  else attempt.count += 1;
  const idempotencyKey = payload.idempotencyKey == null ? "" : String(payload.idempotencyKey);
  if (idempotencyKey && !/^[a-f0-9-]{36}$/.test(idempotencyKey)) {
    return json({ success: false, message: "Некорректный ключ отправки формы." }, 400);
  }
  try {
    const result = await persistLead(env, lead, { idempotencyKey });
    while (RATE_LIMIT.size > 5_000) RATE_LIMIT.delete(RATE_LIMIT.keys().next().value);
    return json(result, result.duplicate ? 200 : 201);
  } catch {
    return json({ success: false, message: "Не удалось сохранить заявку. Попробуйте позже." }, 500);
  }
}

async function dispatch(request, env) {
  const url = new URL(request.url);
  if (url.pathname === "/api/telegram/webhook") return telegramWebhook(request, env, url);
  if (url.pathname.startsWith("/api/ai/")) return publicAiRoute(request, env, url);
  const adminResponse = await adminRoute(request, env, url);
  if (adminResponse) return adminResponse;
  const publicApiResponse = await publicRoute(request, env, url);
  if (publicApiResponse) return publicApiResponse;
  if (url.pathname === "/admin") return Response.redirect(new URL("/admin/", url), 302);
  if (["/admin/", "/admin/ai-support", "/admin/ai-support/", "/admin/ai-support/models"].includes(url.pathname)) {
    // Assets canonicalizes index.html to its directory. Fetch the directory
    // directly so run_worker_first does not turn that redirect into a loop.
    const shell = await env.ASSETS.fetch(new Request(new URL("/admin/", url), request));
    const headers = new Headers(shell.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-Frame-Options", "DENY");
    headers.set("Referrer-Policy", "no-referrer");
    return new Response(shell.body, { status: shell.status, headers });
  }
  if (url.pathname === "/api/health") {
    if (request.method !== "GET") return json({ success: false, message: "Используйте GET." }, 405);
    try {
      await env.DB.prepare("SELECT 1 FROM leads LIMIT 1").first();
      return json({ success: true, service: "vebora-leads", database: "connected" });
    } catch { return json({ success: false, message: "База данных недоступна." }, 503); }
  }
  if (url.pathname === "/api/leads") return submitLead(request, env, url);
  return env.ASSETS.fetch(request);
}

export default {
  async scheduled(_controller, env, context) {
    context.waitUntil(cleanupAiData(env));
  },
  async fetch(request, env) {
    try { return await dispatch(request, env); }
    catch (error) {
      const status = Number(error?.status);
      if (status >= 400 && status < 500) return json({ success: false, error: "invalid_request", message: error.message }, status);
      return json({ success: false, error: "service_unavailable", message: "Сервис временно недоступен. Попробуйте позже." }, 503);
    }
  },
};
