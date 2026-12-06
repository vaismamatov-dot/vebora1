import { audit, readJson, response, sha256 } from "./common.js";

export function equalConstantTime(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let difference = 0;
  for (let i = 0; i < left.length; i += 1) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

export function telegramAdminId(env) {
  const value = String(env.ADMIN_TELEGRAM_USER_ID || "");
  return /^[1-9]\d{3,15}$/.test(value) && Number.isSafeInteger(Number(value)) ? value : "";
}

export async function authConfigHash(env, mode = env.ADMIN_LOGIN_MODE || "telegram") {
  return sha256(`${mode}\n${env.ADMIN_USERNAME || "admin"}\n${env.ADMIN_PASSWORD_HASH || ""}\n${telegramAdminId(env)}`);
}

export async function telegramCall(env, method, payload) {
  if (!env.TELEGRAM_BOT_TOKEN) return { ok: false, error: "telegram_not_configured" };
  try {
    const result = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload), signal: AbortSignal.timeout(7000),
    });
    const json = await result.json().catch(() => null);
    return result.ok && json?.ok === true ? { ok: true, result: json.result } : { ok: false, error: "telegram_unavailable" };
  } catch { return { ok: false, error: "telegram_unavailable" }; }
}

export async function sendLoginChallenge(env, challenge) {
  return telegramCall(env, "sendMessage", {
    chat_id: telegramAdminId(env),
    text: `Вход в VEBORA Admin\nКод на экране: ${challenge.matchingCode}\nПодтвердите только ваш запрос с таким же кодом. Запрос действует 120 секунд. Если вы не входили, нажмите «Отклонить».`,
    reply_markup: { inline_keyboard: [[
      { text: "Подтвердить", callback_data: `vbr:a:${challenge.id}` },
      { text: "Отклонить", callback_data: `vbr:d:${challenge.id}` },
    ]] },
  });
}

export async function telegramWebhook(request, env) {
  if (request.method !== "POST") return response({ error: "method_not_allowed" }, 405, { Allow: "POST" });
  if (!env.TELEGRAM_WEBHOOK_SECRET || !telegramAdminId(env)) return response({ error: "telegram_not_configured" }, 503);
  if (!equalConstantTime(request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "", env.TELEGRAM_WEBHOOK_SECRET)) return response({ error: "webhook_unauthorized" }, 403);
  let payload;
  try { payload = await readJson(request, 32_768); }
  catch (error) { return response({ error: "invalid_update" }, error.status || 400); }
  const query = payload.callback_query;
  const match = typeof query?.data === "string" ? query.data.match(/^vbr:([ad]):([a-f0-9]{32})$/) : null;
  if (!match) return response({ success: true, ignored: true });
  const answer = (message) => typeof query.id === "string" && query.id.length < 200 ? telegramCall(env, "answerCallbackQuery", { callback_query_id: query.id, text: message }) : null;
  const actor = Number.isSafeInteger(query.from?.id) ? String(query.from.id) : "";
  if (actor !== telegramAdminId(env) || String(query.message?.chat?.id || "") !== telegramAdminId(env)) {
    await audit(env, "owner", "security.mfa_actor_rejected", "admin_challenge", match[2]);
    await answer("Этот запрос предназначен другому администратору.");
    return response({ success: true, ignored: true });
  }
  const now = new Date().toISOString();
  const configHash = await authConfigHash(env);
  const state = match[1] === "a" ? "approved" : "rejected";
  const result = await env.DB.prepare("UPDATE admin_login_challenges SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending' AND expires_at > ? AND telegram_user_id = ? AND auth_config_hash = ? AND (telegram_message_id IS NULL OR telegram_message_id = ?)")
    .bind(state, now, match[2], now, actor, configHash, Number(query.message?.message_id || 0)).run();
  const changed = result.success && Number(result.meta?.changes) === 1;
  if (changed) {
    await audit(env, "owner", `security.mfa_${state}`, "admin_challenge", match[2]);
    await answer(state === "approved" ? "Подтверждено. Вернитесь в браузер." : "Вход отклонён.");
    await telegramCall(env, "editMessageReplyMarkup", { chat_id: actor, message_id: query.message.message_id, reply_markup: { inline_keyboard: [] } });
  } else {
    await audit(env, "owner", "security.mfa_stale_callback", "admin_challenge", match[2]);
    await answer("Запрос уже обработан или срок его действия истёк.");
  }
  return response({ success: true, handled: changed });
}
