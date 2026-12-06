import { ADMIN_COOKIE, SESSION_TTL_SECONDS, response, readJson, safeSameOrigin, sha256, audit } from "./common.js";
import { authConfigHash, equalConstantTime, sendLoginChallenge, telegramAdminId } from "./telegram.js";
import { isSupportedPasswordHash, verifyPassword } from "./password.js";
export { telegramWebhook } from "./telegram.js";

const CHALLENGE_COOKIE = "__Host-vebora_mfa";
const CHALLENGE_SECONDS = 120;

function randomToken(bytes = 32) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
function matchingCode() {
  // Rejection sampling keeps the six-digit code uniformly distributed.
  let value;
  do { value = crypto.getRandomValues(new Uint32Array(1))[0]; } while (value >= 4_294_000_000);
  return String(value % 1_000_000).padStart(6, "0");
}
function cookieValue(request, name = ADMIN_COOKIE) {
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return "";
}
function secureCookie(name, value, maxAge) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}
function sessionResponse(rawToken, csrfToken, expiresAt, username, loginMethod, extraCookie = "", extraBody = {}) {
  const headers = new Headers();
  headers.append("Set-Cookie", secureCookie(ADMIN_COOKIE, rawToken, SESSION_TTL_SECONDS));
  if (extraCookie) headers.append("Set-Cookie", extraCookie);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(JSON.stringify({ success: true, loginMethod, username, csrfToken, expiresAt, ...extraBody }), { status: 200, headers });
}
function postOriginError(request, url) {
  if (request.method !== "POST") return response({ error: "method_not_allowed" }, 405, { Allow: "POST" });
  if (!safeSameOrigin(request, url)) return response({ error: "origin_rejected" }, 403);
  return null;
}

