import { audit, escapedLike, id, readJson, response, safeSameOrigin, sha256, text } from '../admin/common.js';
import { validateLead, persistLead } from '../leads.js';
import { getSettings, providerConnection, validateSettings } from './settings.js';
import { buildSystem, knowledgeRecords } from './knowledge.js';
import { generateReply } from './providers.js';
import { GeminiModelRouter, GEMINI_MODELS, checkGeminiConnection, modelCandidates } from './gemini-model-router.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const TOKEN = /^[a-f0-9]{64}$/;
const MESSAGES = { ai_disabled: 'AI-консультант пока отключён. Оставьте заявку через форму сайта.', provider_not_configured: 'AI пока не подключён. Вы можете связаться с человеком через форму сайта.', model_not_configured: 'Модель AI ещё не выбрана.', pricing_required: 'Для AI не настроены ставки бюджета.', endpoint_not_configured: 'Адрес AI-провайдера не настроен.', endpoint_not_allowed: 'Адрес AI-провайдера не разрешён.', conversation_not_found: 'Диалог не найден или срок его хранения истёк.', conversation_closed: 'Этот диалог закрыт. Начните новый.', rate_limited: 'Слишком много запросов. Подождите минуту.', daily_limit: 'Дневной лимит AI исчерпан. Свяжитесь с человеком через форму сайта.', request_in_progress: 'Дождитесь завершения предыдущего ответа.', provider_timeout: 'AI не успел ответить. Попробуйте позже.', provider_auth_failed: 'AI-провайдер пока недоступен. Свяжитесь с человеком.', provider_rate_limited: 'AI-провайдер занят. Попробуйте позже.', gemini_unavailable: 'AI-консультант временно недоступен. Вы можете оставить заявку, и наша команда свяжется с вами.', gemini_project_quota: 'AI-консультант временно недоступен. Вы можете оставить заявку, и наша команда свяжется с вами.', provider_unavailable: 'AI временно недоступен. Попробуйте позже или оставьте заявку.', provider_response_invalid: 'Не удалось получить ответ AI. Попробуйте позже.', explicit_confirmation_required: 'Для отправки заявки подтвердите резюме и согласие.', draft_expired: 'Резюме заявки устарело. Заполните его заново.', reauthentication_required: 'Для изменения провайдера или модели войдите заново и повторите действие в течение 5 минут.' };
function error(code, status = 400) { return Object.assign(new Error(MESSAGES[code] || code), { code, status }); }
function fail(errorValue) { const code = errorValue.code || (errorValue.status && errorValue.status < 500 ? 'validation_error' : 'ai_unavailable'); const status = errorValue.status || (code === 'validation_error' ? 400 : 503); return response({ success: false, error: code, message: MESSAGES[code] || (status < 500 ? errorValue.message : 'Сервис AI временно недоступен.') }, status); }
function randomToken() { return [...crypto.getRandomValues(new Uint8Array(32))].map((n) => n.toString(16).padStart(2, '0')).join(''); }
function constantEqual(a, b) { if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false; let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0; }
const nowIso = () => new Date().toISOString();
const retentionCutoff = (settings) => new Date(Date.now() - settings.retentionDays * 86400000).toISOString();
let lastCleanup = 0;
export async function cleanupAi(env, settings, force = false) {
  if (!force && Date.now() - lastCleanup < 600000) return;
  const cutoff = retentionCutoff(settings);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM ai_messages WHERE created_at < ?').bind(cutoff),
    env.DB.prepare('DELETE FROM ai_conversations WHERE created_at < ? OR updated_at < ?').bind(cutoff, cutoff),
    env.DB.prepare('DELETE FROM ai_lead_drafts WHERE expires_at < ?').bind(nowIso()),
    env.DB.prepare('DELETE FROM ai_usage WHERE created_at < ?').bind(new Date(Date.now() - 90 * 86400000).toISOString()),
    env.DB.prepare('DELETE FROM ai_daily_usage WHERE day < ?').bind(new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10)),
    env.DB.prepare('DELETE FROM ai_rate_limits WHERE window_start < ?').bind(Date.now() - 86400000),
  ]);
  lastCleanup = Date.now();
}
async function rate(env, scope, limit, windowMs = 60000) {
  const window = Math.floor(Date.now() / windowMs) * windowMs;
  const row = await env.DB.prepare('INSERT INTO ai_rate_limits (scope, window_start, count) VALUES (?, ?, 1) ON CONFLICT(scope) DO UPDATE SET window_start = excluded.window_start, count = CASE WHEN ai_rate_limits.window_start = excluded.window_start THEN ai_rate_limits.count + 1 ELSE 1 END WHERE ai_rate_limits.window_start != excluded.window_start OR ai_rate_limits.count < ? RETURNING count').bind(scope, window, limit).first();
  if (!row) throw error('rate_limited', 429);
}
async function clientHash(request, env) { return sha256(`${env.AI_RATE_PEPPER || env.ADMIN_PASSWORD_HASH || env.OPENAI_API_KEY || env.GEMINI_API_KEY || env.AI_COMPATIBLE_API_KEY}:${request.headers.get('CF-Connecting-IP') || 'unknown'}`); }
async function conversation(env, body, settings) {
  if (!UUID.test(String(body.conversationId || '')) || !TOKEN.test(String(body.token || ''))) throw error('conversation_not_found', 401);
  const row = await env.DB.prepare('SELECT * FROM ai_conversations WHERE id = ?').bind(body.conversationId).first();
  const cutoff = retentionCutoff(settings);
  if (!row || row.created_at < cutoff || row.updated_at < cutoff || !constantEqual(row.token_hash, await sha256(body.token))) throw error('conversation_not_found', 401);
  return row;
}
function requireAvailable(env, settings) { const connection = providerConnection(env, settings); if (!connection.configured) throw error(connection.reason, 503); }
async function reserve(env, settings, requestId, conversationId, system, history) {
  const inputReserve = new TextEncoder().encode(system + JSON.stringify(history)).byteLength + 1024;
  const attemptCount = settings.provider === 'gemini' ? Math.max(1, modelCandidates(settings).length) : 1;
  const reservedTokens = (inputReserve + settings.maxOutputTokens) * attemptCount;
  const priced = settings.inputUsdPerMillion !== null && settings.outputUsdPerMillion !== null;
  const reservedMicros = priced ? Math.ceil((inputReserve * settings.inputUsdPerMillion + settings.maxOutputTokens * settings.outputUsdPerMillion) * attemptCount) : 0;
  const day = nowIso().slice(0, 10);
  const row = await env.DB.prepare('INSERT INTO ai_daily_usage (day, requests, reserved_tokens, reserved_microusd) SELECT ?, 1, ?, ? WHERE ? <= ? AND (? = 0 OR ? <= ?) ON CONFLICT(day) DO UPDATE SET requests = requests + 1, reserved_tokens = reserved_tokens + excluded.reserved_tokens, reserved_microusd = reserved_microusd + excluded.reserved_microusd WHERE requests < ? AND reserved_tokens + excluded.reserved_tokens <= ? AND (? = 0 OR reserved_microusd + excluded.reserved_microusd <= ?) RETURNING requests').bind(day, reservedTokens, reservedMicros, reservedTokens, settings.dailyTokenLimit, settings.dailyBudgetUsd, reservedMicros, Math.floor(settings.dailyBudgetUsd * 1000000), settings.dailyRequestLimit, settings.dailyTokenLimit, settings.dailyBudgetUsd, Math.floor(settings.dailyBudgetUsd * 1000000)).first();
  if (!row) throw error('daily_limit', 429);
  await env.DB.prepare("INSERT INTO ai_usage (request_id, conversation_id, day, state, provider, model, reserved_tokens, reserved_microusd) VALUES (?, ?, ?, 'reserved', ?, ?, ?, ?)").bind(requestId, conversationId, day, settings.provider, settings.model, reservedTokens, reservedMicros).run();
  return { day, priced, reservedTokens, reservedMicros };
}
async function finishUsage(env, settings, requestId, reservation, result) {
  const known = reservation.priced && result.usage.usageKnown;
  const micros = known ? Math.ceil(result.usage.inputTokens * settings.inputUsdPerMillion + result.usage.outputTokens * settings.outputUsdPerMillion) : null;
  await env.DB.batch([
    env.DB.prepare("UPDATE ai_usage SET state = 'success', model = ?, usage_known = ?, input_tokens = ?, output_tokens = ?, estimated_microusd = ? WHERE request_id = ? AND state = 'reserved'").bind(result.model || settings.model, result.usage.usageKnown ? 1 : 0, result.usage.inputTokens, result.usage.outputTokens, micros, requestId),
    env.DB.prepare('UPDATE ai_daily_usage SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, estimated_microusd = estimated_microusd + ?, unknown_cost_requests = unknown_cost_requests + ? WHERE day = ?').bind(result.usage.inputTokens, result.usage.outputTokens, micros || 0, known ? 0 : 1, reservation.day),
  ]);
}
async function runChat(request, env, settings, body, asAdmin = false) {
  requireAvailable(env, settings);
  const message = text(body.message, 'Сообщение', 2000, true);
  const requestId = asAdmin ? id() : String(body.requestId || '');
  if (!UUID.test(requestId)) throw Object.assign(new Error('Некорректный идентификатор запроса.'), { status: 400 });
  const conv = asAdmin ? null : await conversation(env, body, settings);
  if (conv?.status === 'closed') throw error('conversation_closed', 409);
  const prior = await env.DB.prepare('SELECT state, conversation_id FROM ai_usage WHERE request_id = ?').bind(requestId).first();
  if (prior) {
    if (!conv || prior.conversation_id !== conv.id) throw error('request_in_progress', 409);
    const replay = await env.DB.prepare("SELECT content FROM ai_messages WHERE conversation_id = ? AND request_id = ? AND role = 'assistant' AND created_at >= ?").bind(conv.id, requestId, retentionCutoff(settings)).first();
    if (prior.state === 'success' && replay) return { success: true, reply: replay.content, duplicate: true };
    throw error('request_in_progress', 409);
  }
  await rate(env, `chat:${await clientHash(request, env)}`, settings.requestLimitPerMinute);
  if (conv) await rate(env, `conv:${conv.id}`, settings.requestLimitPerMinute);
  const lock = id();
  if (conv) {
    const locked = await env.DB.prepare("UPDATE ai_conversations SET lock_token = ?, lock_until = ? WHERE id = ? AND status != 'closed' AND (lock_until IS NULL OR lock_until < ?) RETURNING id").bind(lock, new Date(Date.now() + 60000).toISOString(), conv.id, nowIso()).first();
    if (!locked) throw error('request_in_progress', 409);
  }
  let reserved = false;
  try {
    const historyRows = conv ? await env.DB.prepare('SELECT role, content FROM ai_messages WHERE conversation_id = ? AND created_at >= ? ORDER BY id DESC LIMIT 8').bind(conv.id, retentionCutoff(settings)).all() : { results: [] };
    const history = (historyRows.results || []).reverse();
    while (history.reduce((sum, item) => sum + item.content.length, 0) > 12000) history.shift();
    history.push({ role: 'user', content: message });
    const system = await buildSystem(env, settings, message);
    const reservation = await reserve(env, settings, requestId, conv?.id || null, system, history); reserved = true;
    const result = settings.provider === 'gemini'
      ? await new GeminiModelRouter({ env, settings }).generateReply(system, history)
      : await generateReply(env, settings, system, history);
    if (conv) await env.DB.batch([
      env.DB.prepare("INSERT INTO ai_messages (conversation_id, request_id, role, content) VALUES (?, ?, 'user', ?)").bind(conv.id, requestId, message),
      env.DB.prepare("INSERT INTO ai_messages (conversation_id, request_id, role, content) VALUES (?, ?, 'assistant', ?)").bind(conv.id, requestId, result.reply),
      env.DB.prepare("UPDATE ai_conversations SET updated_at = ? WHERE id = ?").bind(nowIso(), conv.id),
    ]);
    await finishUsage(env, settings, requestId, reservation, result);
    return { success: true, reply: result.reply, usage: result.usage };
  } catch (cause) {
    if (reserved) await env.DB.batch([
      env.DB.prepare("UPDATE ai_usage SET state = 'failed' WHERE request_id = ? AND state = 'reserved'").bind(requestId),
      env.DB.prepare('UPDATE ai_daily_usage SET unknown_cost_requests = unknown_cost_requests + 1 WHERE day = ?').bind(nowIso().slice(0, 10)),
    ]);
    throw cause;
  } finally {
    if (conv) await env.DB.prepare('UPDATE ai_conversations SET lock_token = NULL, lock_until = NULL WHERE id = ? AND lock_token = ?').bind(conv.id, lock).run();
  }
}

