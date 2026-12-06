import { generateReply } from './providers.js';
import { GEMINI_MODELS } from './gemini-models.js';

export { GEMINI_MODELS } from './gemini-models.js';
const CATALOG_TTL_MS = 5 * 60_000;
let catalogCache = null;

function error(code, status = 503, extra = {}) { return Object.assign(new Error(code), { code, status, ...extra }); }

export function modelCandidates(settings) {
  const order = Array.isArray(settings.geminiModelOrder) ? settings.geminiModelOrder : GEMINI_MODELS;
  const primary = GEMINI_MODELS.includes(settings.model) ? settings.model : order[0];
  const enabled = settings.geminiModelAvailability || {};
  if (!settings.geminiFallbackEnabled) return primary && enabled[primary] !== false ? [primary] : [];
  return [primary, ...order].filter((model, index, all) => GEMINI_MODELS.includes(model) && enabled[model] !== false && all.indexOf(model) === index);
}

function retryDelay(header, details = []) {
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 24 * 60 * 60_000);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.min(Math.max(0, date - Date.now()), 24 * 60 * 60_000);
  }
  for (const item of details) {
    if (!String(item['@type'] || '').includes('RetryInfo')) continue;
    const value = String(item.retryDelay || '');
    const match = value.match(/^(\d+(?:\.\d+)?)s$/);
    if (match) return Math.min(Number(match[1]) * 1000, 24 * 60 * 60_000);
  }
  return 60_000;
}

