import { DEFAULT_SETTINGS } from './settings.js';
import { readBoundedText } from '../admin/common.js';
import { GEMINI_THINKING_LEVELS } from './gemini-models.js';

function failure(code, status = 502) { return Object.assign(new Error(code), { status, code }); }
function retryAfterMs(value, details = []) {
  if (value) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 86400000);
    const date = Date.parse(value);
    if (Number.isFinite(date)) return Math.min(Math.max(0, date - Date.now()), 86400000);
  }
  for (const detail of details) {
    if (!String(detail['@type'] || '').includes('RetryInfo')) continue;
    const match = String(detail.retryDelay || '').match(/^(\d+(?:\.\d+)?)s$/);
    if (match) return Math.min(Number(match[1]) * 1000, 86400000);
  }
  return undefined;
}
function compatibleEndpoint(env) {
  let url;
  try { url = new URL(env.AI_COMPATIBLE_BASE_URL); } catch { throw failure('endpoint_not_configured', 503); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.port && url.port !== '443') || !host.includes('.') || /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || /\.(local|internal|test|invalid)$/.test(host)) throw failure('endpoint_not_allowed', 503);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/chat/completions`;
  return url.href;
}
function tokenNumber(value) { return Number.isSafeInteger(value) && value >= 0 && value <= 10000000 ? value : 0; }
function scrubSecrets(value, env) {
  let result = value;
  for (const key of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'AI_COMPATIBLE_API_KEY', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_WEBHOOK_SECRET', 'ADMIN_PASSWORD_HASH']) {
    if (typeof env[key] === 'string' && env[key].length >= 8) result = result.split(env[key]).join('[скрыто]');
  }
  return result;
}
export async function generateReply(env, settings = DEFAULT_SETTINGS, system, messages) {
  let endpoint;
  let headers;
  let body;
  if (settings.provider === 'openai') {
    endpoint = 'https://api.openai.com/v1/responses';
    headers = { Authorization: `Bearer ${env.OPENAI_API_KEY}` };
    body = { model: settings.model, instructions: system, input: messages.map(({ role, content }) => ({ role, content })), max_output_tokens: settings.maxOutputTokens, store: false };
  } else if (settings.provider === 'gemini') {
    endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(settings.model.replace(/^models\//, ''))}:generateContent`;
    headers = { 'x-goog-api-key': env.GEMINI_API_KEY };
    const thinkingLevel = GEMINI_THINKING_LEVELS[settings.model.replace(/^models\//, '')];
    body = { systemInstruction: { parts: [{ text: system }] }, contents: messages.map(({ role, content }) => ({ role: role === 'assistant' ? 'model' : 'user', parts: [{ text: content }] })), generationConfig: { maxOutputTokens: settings.maxOutputTokens, ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}) } };
  } else if (settings.provider === 'compatible') {
    endpoint = compatibleEndpoint(env);
    headers = { Authorization: `Bearer ${env.AI_COMPATIBLE_API_KEY}` };
    body = { model: settings.model, messages: [{ role: 'system', content: system }, ...messages.map(({ role, content }) => ({ role, content }))], max_tokens: settings.maxOutputTokens, stream: false };
  } else throw failure('provider_not_configured', 503);
  let response;
  try {
    response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000), redirect: 'manual' });
  } catch (error) { throw failure(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'provider_timeout' : 'provider_unavailable'); }
  // Workers supports manual/follow only. Reject redirects without forwarding API credentials.
  if (response.status >= 300 && response.status < 400) throw failure('provider_response_invalid');
  if (!response.ok) {
    let payload = {};
    if (settings.provider === 'gemini') {
      try { payload = JSON.parse(await readBoundedText(response, 32768)); } catch {}
    }
    const status = response.status;
    const upstreamErrorStatus = String(payload.error?.status || '').toUpperCase();
    const code = status === 429 || upstreamErrorStatus === 'RESOURCE_EXHAUSTED' || upstreamErrorStatus === 'QUOTA_EXCEEDED' ? 'provider_rate_limited' : status === 401 || status === 403 ? 'provider_auth_failed' : status === 400 ? 'provider_response_invalid' : status === 503 ? 'provider_unavailable' : 'provider_unavailable';
    const cause = failure(code, status === 503 ? 503 : 502);
    if (settings.provider === 'gemini') {
      cause.upstreamStatus = status;
      cause.upstreamCode = String(payload.error?.status || '');
      cause.upstreamMessage = String(payload.error?.message || '').slice(0, 500);
      cause.details = Array.isArray(payload.error?.details) ? payload.error.details.slice(0, 8) : [];
      cause.retryAfterMs = retryAfterMs(response.headers.get('Retry-After'), cause.details);
      if (status === 429 || cause.upstreamCode === 'RESOURCE_EXHAUSTED') {
        const violations = cause.details.filter((item) => String(item['@type'] || '').includes('QuotaFailure')).flatMap((item) => item.violations || []);
        if (violations.length) {
          const currentModel = String(settings.model || '').replace(/^models\//, '');
          const isModelScoped = (item) => {
            const model = String(item.quotaDimensions?.model || '').replace(/^models\//, '');
            const label = `${item.quotaMetric || ''} ${item.quotaId || ''}`.toLowerCase();
            return model === currentModel || label.includes('permodel') || label.includes('per_model');
          };
          cause.quotaScope = violations.every(isModelScoped) ? 'model_quota' : 'project_quota';
        } else cause.quotaScope = 'quota_scope_unknown';
      }
    }
    throw cause;
  }
  if (Number(response.headers.get('Content-Length') || 0) > 524288) throw failure('provider_response_invalid');
  let result;
  try {
    const raw = await readBoundedText(response, 524288);
    result = JSON.parse(raw);
  } catch { throw failure('provider_response_invalid'); }
  let reply; let inputTokens; let outputTokens; let usageKnown;
  if (settings.provider === 'openai') {
    reply = (result.output || []).flatMap((item) => item.type === 'message' ? (item.content || []).filter((x) => x.type === 'output_text').map((x) => x.text) : []).join('\n');
    inputTokens = tokenNumber(result.usage?.input_tokens); outputTokens = tokenNumber(result.usage?.output_tokens); usageKnown = Boolean(result.usage);
  } else if (settings.provider === 'gemini') {
    reply = (result.candidates?.[0]?.content?.parts || []).filter((x) => !x.thought && typeof x.text === 'string').map((x) => x.text).join('\n');
    inputTokens = tokenNumber(result.usageMetadata?.promptTokenCount); outputTokens = tokenNumber((result.usageMetadata?.candidatesTokenCount || 0) + (result.usageMetadata?.thoughtsTokenCount || 0)); usageKnown = Boolean(result.usageMetadata);
  } else {
    reply = result.choices?.[0]?.message?.content;
    inputTokens = tokenNumber(result.usage?.prompt_tokens); outputTokens = tokenNumber(result.usage?.completion_tokens); usageKnown = Boolean(result.usage);
  }
  if (typeof reply !== 'string' || !reply.trim() || reply.length > 20000) throw failure('provider_response_invalid');
  return { reply: scrubSecrets(reply.trim(), env), usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, usageKnown } };
}
