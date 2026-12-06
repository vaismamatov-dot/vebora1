import { text } from '../admin/common.js';
import { GEMINI_MODELS } from './gemini-models.js';

export const DEFAULT_SETTINGS = Object.freeze({ enabled: false, provider: 'openai', model: '', behavior: 'Дружелюбно, кратко и профессионально. Помоги выбрать формат сайта и предложи обсудить задачу.', maxOutputTokens: 512, requestLimitPerMinute: 6, dailyRequestLimit: 100, dailyTokenLimit: 300000, dailyBudgetUsd: 0, inputUsdPerMillion: null, outputUsdPerMillion: null, retentionDays: 30, geminiFallbackEnabled: true, geminiModelOrder: GEMINI_MODELS, geminiModelAvailability: Object.freeze({ 'gemini-3.8-flash': true, 'gemini-3.6-flash': true, 'gemini-3.5-flash': true }) });
const numericLimits = { maxOutputTokens: [128, 2048], requestLimitPerMinute: [1, 30], dailyRequestLimit: [1, 10000], dailyTokenLimit: [1000, 10000000], retentionDays: [1, 90], dailyBudgetUsd: [0, 1000], inputUsdPerMillion: [0, 1000], outputUsdPerMillion: [0, 1000] };
export function validateSettings(current, patch) {
  const next = { ...current };
  for (const key of Object.keys(patch)) {
    if (!Object.hasOwn(DEFAULT_SETTINGS, key)) throw Object.assign(new Error('Неизвестная настройка AI.'), { status: 400 });
    const value = patch[key];
    if (key === 'enabled') { if (typeof value !== 'boolean') throw new Error('enabled должен быть boolean.'); next[key] = value; }
    else if (key === 'geminiFallbackEnabled') { if (typeof value !== 'boolean') throw new Error('geminiFallbackEnabled должен быть boolean.'); next[key] = value; }
    else if (key === 'geminiModelOrder') {
      if (!Array.isArray(value) || value.length !== GEMINI_MODELS.length || new Set(value).size !== GEMINI_MODELS.length || value.some((model) => !GEMINI_MODELS.includes(model))) throw new Error('Укажите порядок всех трёх моделей Gemini.');
      next[key] = [...value];
    }
    else if (key === 'geminiModelAvailability') {
      if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some((model) => !GEMINI_MODELS.includes(model)) || GEMINI_MODELS.some((model) => typeof value[model] !== 'boolean')) throw new Error('Укажите доступность каждой модели Gemini.');
      next[key] = { ...value };
    }
    else if (key === 'provider') { if (!['openai', 'gemini', 'compatible'].includes(value)) throw new Error('Неизвестный AI-провайдер.'); next[key] = value; }
    else if (key === 'model') { next[key] = text(value, 'Модель', 120); if (next[key] && !/^[A-Za-z0-9._:/-]+$/.test(next[key])) throw new Error('Некорректный идентификатор модели.'); }
    else if (key === 'behavior') next[key] = text(value, 'Стиль ответа', 1000);
    else {
      if (value === null && ['inputUsdPerMillion', 'outputUsdPerMillion'].includes(key)) { next[key] = null; continue; }
      const [min, max] = numericLimits[key];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max || (!key.includes('Usd') && !Number.isInteger(value))) throw new Error(`Некорректное значение ${key}.`);
      next[key] = value;
    }
  }
  if (next.enabled && !next.model) throw new Error('Укажите точный идентификатор модели до включения AI.');
  if (next.dailyBudgetUsd > 0 && (next.inputUsdPerMillion === null || next.outputUsdPerMillion === null)) throw new Error('Для денежного бюджета нужны подтверждённые ставки входных и выходных токенов.');
  return next;
}
export async function getSettings(env) {
  const row = await env.DB.prepare('SELECT settings_json FROM ai_settings WHERE id = 1').first();
  return { ...DEFAULT_SETTINGS, ...JSON.parse(row?.settings_json || '{}') };
}
export function providerConnection(env, settings) {
  const secretName = ({ openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', compatible: 'AI_COMPATIBLE_API_KEY' })[settings.provider];
  let reason = !settings.enabled ? 'ai_disabled' : !settings.model ? 'model_not_configured' : !env[secretName] ? 'provider_not_configured' : '';
  if (settings.provider === 'compatible' && !env.AI_COMPATIBLE_BASE_URL) reason ||= 'endpoint_not_configured';
  if (settings.dailyBudgetUsd > 0 && (settings.inputUsdPerMillion === null || settings.outputUsdPerMillion === null)) reason ||= 'pricing_required';
  return { configured: !reason, reason, secretName };
}
