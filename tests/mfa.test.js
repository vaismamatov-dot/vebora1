import test from "node:test";
import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { createTestDb } from "./helpers/d1.js";
import { authenticate, cancelLogin, login, loginStatus, logout, requireCsrf, requireRecentMfa } from "../src/admin/auth.js";
import { telegramWebhook } from "../src/admin/telegram.js";
import { sha256 } from "../src/admin/common.js";
import { PASSWORD_HASH_ITERATIONS } from "../src/admin/password.js";

const origin = "https://vebora.example";
const password = "local-test-password-not-used-in-production";
const salt = Buffer.from("a-unique-test-salt-123456");
const encoded = `pbkdf2-sha256$${PASSWORD_HASH_ITERATIONS}$${salt.toString("base64url")}$${pbkdf2Sync(password, salt, PASSWORD_HASH_ITERATIONS, 32, "sha256").toString("base64url")}`;
const adminId = 123456789;
function fixture(t) {
  const DB = createTestDb();
  t.after(() => DB.close());
  return { DB, ADMIN_PASSWORD_HASH: encoded, ADMIN_USERNAME: "admin", TELEGRAM_BOT_TOKEN: "test-token", ADMIN_TELEGRAM_USER_ID: String(adminId), TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret-only" };
}
function req(path, body = {}, headers = {}) {
  return new Request(`${origin}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, ...headers }, body: JSON.stringify(body) });
}
function tokenCookie(response, name) {
  const line = response.headers.get("Set-Cookie") || "";
  const match = line.match(new RegExp(`${name}=([a-f0-9]+)`));
  return match ? `${name}=${match[1]}` : "";
}
function network(t, { fail = false } = {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url: String(url), payload: JSON.parse(options.body) });
    return new Response(JSON.stringify(fail ? { ok: false } : { ok: true, result: { message_id: 42 } }), { status: fail ? 503 : 200, headers: { "Content-Type": "application/json" } });
  });
  return calls;
}
async function start(env) {
  const response = await login(req("/api/admin/login", { username: "admin", password }), env, new URL(origin));
  const payload = await response.json();
  const challenge = env.DB.sqlite.prepare("SELECT * FROM admin_login_challenges ORDER BY created_at DESC LIMIT 1").get();
  return { response, payload, challenge, cookie: tokenCookie(response, "__Host-vebora_mfa") };
}
function callback(env, challenge, action = "a", from = adminId, secret = env.TELEGRAM_WEBHOOK_SECRET) {
  return telegramWebhook(req("/api/telegram/webhook", { callback_query: { id: "callback-test", from: { id: from }, message: { message_id: 42, chat: { id: adminId, type: "private" } }, data: `vbr:${action}:${challenge.id}` } }, { "X-Telegram-Bot-Api-Secret-Token": secret }), env);
}
function sessionCount(env) { return env.DB.sqlite.prepare("SELECT count(*) AS n FROM sessions").get().n; }

test("password-only login creates a protected session, enforces CSRF and logs out without Telegram", async (t) => {
  const env = { ...fixture(t), ADMIN_LOGIN_MODE: "password-only" }; const calls = network(t);
  assert.equal(await authenticate(new Request(origin), env), null);
  const response = await login(req("/api/admin/login", { username: "admin", password }), env, new URL(origin));
  assert.equal(response.status, 200); const payload = await response.json();
  assert.equal(payload.loginMethod, "password"); assert.equal(payload.requiresTelegram, undefined); assert.equal(calls.length, 0);
  const cookie = tokenCookie(response, "__Host-vebora_admin");
  const authenticatedRequest = new Request(origin, { headers: { Cookie: cookie } });
  const session = await authenticate(authenticatedRequest, env);
  assert.equal(session.admin_id, "owner"); assert.equal(session.auth_method, "password"); assert.equal(session.mfa_verified_at, null); assert.ok(session.password_verified_at);
  assert.equal(requireCsrf(req("/api/admin/settings"), session, new URL(origin)).status, 403);
  assert.equal(requireCsrf(req("/api/admin/settings", {}, { "X-CSRF-Token": payload.csrfToken }), session, new URL(origin)), null);
  assert.equal(await authenticate(authenticatedRequest, { ...env, ADMIN_LOGIN_MODE: "telegram" }), null);
  const signedOut = await logout(req("/api/admin/logout", {}, { Cookie: cookie, "X-CSRF-Token": payload.csrfToken }), env, session, new URL(origin));
  assert.equal(signedOut.status, 200); assert.equal(await authenticate(authenticatedRequest, env), null);
});

test("the retired public-mode variable cannot bypass login or CSRF", async (t) => {
  const env = { ...fixture(t), ADMIN_LOGIN_MODE: "password-only", ADMIN_PUBLIC_MODE: "true" };
  assert.equal(await authenticate(new Request(origin), env), null);
  assert.equal(await authenticate(new Request(origin, { headers: { Cookie: "__Host-vebora_admin=public-admin-mode" } }), env), null);
  assert.equal(requireCsrf(req("/api/admin/settings"), { auth_method: "public", csrf_token: "unused" }, new URL(origin)).status, 403);
});

test("unsupported old password hashes report a setup error rather than rejecting a correct password", async (t) => {
  const env = { ...fixture(t), ADMIN_LOGIN_MODE: "password-only", ADMIN_PASSWORD_HASH: encoded.replace('$100000$', '$310000$') };
  const response = await login(req("/api/admin/login", { username: "admin", password }), env, new URL(origin));
  assert.equal(response.status, 503); assert.equal((await response.json()).error, "admin_password_reset_required"); assert.equal(sessionCount(env), 0);
});

test("password login stays pending; Telegram approval creates one CSRF protected MFA session", async (t) => {
  const env = fixture(t); const calls = network(t); const started = await start(env);
  assert.equal(started.response.status, 200);
  assert.equal(started.payload.requiresTelegram, true);
  assert.match(started.payload.matchingCode, /^\d{6}$/);
  assert.equal(sessionCount(env), 0);
  assert.equal(started.response.headers.get("Set-Cookie").includes("__Host-vebora_admin"), false);
  assert.match(started.response.headers.get("Set-Cookie"), /HttpOnly; Secure; SameSite=Strict/);
  assert.equal(calls[0].payload.chat_id, String(adminId));
  assert.match(calls[0].payload.text, new RegExp(started.payload.matchingCode));
  assert.ok(Buffer.byteLength(calls[0].payload.reply_markup.inline_keyboard[0][0].callback_data) <= 64);
  assert.equal(await authenticate(new Request(origin, { headers: { Cookie: started.cookie } }), env), null);
  const pending = await loginStatus(req("/api/admin/login/status", {}, { Cookie: started.cookie }), env, new URL(origin));
  assert.equal((await pending.json()).status, "pending");
  assert.equal((await callback(env, started.challenge)).status, 200);
  const approved = await loginStatus(req("/api/admin/login/status", {}, { Cookie: started.cookie }), env, new URL(origin));
  const data = await approved.json();
  assert.equal(data.status, "approved"); assert.ok(data.csrfToken); assert.equal(sessionCount(env), 1);
  const adminCookie = tokenCookie(approved, "__Host-vebora_admin");
  const request = new Request(origin, { headers: { Cookie: adminCookie } });
  const session = await authenticate(request, env);
  assert.ok(session.mfa_verified_at); assert.equal(session.admin_id, "owner");
  assert.equal(await authenticate(request, { ...env, ADMIN_TELEGRAM_USER_ID: String(adminId + 1) }), null);
  assert.equal(requireRecentMfa(session), null);
  assert.equal(requireCsrf(req("/api/admin/settings"), session, new URL(origin)).status, 403);
  assert.equal(requireCsrf(req("/api/admin/settings", {}, { "X-CSRF-Token": data.csrfToken }), session, new URL(origin)), null);
  const replay = await callback(env, started.challenge);
  assert.equal((await replay.json()).handled, false);
  const repeat = await loginStatus(req("/api/admin/login/status", {}, { Cookie: started.cookie }), env, new URL(origin));
  assert.equal((await repeat.json()).status, "expired"); assert.equal(sessionCount(env), 1);
  const signedOut = await logout(req("/api/admin/logout", {}, { Cookie: adminCookie, "X-CSRF-Token": data.csrfToken }), env, session, new URL(origin));
  assert.equal(signedOut.status, 200); assert.equal(sessionCount(env), 0);
  assert.equal(await authenticate(request, env), null);
});

test("wrong username/password never request Telegram; bad attempts are limited", async (t) => {
  const env = fixture(t); const calls = network(t);
  const wrongName = await login(req("/api/admin/login", { username: "someone", password }), env, new URL(origin));
  assert.equal(wrongName.status, 401);
  for (let index = 0; index < 7; index++) {
    const result = await login(req("/api/admin/login", { username: "admin", password: "wrong" }), env, new URL(origin));
    assert.equal(result.status, 401);
  }
  const blocked = await login(req("/api/admin/login", { username: "admin", password }), env, new URL(origin));
  assert.equal(blocked.status, 429); assert.equal(calls.length, 0); assert.equal(sessionCount(env), 0);
});

test("missing Telegram setup and unavailable Telegram fail closed", async (t) => {
  const env = fixture(t); network(t, { fail: true });
  const absent = await login(req("/api/admin/login", { username: "admin", password }), { ...env, ADMIN_TELEGRAM_USER_ID: undefined }, new URL(origin));
  assert.equal(absent.status, 503); assert.equal((await absent.json()).error, "telegram_mfa_not_configured");
  const failed = await start(env);
  assert.equal(failed.response.status, 503); assert.equal(failed.payload.error, "telegram_mfa_unavailable");
  assert.equal(failed.challenge.status, "failed"); assert.equal(sessionCount(env), 0);
});

test("webhook secret and numeric Telegram sender must both match", async (t) => {
  const env = fixture(t); network(t); const started = await start(env);
  assert.equal((await callback(env, started.challenge, "a", adminId, "wrong-secret")).status, 403);
  assert.equal((await callback(env, started.challenge, "a", adminId + 1)).status, 200);
  const row = env.DB.sqlite.prepare("SELECT status FROM admin_login_challenges WHERE id = ?").get(started.challenge.id);
  assert.equal(row.status, "pending"); assert.equal(sessionCount(env), 0);
});

test("denied Telegram challenge cannot create a session", async (t) => {
  const env = fixture(t); network(t); const started = await start(env);
  await callback(env, started.challenge, "d");
  const result = await loginStatus(req("/api/admin/login/status", {}, { Cookie: started.cookie }), env, new URL(origin));
  assert.equal((await result.json()).status, "rejected"); assert.equal(sessionCount(env), 0);
  assert.equal((await (await callback(env, started.challenge)).json()).handled, false);
});

test("expired challenge is not approved; browser verifier is required to consume", async (t) => {
  const env = fixture(t); network(t); const started = await start(env);
  env.DB.sqlite.prepare("UPDATE admin_login_challenges SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", started.challenge.id);
  assert.equal((await (await callback(env, started.challenge)).json()).handled, false);
  assert.equal((await (await loginStatus(req("/api/admin/login/status", {}, { Cookie: started.cookie }), env, new URL(origin))).json()).status, "expired");
  assert.equal(sessionCount(env), 0);
});

test("approval cannot be consumed by another browser and can be cancelled", async (t) => {
  const env = fixture(t); network(t); const started = await start(env);
  await callback(env, started.challenge);
  const stranger = await loginStatus(req("/api/admin/login/status", {}, { Cookie: `__Host-vebora_mfa=${"b".repeat(64)}` }), env, new URL(origin));
  assert.equal((await stranger.json()).status, "expired"); assert.equal(sessionCount(env), 0);
  const canceled = await cancelLogin(req("/api/admin/login/cancel", {}, { Cookie: started.cookie }), env, new URL(origin));
  assert.equal(canceled.status, 200);
  assert.equal((await (await loginStatus(req("/api/admin/login/status", {}, { Cookie: started.cookie }), env, new URL(origin))).json()).status, "expired");
});

test("MFA spam cooldown is enforced after a correct password", async (t) => {
  const env = fixture(t); const calls = network(t);
  await start(env); const again = await start(env);
  assert.equal(again.response.status, 429); assert.equal(calls.length, 1);
});

test("legacy sessions and sessions from old identity configuration cannot authenticate", async (t) => {
  const env = fixture(t); const rawToken = "e".repeat(64); const tokenHash = await sha256(rawToken);
  env.DB.sqlite.prepare("INSERT INTO sessions (token_hash,csrf_token,expires_at) VALUES (?,?,?)").run(tokenHash, "csrf", "2099-01-01T00:00:00.000Z");
  const request = new Request(origin, { headers: { Cookie: `__Host-vebora_admin=${rawToken}` } });
  assert.equal(await authenticate(request, env), null);
  assert.equal(requireRecentMfa({ mfa_verified_at: "2000-01-01T00:00:00.000Z" }).status, 403);
});

test("two concurrent polls can consume an approval only once", async (t) => {
  const env = fixture(t); network(t); const started = await start(env);
  await callback(env, started.challenge);
  const results = await Promise.all([0, 1].map(() => loginStatus(req("/api/admin/login/status", {}, { Cookie: started.cookie }), env, new URL(origin))));
  const states = await Promise.all(results.map(async (result) => (await result.json()).status));
  assert.deepEqual(states.sort(), ["approved", "expired"]); assert.equal(sessionCount(env), 1);
});

test("auth cleanup is bounded and preserves audit records", async (t) => {
  const env = fixture(t); network(t);
  const insert = env.DB.sqlite.prepare("INSERT INTO auth_attempts (ip_hash,created_at) VALUES ('old','2000-01-01T00:00:00.000Z')");
  for (let index = 0; index < 600; index++) insert.run();
  env.DB.sqlite.prepare("INSERT INTO audit_logs (admin_id,action,entity_type,entity_id) VALUES ('owner','security.test','admin','owner')").run();
  await start(env);
  assert.equal(env.DB.sqlite.prepare("SELECT count(*) AS n FROM auth_attempts WHERE ip_hash = 'old'").get().n, 100);
  assert.equal(env.DB.sqlite.prepare("SELECT count(*) AS n FROM audit_logs WHERE action = 'security.test'").get().n, 1);
});