function classifyQuota(payload, attemptedModel) {
  const status = String(payload?.error?.status || '').toUpperCase();
  const details = Array.isArray(payload?.error?.details) ? payload.error.details : [];
  const violations = details.filter((item) => String(item['@type'] || '').includes('QuotaFailure')).flatMap((item) => item.violations || []);
  if (violations.length) {
    const modelScoped = (item) => {
      const model = String(item.quotaDimensions?.model || '').replace(/^models\//, '');
      const metric = String(item.quotaMetric || '').toLowerCase();
      const quotaId = String(item.quotaId || '').toLowerCase();
      return model === attemptedModel || (metric + ' ' + quotaId).includes('permodel') || (metric + ' ' + quotaId).includes('per_model');
    };
    return violations.every(modelScoped) ? 'model_quota' : 'project_quota';
  }
  if (status === 'RESOURCE_EXHAUSTED' || status === 'QUOTA_EXCEEDED') return 'quota_scope_unknown';
  return 'other';
}

async function loadCatalog(apiKey, force = false) {
  if (!force && catalogCache && catalogCache.apiKey === apiKey && catalogCache.expiresAt > Date.now()) return catalogCache.models;
  const rawModels = []; let pageToken = '';
  for (let page = 0; page < 10; page++) {
    const url = new URL('https://generativelanguage.googleapis.com/v1beta/models');
    url.searchParams.set('pageSize', '1000');
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    let response;
    try {
      response = await fetch(url.href, { headers: { 'x-goog-api-key': apiKey }, signal: AbortSignal.timeout(10000), redirect: 'manual' });
    } catch { throw error('provider_unavailable'); }
    if (response.status >= 300 && response.status < 400) throw error('provider_response_invalid');
    let payload = {};
    try { payload = await response.json(); } catch {}
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw error('provider_auth_failed', 503);
      if (response.status === 429) throw error('provider_rate_limited', 503, { retryAfterMs: retryDelay(response.headers.get('Retry-After'), payload.error?.details), quotaScope: classifyQuota(payload) });
      throw error(response.status === 503 ? 'provider_unavailable' : 'provider_response_invalid', 503);
    }
    rawModels.push(...(Array.isArray(payload.models) ? payload.models : []));
    pageToken = typeof payload.nextPageToken === 'string' && payload.nextPageToken.length <= 2048 ? payload.nextPageToken : '';
    if (!pageToken) break;
  }
  if (pageToken) throw error('provider_response_invalid', 503);
  const models = new Map(rawModels.filter((item) => (item.supportedGenerationMethods || []).includes('generateContent')).map((item) => {
    const id = String(item.name || '').replace(/^models\//, '');
    return [id, String(item.baseModelId || id).replace(/^models\//, '')];
  }));
  catalogCache = { apiKey, models, expiresAt: Date.now() + CATALOG_TTL_MS };
  return models;
}

export async function checkGeminiConnection(apiKey) {
  catalogCache = null;
  const models = await loadCatalog(apiKey, true);
  return { connected: true, models: GEMINI_MODELS.map((id) => ({ id, available: models.has(id), canonicalModel: models.get(id) || null })), checkedAt: new Date().toISOString() };
}

export function clearGeminiCatalogCache() { catalogCache = null; }

async function recordHealth(db, model, values) {
  if (!db) return;
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO ai_model_health (model,available,last_check_at,last_error_code,last_error_message,last_error_at,cooldown_until,success_count,failure_count,last_used_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(model) DO UPDATE SET
    available=excluded.available,last_check_at=excluded.last_check_at,last_error_code=excluded.last_error_code,
    last_error_message=excluded.last_error_message,
    last_error_at=excluded.last_error_at,cooldown_until=excluded.cooldown_until,
    success_count=ai_model_health.success_count+excluded.success_count,
    failure_count=ai_model_health.failure_count+excluded.failure_count,
    last_used_at=COALESCE(excluded.last_used_at,ai_model_health.last_used_at)`)
    .bind(model, values.available == null ? null : values.available ? 1 : 0, now, values.code || null,
      values.message ? String(values.message).slice(0, 300) : null, values.code ? now : null, values.cooldownUntil || null,
      values.success ? 1 : 0, values.failure ? 1 : 0, values.used ? now : null).run();
}

export class GeminiModelRouter {
  constructor({ env, settings, db = env.DB, generate = generateReply }) { this.env = env; this.settings = settings; this.db = db; this.generate = generate; }

  async generateReply(system, messages) {
    const candidates = modelCandidates(this.settings);
    if (!candidates.length) throw error('gemini_unavailable');
    if (!this.env.GEMINI_API_KEY) throw error('provider_not_configured');
    // Use the official models.list endpoint (cached per isolate) before routing.
    let catalog;
    try { catalog = await loadCatalog(this.env.GEMINI_API_KEY); }
    catch (cause) {
      if (cause.code === 'provider_rate_limited') throw error('gemini_project_quota');
      if (cause.code === 'provider_unavailable') throw error('gemini_unavailable');
      throw cause;
    }
    const listed = []; const canonicalModels = new Set();
    for (const model of candidates) {
      if (catalog.has(model)) {
        const canonical = catalog.get(model);
        if (!canonicalModels.has(canonical)) { listed.push(model); canonicalModels.add(canonical); }
        else await recordHealth(this.db, model, { available: true, code: 'shared_model_alias', message: `Uses the same underlying model as ${canonical}` });
      }
      else await recordHealth(this.db, model, { available: false, code: 'model_not_listed', failure: true });
    }
    if (!listed.length) throw error('gemini_unavailable');
    const now = Date.now();
    const healthRows = await this.db.prepare('SELECT model,cooldown_until FROM ai_model_health').all();
    const cooling = new Map((healthRows.results || []).map((row) => [row.model, Date.parse(row.cooldown_until || '')]).filter(([, until]) => Number.isFinite(until) && until > now));
    const available = listed.filter((model) => !cooling.has(model));
    if (!available.length) throw error('gemini_unavailable');
    let lastError;
    for (const model of available.slice(0, GEMINI_MODELS.length)) {
      try {
        const result = await this.generate(this.env, { ...this.settings, model }, system, messages);
        await recordHealth(this.db, model, { available: true, success: true, used: true });
        return { ...result, model };
      } catch (cause) {
        lastError = cause;
        if (cause.upstreamStatus === 404) {
          await recordHealth(this.db, model, { available: false, code: 'model_not_found', message: cause.upstreamMessage, failure: true });
          if (this.settings.geminiFallbackEnabled) continue;
          throw cause;
        }
        const retryable = cause.upstreamStatus === 503 || cause.status === 503 || cause.code === 'provider_timeout' || (cause.code === 'provider_unavailable' && cause.upstreamStatus == null);
        if (cause.code === 'provider_auth_failed' || cause.code === 'provider_response_invalid' || cause.status === 400) throw cause;
        if (cause.upstreamStatus === 429 || cause.status === 429 || cause.code === 'provider_rate_limited') {
          const scope = cause.quotaScope || 'quota_scope_unknown';
          const modelQuota = scope === 'model_quota';
          const until = new Date(Date.now() + Math.max(cause.retryAfterMs || 60_000, 1_000)).toISOString();
          await recordHealth(this.db, model, { available: true, code: scope, message: cause.upstreamMessage, cooldownUntil: until, failure: true });
          if (!modelQuota) throw error(scope === 'project_quota' ? 'gemini_project_quota' : 'provider_rate_limited', 503, { retryAfterMs: cause.retryAfterMs });
          if (!this.settings.geminiFallbackEnabled) throw cause;
          continue;
        }
        if (!retryable) throw cause;
        await recordHealth(this.db, model, { available: true, code: cause.code || 'provider_unavailable', message: cause.upstreamMessage || cause.message, cooldownUntil: new Date(Date.now() + Math.max(cause.retryAfterMs || 30_000, 1_000)).toISOString(), failure: true });
        if (!this.settings.geminiFallbackEnabled) throw cause;
      }
    }
    if (lastError && lastError.code === 'provider_auth_failed') throw lastError;
    throw error('gemini_unavailable');
  }
}
