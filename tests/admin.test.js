import test from "node:test";
import assert from "node:assert/strict";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import worker from "../src/worker.js";
import { PASSWORD_HASH_ITERATIONS } from "../src/admin/password.js";

const origin = "https://vebora1.vaismamatov.workers.dev";

function request(path, { method = "GET", body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers["Content-Type"] ||= "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request(`${origin}${path}`, init);
}

test("admin API rejects anonymous requests and never exposes protected views", async () => {
  const response = await worker.fetch(request("/api/admin/leads"), { DB: {}, ASSETS: { fetch: () => new Response("assets") } });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "unauthorized");
});

test("admin login requires same-origin and an explicitly configured password hash", async () => {
  const env = { DB: {}, ASSETS: { fetch: () => new Response("assets") } };
  const crossOrigin = await worker.fetch(request("/api/admin/login", { method: "POST", body: { password: "not-a-real-password" }, headers: { Origin: "https://attacker.invalid" } }), env);
  assert.equal(crossOrigin.status, 403);
  const notConfigured = await worker.fetch(request("/api/admin/login", { method: "POST", body: { password: "not-a-real-password" }, headers: { Origin: origin } }), env);
  assert.equal(notConfigured.status, 503);
  assert.equal((await notConfigured.json()).error, "admin_not_configured");
});

test("a correct password cannot create an admin session without configured Telegram MFA", async () => {
  const password = "a-long-test-password-that-is-not-used-anywhere-else";
  const iterations = PASSWORD_HASH_ITERATIONS;
  const salt = randomBytes(16).toString("base64url");
  const derived = pbkdf2Sync(password, Buffer.from(salt, "base64url"), iterations, 32, "sha256").toString("base64url");
  let sessionInserted = false;
  const env = {
    ADMIN_PASSWORD_HASH: `pbkdf2-sha256$${iterations}$${salt}$${derived}`,
    DB: { prepare(sql) { return { bind() { return { first: async () => ({ count: 0 }), run: async () => { if (sql.includes("INSERT INTO sessions")) sessionInserted = true; return { success: true, meta: { changes: 1 } }; } }; } }; } },
    ASSETS: { fetch: () => new Response("assets") },
  };
  const login = await worker.fetch(request("/api/admin/login", { method: "POST", body: { username: "admin", password }, headers: { Origin: origin } }), env);
  assert.equal(login.status, 503);
  assert.equal((await login.json()).error, "telegram_mfa_not_configured");
  assert.equal(login.headers.has("Set-Cookie"), false);
  assert.equal(sessionInserted, false);
});
test("analytics accepts only allowlisted events and strips query strings", async () => {
  const inserts = [];
  const env = { DB: { prepare(sql) { return { bind(...values) { return { run: async () => { inserts.push({ sql, values }); return { success: true, meta: { changes: 1 } }; } }; } }; } } };
  const valid = await worker.fetch(request("/api/analytics/events", { method: "POST", body: { event: "page_view", path: "/services?email=private@example.com" }, headers: { Origin: origin } }), env);
  assert.equal(valid.status, 202);
  assert.deepEqual(inserts[0].values, ["page_view", "/services"]);
  const invalid = await worker.fetch(request("/api/analytics/events", { method: "POST", body: { event: "user_email", path: "/" }, headers: { Origin: origin } }), env);
  assert.equal(invalid.status, 400);
});