export async function login(request, env, url) {
  const requestError = postOriginError(request, url);
  if (requestError) return requestError;
  if (!env.ADMIN_PASSWORD_HASH) return response({ error: "admin_not_configured" }, 503);
  if (!isSupportedPasswordHash(env.ADMIN_PASSWORD_HASH)) return response({ error: "admin_password_reset_required" }, 503);
  let password, username;
  try {
    const payload = await readJson(request, 4096);
    password = typeof payload.password === "string" ? payload.password : "";
    username = typeof payload.username === "string" ? payload.username.trim() : "";
    if (password.length < 1 || password.length > 256 || !username || username.length > 80) return response({ error: "invalid_credentials" }, 401);
  } catch (error) { return response({ error: "invalid_request", message: error.message }, error.status || 400); }
  const now = new Date();
  const nowIso = now.toISOString();
  const ipHash = await sha256(`${env.ADMIN_IP_PEPPER || env.ADMIN_PASSWORD_HASH}:${request.headers.get("CF-Connecting-IP") || "unknown"}`);
  // Bound cleanup per login request; security audit records are retained separately.
  await env.DB.prepare("DELETE FROM auth_attempts WHERE id IN (SELECT id FROM auth_attempts WHERE created_at < ? LIMIT 500)")
    .bind(new Date(now.getTime() - 7 * 86_400_000).toISOString()).run();
  await env.DB.prepare("DELETE FROM admin_login_challenges WHERE id IN (SELECT id FROM admin_login_challenges WHERE expires_at < ? LIMIT 500)")
    .bind(new Date(now.getTime() - 86_400_000).toISOString()).run();
  const attempt = await env.DB.prepare("INSERT INTO auth_attempts (ip_hash) SELECT ? WHERE (SELECT COUNT(*) FROM auth_attempts WHERE ip_hash = ? AND created_at > ?) < 8")
    .bind(ipHash, ipHash, new Date(now.getTime() - 15 * 60_000).toISOString()).run();
  if (!attempt.success || !attempt.meta?.changes) return response({ error: "too_many_attempts" }, 429, { "Retry-After": "900" });
  let valid = false;
  try { valid = await verifyPassword(password, env.ADMIN_PASSWORD_HASH); } catch { valid = false; }
  if (!equalConstantTime(username, String(env.ADMIN_USERNAME || "admin"))) valid = false;
  if (!valid) {
    await audit(env, "owner", "security.login_failed", "admin", "owner");
    return response({ error: "invalid_credentials" }, 401);
  }
  if ((env.ADMIN_LOGIN_MODE || "telegram") === "password-only") {
    const rawToken = randomToken();
    const tokenHash = await sha256(rawToken);
    const csrfToken = randomToken(24);
    const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
    const authHash = await authConfigHash(env, "password-only");
    const created = await env.DB.prepare("INSERT INTO sessions (token_hash,csrf_token,expires_at,mfa_verified_at,auth_config_hash,auth_method,password_verified_at) VALUES (?,?,?,NULL,?,'password',?)")
      .bind(tokenHash, csrfToken, expiresAt, authHash, nowIso).run();
    if (!created.success) return response({ error: "session_create_failed" }, 503);
    await env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(nowIso).run();
    await env.DB.prepare("DELETE FROM auth_attempts WHERE ip_hash = ?").bind(ipHash).run();
    await audit(env, "owner", "security.login_success_password_only", "admin", "owner");
    return sessionResponse(rawToken, csrfToken, expiresAt, env.ADMIN_USERNAME || "admin", "password");
  }
  if (!env.TELEGRAM_BOT_TOKEN || !telegramAdminId(env) || !env.TELEGRAM_WEBHOOK_SECRET) return response({ error: "telegram_mfa_not_configured" }, 503);
  const browserToken = randomToken();
  const browserHash = await sha256(browserToken);
  const challengeId = crypto.randomUUID().replace(/-/g, "");
  const code = matchingCode();
  const expiresAt = new Date(now.getTime() + CHALLENGE_SECONDS * 1000).toISOString();
  const configHash = await authConfigHash(env, "telegram");
  // Both frequency constraints are tested in the INSERT itself, preventing concurrent requests bypassing the cooldown.
  const reserved = await env.DB.prepare("INSERT INTO admin_login_challenges (id,admin_id,browser_token_hash,matching_code,telegram_user_id,auth_config_hash,ip_hash,status,created_at,expires_at) SELECT ?,'owner',?,?,?,?,?,'pending',?,? WHERE NOT EXISTS (SELECT 1 FROM admin_login_challenges WHERE admin_id = 'owner' AND created_at > ?) AND (SELECT COUNT(*) FROM admin_login_challenges WHERE admin_id = 'owner' AND created_at > ?) < 5")
    .bind(challengeId, browserHash, code, telegramAdminId(env), configHash, ipHash, nowIso, expiresAt, new Date(now.getTime() - 30_000).toISOString(), new Date(now.getTime() - 3_600_000).toISOString()).run();
  if (!reserved.success || !reserved.meta?.changes) return response({ error: "mfa_rate_limited", message: "Подождите перед новым запросом подтверждения." }, 429, { "Retry-After": "30" });
  await env.DB.prepare("UPDATE admin_login_challenges SET status = 'expired' WHERE status IN ('pending','approved') AND expires_at <= ?").bind(nowIso).run();
  const previousToken = cookieValue(request, CHALLENGE_COOKIE);
  if (/^[a-f0-9]{64}$/.test(previousToken)) await env.DB.prepare("UPDATE admin_login_challenges SET status = 'cancelled' WHERE browser_token_hash = ? AND status IN ('pending','approved')").bind(await sha256(previousToken)).run();
  const sent = await sendLoginChallenge(env, { id: challengeId, matchingCode: code });
  if (!sent.ok) {
    await env.DB.prepare("UPDATE admin_login_challenges SET status = 'failed' WHERE id = ? AND status = 'pending'").bind(challengeId).run();
    await audit(env, "owner", "security.mfa_delivery_failed", "admin_challenge", challengeId);
    return response({ error: "telegram_mfa_unavailable", message: "Telegram недоступен. Вход закрыт до подтверждения." }, 503);
  }
  if (Number.isSafeInteger(sent.result?.message_id)) await env.DB.prepare("UPDATE admin_login_challenges SET telegram_message_id = ? WHERE id = ?").bind(sent.result.message_id, challengeId).run();
  await audit(env, "owner", "security.mfa_requested", "admin_challenge", challengeId);
  return response({ success: true, requiresTelegram: true, matchingCode: code, expiresAt }, 200, { "Set-Cookie": secureCookie(CHALLENGE_COOKIE, browserToken, CHALLENGE_SECONDS) });
}