export async function cleanupAiData(env) { await cleanupAi(env, await getSettings(env), true); }

export async function publicAiRoute(request, env, url) {
  if (!url.pathname.startsWith('/api/ai/')) return null;
  try {
    const settings = await getSettings(env);
    await cleanupAi(env, settings);
    const path = url.pathname.slice('/api/ai/'.length);
    if (path === 'status' && request.method === 'GET') { const connection = providerConnection(env, settings); return response({ success: true, enabled: settings.enabled, available: connection.configured, reason: connection.reason, retentionDays: settings.retentionDays, humanUrl: '#contact' }); }
    if (request.method !== 'POST') return response({ success: false, error: 'method_not_allowed' }, 405);
    if (!safeSameOrigin(request, url)) return response({ success: false, error: 'origin_rejected' }, 403);
    const body = await readJson(request, 12288);
    if (body.website !== undefined && (typeof body.website !== 'string' || body.website.trim())) throw Object.assign(new Error('Запрос отклонён.'), { status: 400 });
    if (path === 'conversations') {
      requireAvailable(env, settings);
      await rate(env, `create:${await clientHash(request, env)}`, 3);
      const conversationId = id(); const token = randomToken(); const locale = body.locale === 'uz' ? 'uz' : 'ru';
      await env.DB.prepare('INSERT INTO ai_conversations (id, token_hash, locale) VALUES (?, ?, ?)').bind(conversationId, await sha256(token), locale).run();
      return response({ success: true, conversationId, token }, 201);
    }
    if (path === 'chat') return response(await runChat(request, env, settings, body));
    if (path === 'handoff') {
      const conv = await conversation(env, body, settings);
      if (conv.status === 'closed') throw error('conversation_closed', 409);
      const updated = await env.DB.prepare("UPDATE ai_conversations SET status = 'handoff', updated_at = ? WHERE id = ? AND status != 'closed' RETURNING id").bind(nowIso(), conv.id).first();
      if (!updated) throw error('conversation_closed', 409);
      return response({ success: true, status: 'handoff', humanUrl: '#contact', message: 'Обращение отмечено для передачи человеку. Чтобы получить ответ, оставьте контакт через форму сайта.' });
    }
    if (path === 'lead-draft') {
      const conv = await conversation(env, body, settings);
      if (conv.status === 'closed') throw error('conversation_closed', 409);
      await rate(env, `lead:${await clientHash(request, env)}`, 3);
      await rate(env, `draft:${conv.id}`, 3);
      let lead; try { lead = validateLead({ ...body, plan: '' }); } catch (cause) { cause.status = 400; throw cause; }
      const draftId = id(); const draftToken = randomToken(); const expiresAt = new Date(Date.now() + 600000).toISOString();
      await env.DB.prepare('INSERT INTO ai_lead_drafts (id, conversation_id, token_hash, payload_json, expires_at) VALUES (?, ?, ?, ?, ?)').bind(draftId, conv.id, await sha256(draftToken), JSON.stringify(lead), expiresAt).run();
      return response({ success: true, draftId, draftToken, summary: lead, expiresAt }, 201);
    }
    if (path === 'lead-confirm') {
      if (body.confirmed !== true) throw error('explicit_confirmation_required', 400);
      const conv = await conversation(env, body, settings);
      if (conv.status === 'closed') throw error('conversation_closed', 409);
      if (!UUID.test(String(body.draftId || '')) || !TOKEN.test(String(body.draftToken || ''))) throw error('draft_expired', 400);
      const draft = await env.DB.prepare('SELECT * FROM ai_lead_drafts WHERE id = ? AND conversation_id = ?').bind(body.draftId, conv.id).first();
      if (!draft || draft.expires_at < nowIso() || !constantEqual(draft.token_hash, await sha256(body.draftToken))) throw error('draft_expired', 400);
      const result = await persistLead(env, validateLead(JSON.parse(draft.payload_json)), { source: 'ai_support', idempotencyKey: draft.id });
      await env.DB.prepare("UPDATE ai_lead_drafts SET state = 'confirmed', lead_id = ? WHERE id = ?").bind(result.id, draft.id).run();
      await env.DB.prepare("UPDATE ai_conversations SET status = 'handoff', updated_at = ? WHERE id = ? AND status != 'closed'").bind(nowIso(), conv.id).run();
      return response(result, result.duplicate ? 200 : 201);
    }
    return response({ success: false, error: 'not_found' }, 404);
  } catch (cause) { return fail(cause); }
}

