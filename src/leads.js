const SITE_TYPES = new Set([
  "Сайт для бизнеса",
  "Лендинг",
  "Сайт-визитка",
  "Многостраничный сайт",
  "Портфолио",
  "Другое",
]);
const PLANS = new Set(["", "START", "PRO", "PREMIUM"]);

function telegramFailureCategory(status, description = "") {
  const reason = description.toLowerCase();
  if (status === 401) return "invalid_token";
  if (status === 429) return "rate_limited";
  if (status === 403 && (reason.includes("blocked") || reason.includes("initiate"))) return "start_bot_first";
  if (status === 403) return "forbidden";
  if (status === 400 && reason.includes("chat not found")) return "chat_not_found";
  if (status >= 500) return "telegram_unavailable";
  return "telegram_rejected";
}

function textField(value, label, maxLength, required = false) {
  if (typeof value !== "string") throw new Error(`Поле «${label}» должно быть текстом.`);
  const text = value.trim();
  if (required && !text) throw new Error(`Заполните поле «${label}».`);
  if (text.length > maxLength) throw new Error(`Поле «${label}» слишком длинное.`);
  return text;
}

export function validateLead(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Ожидается JSON-объект.");
  }
  const lead = {
    name: textField(payload.name, "Имя", 80, true),
    business: textField(payload.business ?? "", "Название бизнеса", 120),
    siteType: textField(payload.siteType, "Тип сайта", 40, true),
    budget: textField(payload.budget ?? "", "Бюджет", 80),
    task: textField(payload.task, "Описание задачи", 2000, true),
    contact: textField(payload.contact, "Контакт", 160, true),
    plan: textField(payload.plan ?? "", "Тариф", 20),
  };
  if (lead.name.length < 2) throw new Error("Имя должно содержать минимум 2 символа.");
  if (lead.task.length < 10) throw new Error("Опишите задачу минимум 10 символами.");
  if (!SITE_TYPES.has(lead.siteType)) throw new Error("Выберите допустимый тип сайта.");
  if (!PLANS.has(lead.plan)) throw new Error("Выберите допустимый тариф.");
  if (lead.contact.includes("@") && !/^@[A-Za-z0-9_]{5,32}$/.test(lead.contact) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.contact)) {
    throw new Error("Проверьте email или укажите другой способ связи.");
  }
  return lead;
}


export async function persistLead(env, lead, { source = "website", idempotencyKey = "" } = {}) {
    const values = [lead.name, lead.business, lead.siteType, lead.budget, lead.task, lead.contact, lead.plan];
    const now = new Date().toISOString();
    const result = idempotencyKey
      ? await env.DB.prepare(
        "INSERT INTO leads (name, business, site_type, budget, task, contact, plan, source, updated_at, idempotency_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING"
      ).bind(...values, source, now, idempotencyKey).run()
      : await env.DB.prepare(
        "INSERT INTO leads (name, business, site_type, budget, task, contact, plan, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(...values, source, now).run();
    if (!result.success) throw new Error("D1 did not confirm the insert");
    if (idempotencyKey && !result.meta?.changes) {
      const existing = await env.DB.prepare("SELECT id FROM leads WHERE idempotency_key = ?").bind(idempotencyKey).first();
      if (existing) return { success: true, saved: true, duplicate: true, id: existing.id, notificationStatus: "duplicate", notificationError: null };
    }
    try { await env.DB.prepare("INSERT INTO analytics_events (event_name, path) VALUES ('lead_success', '/')").run(); } catch { /* Analytics must not affect lead persistence. */ }
    let notificationStatus = "not_configured";
    let notificationError = null;
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) notificationError = "missing_secrets";
    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
      try {
        const message = [
          source === "ai_support" ? "Новая заявка VEBORA · AI Support" : "Новая заявка VEBORA",
          `Имя: ${lead.name}`,
          `Бизнес: ${lead.business || "не указано"}`,
          `Тип: ${lead.siteType}`,
          `Бюджет: ${lead.budget || "не указан"}`,
          `Тариф: ${lead.plan || "не выбран"}`,
          `Контакт: ${lead.contact}`,
          `Задача: ${lead.task}`,
        ].join("\n");
        const telegramResponse = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: message }),
          signal: AbortSignal.timeout(5_000),
        });
        const telegramResult = await telegramResponse.json().catch(() => null);
        if (telegramResponse.ok && telegramResult?.ok === true) {
          notificationStatus = "sent";
        } else {
          notificationStatus = "failed";
          const category = telegramFailureCategory(telegramResponse.status, telegramResult?.description);
          console.warn("Telegram notification failed", { category, status: telegramResponse.status });
          notificationError = category;
        }
      } catch (error) {
        notificationStatus = "failed";
        notificationError = error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "network_error";
        console.warn("Telegram notification request failed", { category: notificationError });
      }
    }

    return { success: true, saved: true, id: result.meta?.last_row_id ?? null, notificationStatus, notificationError };
}
