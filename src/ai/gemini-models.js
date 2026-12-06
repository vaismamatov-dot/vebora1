export const GEMINI_MODELS = Object.freeze(['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash']);
// Short customer-support answers do not need the models' default medium reasoning.
// 3.8 supports LOW; the older Flash models also support MINIMAL.
export const GEMINI_THINKING_LEVELS = Object.freeze({
  'gemini-3.8-flash': 'LOW',
  'gemini-3.6-flash': 'MINIMAL',
  'gemini-3.5-flash': 'MINIMAL',
});
