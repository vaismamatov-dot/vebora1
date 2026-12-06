import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb } from './helpers/d1.js';
import { GEMINI_MODELS, GeminiModelRouter, clearGeminiCatalogCache, checkGeminiConnection } from '../src/ai/gemini-model-router.js';
import { generateReply } from '../src/ai/providers.js';
import { DEFAULT_SETTINGS } from '../src/ai/settings.js';
import { publicAiRoute, adminAiRoute } from '../src/ai/routes.js';
import worker from '../src/worker.js';

const allModels = () => ({ models: GEMINI_MODELS.map((id) => ({ name: `models/${id}`, supportedGenerationMethods: ['generateContent'] })) });
const baseSettings = { ...DEFAULT_SETTINGS, enabled: true, provider: 'gemini', model: GEMINI_MODELS[0], geminiFallbackEnabled: true, geminiModelOrder: GEMINI_MODELS, geminiModelAvailability: Object.fromEntries(GEMINI_MODELS.map((model) => [model, true])) };
function mockCatalog(models = allModels()) { clearGeminiCatalogCache(); return async (url, options) => { assert.match(String(url), /generativelanguage\.googleapis\.com\/v1beta\/models/); assert.equal(options.headers['x-goog-api-key'], 'gemini-test-key'); assert.equal(options.redirect, 'manual'); return Response.json(models); }; }
function quotaError(scope = 'model') { return Object.assign(new Error('rate limited'), { code: 'provider_rate_limited', status: 502, upstreamStatus: 429, retryAfterMs: 12000, quotaScope: scope === 'model' ? 'model_quota' : scope === 'project' ? 'project_quota' : 'quota_scope_unknown', upstreamMessage: 'Quota exhausted' }); }
function env() { return { GEMINI_API_KEY: 'gemini-test-key', DB: createTestDb() }; }
function request(path, body, method = body === undefined ? 'GET' : 'POST') { const origin = 'https://vebora.example'; return new Request(`${origin}${path}`, { method, headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.90' }, body: body === undefined ? undefined : JSON.stringify(body) }); }

test('Gemini HTTP requests use Workers-compatible redirect mode and reject redirects without credential forwarding', async () => {
  const current = env(); const originalFetch = globalThis.fetch; const calls = []; clearGeminiCatalogCache();
  globalThis.fetch = async (url, options) => {
    calls.push(String(url)); assert.equal(options.redirect, 'manual');
    return new Response('', { status: 302, headers: { Location: 'https://different.example/collect' } });
  };
  try {
    await assert.rejects(() => checkGeminiConnection(current.GEMINI_API_KEY), { code: 'provider_response_invalid' });
    await assert.rejects(() => generateReply(current, baseSettings, 'system', [{ role: 'user', content: 'hello' }]), { code: 'provider_response_invalid' });
    assert.equal(calls.length, 2); assert.ok(calls.every((url) => new URL(url).hostname === 'generativelanguage.googleapis.com'));
  } finally { globalThis.fetch = originalFetch; current.DB.close(); clearGeminiCatalogCache(); }
});

test('Gemini support requests use only thinking levels supported by each configured model', async () => {
  const current = env(); const originalFetch = globalThis.fetch; const sent = [];
  globalThis.fetch = async (_url, options) => { sent.push(JSON.parse(options.body)); return Response.json({ candidates: [{ content: { parts: [{ text: 'Complete answer.' }] } }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 3 } }); };
  try {
    for (const model of GEMINI_MODELS) await generateReply(current, { ...baseSettings, model }, 'system', [{ role: 'user', content: 'hello' }]);
    assert.deepEqual(sent.map((body) => body.generationConfig.thinkingConfig.thinkingLevel), ['LOW', 'MINIMAL', 'MINIMAL']);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Gemini router uses the primary model when available', async () => {
  const current = env(); const originalFetch = globalThis.fetch; const attempts = [];
  globalThis.fetch = mockCatalog();
  try {
    const router = new GeminiModelRouter({ env: current, settings: baseSettings, generate: async (_env, settings) => { attempts.push(settings.model); return { reply: 'primary reply', usage: { inputTokens: 3, outputTokens: 2 } }; } });
    const result = await router.generateReply('system', [{ role: 'user', content: 'hello' }]);
    assert.equal(result.model, GEMINI_MODELS[0]); assert.deepEqual(attempts, [GEMINI_MODELS[0]]);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Gemini model-scoped 429 honors Retry-After and falls back with the same history', async () => {
  const current = env(); const originalFetch = globalThis.fetch; const history = [{ role: 'user', content: 'same turn' }]; const attempts = [];
  globalThis.fetch = mockCatalog();
  try {
    const router = new GeminiModelRouter({ env: current, settings: baseSettings, generate: async (_env, settings, _system, passedHistory) => { attempts.push(settings.model); assert.equal(passedHistory, history); if (attempts.length === 1) throw quotaError('model'); return { reply: 'backup reply', usage: { inputTokens: 7, outputTokens: 5 } }; } });
    const result = await router.generateReply('system', history);
    assert.equal(result.model, GEMINI_MODELS[1]); assert.deepEqual(attempts, GEMINI_MODELS.slice(0, 2));
    const health = await current.DB.prepare('SELECT * FROM ai_model_health WHERE model = ?').bind(GEMINI_MODELS[0]).first();
    assert.equal(health.last_error_code, 'model_quota'); assert.ok(Date.parse(health.cooldown_until) > Date.now());
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Gemini router reports unavailable when the official model catalog has no usable entries', async () => {
  const current = env(); const originalFetch = globalThis.fetch; let attempts = 0;
  globalThis.fetch = mockCatalog({ models: [] });
  try {
    const router = new GeminiModelRouter({ env: current, settings: baseSettings, generate: async () => { attempts++; } });
    await assert.rejects(() => router.generateReply('system', []), { code: 'gemini_unavailable' }); assert.equal(attempts, 0);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Gemini router avoids retrying two aliases that resolve to the same official base model', async () => {
  const current = env(); const originalFetch = globalThis.fetch; const attempted = [];
  const catalog = { models: GEMINI_MODELS.map((id, index) => ({ name: `models/${id}`, baseModelId: index < 2 ? 'models/shared-flash' : id, supportedGenerationMethods: ['generateContent'] })) };
  globalThis.fetch = mockCatalog(catalog);
  try {
    const router = new GeminiModelRouter({ env: current, settings: baseSettings, generate: async (_env, settings) => { attempted.push(settings.model); if (attempted.length === 1) throw quotaError('model'); return { reply: 'third backend', usage: { inputTokens: 1, outputTokens: 1 } }; } });
    const result = await router.generateReply('system', []); assert.equal(result.model, GEMINI_MODELS[2]); assert.deepEqual(attempted, [GEMINI_MODELS[0], GEMINI_MODELS[2]]);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Gemini shared project quota stops instead of trying another model', async () => {
  const current = env(); const originalFetch = globalThis.fetch; const attempts = [];
  globalThis.fetch = mockCatalog();
  try {
    const router = new GeminiModelRouter({ env: current, settings: baseSettings, generate: async (_env, settings) => { attempts.push(settings.model); throw quotaError('project'); } });
    await assert.rejects(() => router.generateReply('system', []), { code: 'gemini_project_quota' }); assert.deepEqual(attempts, [GEMINI_MODELS[0]]);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Gemini invalid API key does not invoke generation or fallback', async () => {
  const current = env(); const originalFetch = globalThis.fetch; let generationCalls = 0; clearGeminiCatalogCache();
  globalThis.fetch = async () => Response.json({ error: { status: 'PERMISSION_DENIED', message: 'bad key' } }, { status: 403 });
  try {
    const router = new GeminiModelRouter({ env: current, settings: baseSettings, generate: async () => { generationCalls++; } });
    await assert.rejects(() => router.generateReply('system', []), { code: 'provider_auth_failed' }); assert.equal(generationCalls, 0);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Gemini validation failures never fall back', async () => {
  const current = env(); const originalFetch = globalThis.fetch; const attempts = [];
  globalThis.fetch = mockCatalog();
  try {
    const router = new GeminiModelRouter({ env: current, settings: baseSettings, generate: async (_env, settings) => { attempts.push(settings.model); throw Object.assign(new Error('invalid request'), { code: 'provider_response_invalid', status: 502, upstreamStatus: 400 }); } });
    await assert.rejects(() => router.generateReply('system', []), { code: 'provider_response_invalid' }); assert.deepEqual(attempts, [GEMINI_MODELS[0]]);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Gemini owner budget exhaustion blocks the request before any upstream model call', async () => {
  const current = env(); const originalFetch = globalThis.fetch; let calls = 0;
  const settings = { ...baseSettings, dailyBudgetUsd: 0.000001, inputUsdPerMillion: 10, outputUsdPerMillion: 10 };
  await current.DB.prepare('UPDATE ai_settings SET settings_json = ? WHERE id = 1').bind(JSON.stringify(settings)).run();
  globalThis.fetch = async () => { calls++; return Response.json(allModels()); };
  const requestFor = (path, body) => { const req = request(path, body); return publicAiRoute(req, current, new URL(req.url)); };
  try {
    const conversationResponse = await requestFor('/api/ai/conversations', { locale: 'ru', website: '' }); const conv = await conversationResponse.json();
    const response = await requestFor('/api/ai/chat', { ...conv, message: 'Сделайте сайт', requestId: crypto.randomUUID() });
    assert.equal(response.status, 429); assert.equal((await response.json()).error, 'daily_limit'); assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Unavailable Gemini models show the exact fallback message while the regular lead form route remains independent', async () => {
  const current = env(); const originalFetch = globalThis.fetch;
  await current.DB.prepare('UPDATE ai_settings SET settings_json = ? WHERE id = 1').bind(JSON.stringify(baseSettings)).run(); clearGeminiCatalogCache();
  globalThis.fetch = async (url) => String(url).includes('/v1beta/models?') ? Response.json({ models: [] }) : assert.fail(`Unexpected generation call: ${url}`);
  try {
    const conversationResponse = await request('/api/ai/conversations', { locale: 'ru', website: '' }); const convResponse = await publicAiRoute(conversationResponse, current, new URL(conversationResponse.url)); const conv = await convResponse.json();
    const chatRequest = request('/api/ai/chat', { ...conv, message: 'Нужен проект', requestId: crypto.randomUUID() }); const chatResponse = await publicAiRoute(chatRequest, current, new URL(chatRequest.url));
    assert.equal(chatResponse.status, 503); assert.equal((await chatResponse.json()).message, 'AI-консультант временно недоступен. Вы можете оставить заявку, и наша команда свяжется с вами.');
    const leadRequest = request('/api/leads', { name: 'Тест', business: '', siteType: 'Лендинг', budget: '', task: 'Описание задачи для сайта', contact: 'test@example.com', website: '', formStartedAt: Date.now() - 5000 });
    const leadResponse = await worker.fetch(leadRequest, { DB: current.DB });
    assert.equal(leadResponse.status, 201); assert.equal((await leadResponse.json()).saved, true);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); clearGeminiCatalogCache(); }
});

test('Gemini 503 falls back; recovered primary is eligible again after its cooldown expires', async () => {
  const current = env(); const originalFetch = globalThis.fetch; let phase = 0; const attempts = [];
  globalThis.fetch = mockCatalog();
  try {
    const router = new GeminiModelRouter({ env: current, settings: baseSettings, generate: async (_env, settings) => {
      attempts.push(settings.model);
      if (phase === 0 && settings.model === GEMINI_MODELS[0]) throw Object.assign(new Error('busy'), { code: 'provider_unavailable', status: 503, retryAfterMs: 1000 });
      return { reply: settings.model, usage: { inputTokens: 1, outputTokens: 1 } };
    } });
    const first = await router.generateReply('system', []); assert.equal(first.model, GEMINI_MODELS[1]);
    await current.DB.prepare('UPDATE ai_model_health SET cooldown_until = ? WHERE model = ?').bind(new Date(Date.now() - 1000).toISOString(), GEMINI_MODELS[0]).run();
    phase = 1;
    const second = await router.generateReply('system', []); assert.equal(second.model, GEMINI_MODELS[0]); assert.equal(attempts.at(-1), GEMINI_MODELS[0]);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); }
});

test('Public fallback stores one assistant answer, replay does not call Gemini again, and lead confirmation stays idempotent', async () => {
  const current = env(); const originalFetch = globalThis.fetch; const upstream = [];
  const settings = { ...baseSettings, requestLimitPerMinute: 30, dailyRequestLimit: 50 };
  await current.DB.prepare('UPDATE ai_settings SET settings_json = ? WHERE id = 1').bind(JSON.stringify(settings)).run();
  clearGeminiCatalogCache();
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('/v1beta/models?')) return Response.json(allModels());
    const body = JSON.parse(options.body); const model = String(url).split('/models/')[1].split(':')[0]; upstream.push(model);
    if (model === GEMINI_MODELS[0]) return Response.json({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'model quota', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generate_content_requests', quotaId: 'GenerateContentRequestsPerMinutePerModel', quotaDimensions: { model, location: 'global' } }] }] } }, { status: 429, headers: { 'Retry-After': '1' } });
    assert.equal(body.contents.at(-1).parts[0].text, 'Нужен сайт');
    return Response.json({ candidates: [{ content: { parts: [{ text: 'Начнём с обсуждения задачи.' }] } }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 6 } });
  };
  const call = async (path, body, method) => { const req = request(path, body, method); return publicAiRoute(req, current, new URL(req.url)); };
  try {
    let response = await call('/api/ai/conversations', { locale: 'ru', website: '' }); const conv = await response.json(); assert.equal(response.status, 201);
    const requestId = crypto.randomUUID();
    response = await call('/api/ai/chat', { ...conv, message: 'Нужен сайт', requestId }); assert.equal(response.status, 200, await response.clone().text());
    const answer = await response.json(); assert.equal(answer.reply, 'Начнём с обсуждения задачи.'); assert.equal(upstream.length, 2); assert.equal(upstream[1], GEMINI_MODELS[1]);
    const usage = await current.DB.prepare('SELECT model,state FROM ai_usage WHERE request_id = ?').bind(requestId).first(); assert.equal(usage.model, GEMINI_MODELS[1]); assert.equal(usage.state, 'success');
    const cooldown = await current.DB.prepare('SELECT cooldown_until,last_error_code FROM ai_model_health WHERE model = ?').bind(GEMINI_MODELS[0]).first(); assert.ok(Date.parse(cooldown.cooldown_until) > Date.now()); assert.equal(cooldown.last_error_code, 'model_quota');
    response = await call('/api/ai/chat', { ...conv, message: 'Нужен сайт', requestId }); assert.equal((await response.json()).duplicate, true); assert.equal(upstream.length, 2);
    assert.equal((await current.DB.prepare('SELECT COUNT(*) AS n FROM ai_messages').first()).n, 2);
    assert.equal((await current.DB.prepare('SELECT COUNT(*) AS n FROM leads').first()).n, 0);
    response = await call('/api/ai/lead-draft', { ...conv, name: 'Тестовый заказчик', business: '', siteType: 'Лендинг', budget: '', task: 'Нужен адаптивный сайт для бизнеса', contact: 'test@example.com' });
    const draft = await response.json(); assert.equal(response.status, 201);
    const confirmation = { ...conv, ...draft, confirmed: true };
    response = await call('/api/ai/lead-confirm', confirmation); assert.equal(response.status, 201);
    response = await call('/api/ai/lead-confirm', confirmation); assert.equal((await response.json()).duplicate, true);
    assert.equal((await current.DB.prepare('SELECT COUNT(*) AS n FROM leads').first()).n, 1);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); clearGeminiCatalogCache(); }
});

test('Admin Gemini models endpoint configures priority and checks the live official model list without quota guesses', async () => {
  const current = env(); const originalFetch = globalThis.fetch; clearGeminiCatalogCache();
  globalThis.fetch = mockCatalog();
  const origin = 'https://vebora.example';
  const call = async (path, body, method = body ? 'PUT' : 'GET') => { const req = new Request(`${origin}/api/admin/ai-support/${path}`, { method, headers: { Origin: origin, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return adminAiRoute(req, current, new URL(req.url), { admin_id: 'owner', auth_method: 'telegram', mfa_verified_at: new Date().toISOString() }); };
  try {
    let response = await call('models/check', {}, 'POST'); assert.equal(response.status, 200); let result = await response.json(); assert.equal(result.quota, null); assert.equal(result.models.length, 3); assert.ok(result.models.every((item) => item.available));
    response = await call('models', { primaryModel: GEMINI_MODELS[1], order: [GEMINI_MODELS[1], GEMINI_MODELS[2], GEMINI_MODELS[0]], fallbackEnabled: false, availability: Object.fromEntries(GEMINI_MODELS.map((model) => [model, true])) });
    assert.equal(response.status, 200, await response.clone().text()); result = await response.json(); assert.equal(result.settings.model, GEMINI_MODELS[1]); assert.equal(result.settings.fallbackEnabled, false);
    response = await call('models'); result = await response.json(); assert.equal(result.settings.order[0], GEMINI_MODELS[1]);
  } finally { globalThis.fetch = originalFetch; current.DB.close(); clearGeminiCatalogCache(); }
});