export async function loginStatus(request, env, url) {
  const requestError = postOriginError(request, url);
  if (requestError) return requestError;
  const browserToken = cookieValue(request, CHALLENGE_COOKIE);
  if (!/^[a-f0-9]{64}$/.test(browserToken)) return response({ success: true, status: "expired" });
  const browserHash = await sha256(browserToken);
  const challenge = await env.DB.prepare("SELECT * FROM admin_login_challenges WHERE browser_token_hash = ?").bind(browserHash).first();
  const now = new Date().toISOString();
  const configHash = await authConfigHash(env, "telegram");
  const clearChallenge = { "Set-Cookie": secureCookie(CHALLENGE_COOKIE, "", 0) };
  if (!challenge || challenge.expires_at <= now || challenge.auth_config_hash !== configHash) {
    if (challenge) await env.DB.prepare("UPDATE admin_login_challenges SET status = 'expired' WHERE id = ? AND status IN ('pending','approved')").bind(challenge.id).run();
    return response({ success: true, status: "expired" }, 200, clearChallenge);
  }
  if (challenge.status === "pending") return response({ success: true, status: "pending", expiresAt: challenge.expires_at });
  if (challenge.status !== "approved") return response({ success: true, status: challenge.status === "rejected" ? "rejected" : "expired" }, 200, clearChallenge);
  const rawToken = randomToken();
  const tokenHash = await sha256(rawToken);
  const csrfToken = randomToken(24);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  // D1 batch is transactional: a single request can claim an approval, and only that request can create a session.
  const results = await env.DB.batch([
    env.DB.prepare("UPDATE admin_login_challenges SET status = 'consumed', consumed_at = ?, session_token_hash = ? WHERE id = ? AND browser_token_hash = ? AND status = 'approved' AND expires_at > ? AND auth_config_hash = ?")
      .bind(now, tokenHash, challenge.id, browserHash, now, configHash),
    env.DB.prepare("INSERT INTO sessions (token_hash,csrf_token,expires_at,mfa_verified_at,auth_config_hash,auth_method,password_verified_at) SELECT ?,?,?,?,?, 'telegram', NULL FROM admin_login_challenges WHERE id = ? AND status = 'consumed' AND session_token_hash = ?")
      .bind(tokenHash, csrfToken, expiresAt, now, configHash, challenge.id, tokenHash),
  ]);
  if (!results.every((item) => item.success)) return response({ error: "session_create_failed" }, 503);
  if (!results[1].meta?.changes) return response({ success: true, status: "expired" }, 200, clearChallenge);
  await env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now).run();
  await env.DB.prepare("DELETE FROM auth_attempts WHERE ip_hash = ?").bind(challenge.ip_hash).run();
  await audit(env, "owner", "security.login_success", "admin_challenge", challenge.id);
  return sessionResponse(rawToken, csrfToken, expiresAt, env.ADMIN_USERNAME || "admin", "telegram", secureCookie(CHALLENGE_COOKIE, "", 0), { status: "approved" });
}

export async function cancelLogin(request, env, url) {
  const requestError = postOriginError(request, url);
  if (requestError) return requestError;
  const token = cookieValue(request, CHALLENGE_COOKIE);
  if (/^[a-f0-9]{64}$/.test(token)) await env.DB.prepare("UPDATE admin_login_challenges SET status = 'cancelled' WHERE browser_token_hash = ? AND status IN ('pending','approved')").bind(await sha256(token)).run();
  return response({ success: true }, 200, { "Set-Cookie": secureCookie(CHALLENGE_COOKIE, "", 0) });
}

export async function authenticate(request, env) {
  const loginMode = env.ADMIN_LOGIN_MODE || "telegram";
  if (!isSupportedPasswordHash(env.ADMIN_PASSWORD_HASH) || !["telegram", "password-only"].includes(loginMode)) return null;
  if (loginMode === "telegram" && (!telegramAdminId(env) || !env.TELEGRAM_WEBHOOK_SECRET || !env.TELEGRAM_BOT_TOKEN)) return null;
  const rawToken = cookieValue(request);
  if (!/^[a-f0-9]{64}$/.test(rawToken)) return null;
  const session = await env.DB.prepare("SELECT s.csrf_token,s.expires_at,s.mfa_verified_at,s.auth_method,s.password_verified_at,a.id AS admin_id,a.username FROM sessions s JOIN admins a ON a.id = 'owner' WHERE s.token_hash = ? AND s.expires_at > ? AND s.auth_config_hash = ? AND ((s.auth_method = 'telegram' AND s.mfa_verified_at IS NOT NULL) OR (s.auth_method = 'password' AND s.password_verified_at IS NOT NULL))")
    .bind(await sha256(rawToken), new Date().toISOString(), await authConfigHash(env, loginMode)).first();
  return session && session.auth_method === loginMode.replace("-only", "") ? { ...session, username: env.ADMIN_USERNAME || "admin" } : null;
}

export function requireCsrf(request, session, url) {
  if (!safeSameOrigin(request, url)) return response({ error: "origin_rejected" }, 403);
  const token = request.headers.get("X-CSRF-Token") || "";
  if (!token || !equalConstantTime(token, session.csrf_token || "")) return response({ error: "csrf_rejected" }, 403);
  return null;
}
export function requireRecentMfa(session) {
  if (session.auth_method !== "telegram") return response({ error: "reauth_required", message: "Это действие требует входа с подтверждением Telegram." }, 403);
  const age = Date.now() - new Date(session.mfa_verified_at || "").getTime();
  return !Number.isFinite(age) || age < 0 || age > 5 * 60_000 ? response({ error: "reauth_required", message: "Повторите вход с Telegram-подтверждением перед изменением провайдера." }, 403) : null;
}
export async function sessionInfo(session) {
  return response({ success: true, username: session.username, csrfToken: session.csrf_token, expiresAt: session.expires_at, loginMethod: session.auth_method, mfaVerifiedAt: session.auth_method === "telegram" ? session.mfa_verified_at : null });
}
export async function logout(request, env, session, url) {
  const csrfError = requireCsrf(request, session, url);
  if (csrfError) return csrfError;
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(cookieValue(request))).run();
  await audit(env, session.admin_id, "security.logout", "admin", session.admin_id);
  return response({ success: true }, 200, { "Set-Cookie": secureCookie(ADMIN_COOKIE, "", 0) });
}