function freshVerification(session) {
  const verifiedAt = session.auth_method === 'password' ? session.password_verified_at : session.auth_method === 'telegram' ? session.mfa_verified_at : null;
  const age = Date.now() - Date.parse(verifiedAt);
  return Number.isFinite(age) && age >= 0 && age < 300000;
}
export async function adminAiRoute(request, env, url, session) {
  if (!url.pathname.startsWith('/api/admin/ai-support')) return null;
  try {
    const settings = await getSettings(env);
    await cleanupAi(env, settings);
    const parts = url.pathname.slice('/api/admin/ai-support'.length).split('/').filter(Boolean);
    const resource = parts[0] || 'overview';
    if (resource === 'settings') {
      if (request.method === 'GET') return response({ success: true, settings, connection: providerConnection(env, settings) });
      if (request.method === 'PUT') {
        const patch = await readJson(request, 4096);
        if ((patch.provider && patch.provider !== settings.provider || patch.model !== undefined && patch.model !== settings.model) && !freshVerification(session)) throw error('reauthentication_required', 403);
        let next; try { next = validateSettings(settings, patch); } catch (cause) { cause.status ||= 400; throw cause; }
        await env.DB.prepare("UPDATE ai_settings SET settings_json = ?, updated_at = ? WHERE id = 1").bind(JSON.stringify(next), nowIso()).run();
        await audit(env, session.admin_id, 'ai.settings_updated', 'ai_settings', '1');
        await cleanupAi(env, next, true);
        return response({ success: true, settings: next, connection: providerConnection(env, next) });
      }
    }
    if (resource === 'models') {
      if (parts[1] === 'check' && request.method === 'POST') {
        if (!env.GEMINI_API_KEY) throw error('provider_not_configured', 503);
        const result = await checkGeminiConnection(env.GEMINI_API_KEY);
        for (const item of result.models) {
          const code = item.available ? null : 'model_not_listed';
          await env.DB.prepare(`INSERT INTO ai_model_health (model,available,last_check_at,last_error_code,last_error_message,last_error_at,cooldown_until,success_count,failure_count,last_used_at)
            VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?, NULL) ON CONFLICT(model) DO UPDATE SET available=excluded.available,last_check_at=excluded.last_check_at,last_error_code=excluded.last_error_code,last_error_message=excluded.last_error_message,last_error_at=excluded.last_error_at,cooldown_until=NULL,failure_count=ai_model_health.failure_count+excluded.failure_count`)
            .bind(item.id, item.available ? 1 : 0, result.checkedAt, code, code, code ? result.checkedAt : null, code ? 1 : 0).run();
        }
        return response({ success: true, ...result, quota: null, quotaMessage: 'Gemini API не предоставляет здесь точное значение оставшейся квоты.' });
      }
      if (request.method === 'GET') {
        const [health, usage] = await Promise.all([
          env.DB.prepare('SELECT * FROM ai_model_health').all(),
          env.DB.prepare("SELECT model,COUNT(*) AS requests,SUM(CASE WHEN usage_known=1 THEN input_tokens+output_tokens ELSE 0 END) AS tokens,SUM(CASE WHEN usage_known=0 THEN 1 ELSE 0 END) AS unknown_token_requests FROM ai_usage WHERE provider='gemini' AND state='success' GROUP BY model").all(),
        ]);
        const healthById = new Map((health.results || []).map((item) => [item.model, item]));
        const usageById = new Map((usage.results || []).map((item) => [item.model, item]));
        return response({ success: true, settings: { model: settings.model, provider: settings.provider, enabled: settings.enabled, order: settings.geminiModelOrder, fallbackEnabled: settings.geminiFallbackEnabled, availability: settings.geminiModelAvailability }, models: GEMINI_MODELS.map((model) => ({ id: model, ...(healthById.get(model) || {}), requests: Number(usageById.get(model)?.requests || 0), tokens: Number(usageById.get(model)?.tokens || 0), unknownTokenRequests: Number(usageById.get(model)?.unknown_token_requests || 0) })), connectionConfigured: Boolean(env.GEMINI_API_KEY), quota: null });
      }
      if (request.method === 'PUT') {
        const patch = await readJson(request, 4096);
        if (Object.keys(patch).some((key) => !['primaryModel', 'order', 'fallbackEnabled', 'availability'].includes(key))) throw Object.assign(new Error('Неизвестная настройка моделей.'), { status: 400 });
        const nextPatch = {};
        if (Object.hasOwn(patch, 'primaryModel')) {
          if (!GEMINI_MODELS.includes(patch.primaryModel)) throw Object.assign(new Error('Неизвестная основная модель Gemini.'), { status: 400 });
          nextPatch.model = patch.primaryModel;
        }
        if (Object.hasOwn(patch, 'order')) nextPatch.geminiModelOrder = patch.order;
        if (Object.hasOwn(patch, 'fallbackEnabled')) nextPatch.geminiFallbackEnabled = patch.fallbackEnabled;
        if (Object.hasOwn(patch, 'availability')) nextPatch.geminiModelAvailability = patch.availability;
        if (!freshVerification(session)) throw error('reauthentication_required', 403);
        const next = validateSettings(settings, nextPatch);
        await env.DB.prepare('UPDATE ai_settings SET settings_json = ?, updated_at = ? WHERE id = 1').bind(JSON.stringify(next), nowIso()).run();
        await audit(env, session.admin_id, 'ai.gemini_models_updated', 'ai_settings', '1');
        return response({ success: true, settings: { model: next.model, order: next.geminiModelOrder, fallbackEnabled: next.geminiFallbackEnabled, availability: next.geminiModelAvailability } });
      }
    }
    if (resource === 'overview' && request.method === 'GET') {
      const [convs, msgs, leads, usage, today] = await Promise.all([
        env.DB.prepare('SELECT COUNT(*) AS count FROM ai_conversations').first(),
        env.DB.prepare('SELECT COUNT(*) AS count FROM ai_messages').first(),
        env.DB.prepare("SELECT COUNT(*) AS count FROM leads WHERE source = 'ai_support'").first(),
        env.DB.prepare('SELECT SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens, SUM(estimated_microusd) AS micros, SUM(unknown_cost_requests) AS unknown FROM ai_daily_usage').first(),
        env.DB.prepare('SELECT * FROM ai_daily_usage WHERE day = ?').bind(nowIso().slice(0, 10)).first(),
      ]);
      const costKnown = Number(usage?.unknown || 0) === 0 && settings.inputUsdPerMillion !== null && settings.outputUsdPerMillion !== null;
      return response({ success: true, conversations: Number(convs?.count || 0), messages: Number(msgs?.count || 0), leads: Number(leads?.count || 0), inputTokens: Number(usage?.input_tokens || 0), outputTokens: Number(usage?.output_tokens || 0), totalTokens: Number(usage?.input_tokens || 0) + Number(usage?.output_tokens || 0), estimatedCostUsd: costKnown ? Number(usage?.micros || 0) / 1000000 : null, costKnown, usage: { day: nowIso().slice(0, 10), requests: Number(today?.requests || 0), reservedTokens: Number(today?.reserved_tokens || 0), reservedUsd: Number(today?.reserved_microusd || 0) / 1000000 }, settings });
    }
    if (resource === 'test' && request.method === 'POST') return response(await runChat(request, env, settings, await readJson(request, 4096), true));
    if (resource === 'conversations') {
      const conversationId = parts[1];
      const cutoff = retentionCutoff(settings);
      if (!conversationId && request.method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 100); const status = url.searchParams.get('status') || 'all';
        if (!['all', 'active', 'handoff', 'closed'].includes(status)) throw Object.assign(new Error('Некорректный статус.'), { status: 400 });
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 30, 1), 100); const offset = Math.min(Math.max(Number(url.searchParams.get('offset')) || 0, 0), 100000);
        const where = ["c.created_at >= ?", "c.updated_at >= ?", "(? = 'all' OR c.status = ?)", "(? = '' OR c.id LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM ai_messages m WHERE m.conversation_id = c.id AND m.created_at >= ? AND m.content LIKE ? ESCAPE '\\'))"].join(' AND ');
        const values = [cutoff, cutoff, status, status, q, `%${escapedLike(q)}%`, cutoff, `%${escapedLike(q)}%`];
        const rows = await env.DB.prepare(`SELECT c.id, c.status, c.locale, c.created_at, c.updated_at, (SELECT COUNT(*) FROM ai_messages WHERE conversation_id = c.id AND created_at >= ?) AS message_count, (SELECT substr(content,1,160) FROM ai_messages WHERE conversation_id = c.id AND created_at >= ? ORDER BY id DESC LIMIT 1) AS preview FROM ai_conversations c WHERE ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`).bind(cutoff, cutoff, ...values, limit, offset).all();
        const total = await env.DB.prepare(`SELECT COUNT(*) AS count FROM ai_conversations c WHERE ${where}`).bind(...values).first();
        return response({ success: true, items: rows.results || [], total: Number(total?.count || 0) });
      }
      if (conversationId && UUID.test(conversationId)) {
        if (request.method === 'GET') {
          const conv = await env.DB.prepare('SELECT id, locale, status, created_at, updated_at FROM ai_conversations WHERE id = ? AND created_at >= ? AND updated_at >= ?').bind(conversationId, cutoff, cutoff).first();
          if (!conv) return response({ error: 'not_found' }, 404);
          const rows = await env.DB.prepare('SELECT role, content, created_at FROM ai_messages WHERE conversation_id = ? AND created_at >= ? ORDER BY id LIMIT 500').bind(conversationId, cutoff).all();
          return response({ success: true, conversation: conv, messages: rows.results || [] });
        }
        const payload = await readJson(request, 2048);
        if (request.method === 'DELETE') {
          if (payload.confirmId !== conversationId) throw error('explicit_confirmation_required', 400);
          await env.DB.prepare('DELETE FROM ai_conversations WHERE id = ?').bind(conversationId).run();
          await audit(env, session.admin_id, 'ai.conversation_deleted', 'ai_conversation', conversationId);
          return response({ success: true });
        }
        if (request.method === 'PATCH') {
          if (!['active', 'handoff', 'closed'].includes(payload.status)) throw Object.assign(new Error('Некорректный статус.'), { status: 400 });
          await env.DB.prepare('UPDATE ai_conversations SET status = ?, updated_at = ? WHERE id = ?').bind(payload.status, nowIso(), conversationId).run();
          await audit(env, session.admin_id, 'ai.conversation_status', 'ai_conversation', conversationId);
          return response({ success: true });
        }
      }
    }
    if (resource === 'knowledge') {
      if (parts[1] === 'preview' && request.method === 'GET') return response({ success: true, items: await knowledgeRecords(env, (url.searchParams.get('q') || '').slice(0, 1000)) });
      if (request.method === 'GET') { const rows = await env.DB.prepare('SELECT * FROM ai_knowledge ORDER BY category, title').all(); return response({ success: true, items: (rows.results || []).map((item) => ({ ...item, enabled: Boolean(item.enabled) })) }); }
      const payload = await readJson(request, 12288);
      if (request.method === 'DELETE' && UUID.test(parts[1] || '') || request.method === 'DELETE' && /^[-a-z0-9]{1,80}$/.test(parts[1] || '')) {
        if (payload.confirmId !== parts[1]) throw error('explicit_confirmation_required', 400);
        await env.DB.prepare('DELETE FROM ai_knowledge WHERE id = ?').bind(parts[1]).run();
        await audit(env, session.admin_id, 'ai.knowledge_deleted', 'ai_knowledge', parts[1]);
        return response({ success: true });
      }
      if (['POST', 'PUT'].includes(request.method)) {
        const key = request.method === 'POST' ? id() : parts[1];
        if (!/^[-a-z0-9]{1,80}$/.test(key || '')) throw Object.assign(new Error('Некорректный идентификатор.'), { status: 400 });
        const title = text(payload.title, 'Заголовок', 150, true); const body = text(payload.body, 'Знание', 6000, true); const category = text(payload.category || 'faq', 'Категория', 40, true);
        if (typeof payload.enabled !== 'boolean') throw Object.assign(new Error('Укажите состояние записи.'), { status: 400 });
        await env.DB.prepare('INSERT INTO ai_knowledge (id,title,body,category,enabled,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body,category=excluded.category,enabled=excluded.enabled,updated_at=excluded.updated_at').bind(key, title, body, category, payload.enabled ? 1 : 0, nowIso()).run();
        await audit(env, session.admin_id, 'ai.knowledge_saved', 'ai_knowledge', key);
        return response({ success: true, id: key }, request.method === 'POST' ? 201 : 200);
      }
    }
    return response({ error: 'not_found' }, 404);
  } catch (cause) { return fail(cause); }
}

