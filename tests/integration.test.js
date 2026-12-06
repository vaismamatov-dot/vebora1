import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTestDb } from './helpers/d1.js';
import { persistLead, validateLead } from '../src/leads.js';
import { saveContent, publishContent } from '../src/admin/cms.js';
import worker from '../src/worker.js';

test('public form and AI share validated, idempotent D1 persistence; Telegram failure preserves the lead', async (t) => {
  const DB = createTestDb(); t.after(() => DB.close());
  const previousFetch = globalThis.fetch; let notifications = 0;
  globalThis.fetch = async () => { notifications++; return Response.json({ ok: false }, { status: 503 }); };
  t.after(() => { globalThis.fetch = previousFetch; });
  const lead = validateLead({ name: 'Проверка', task: 'Нужен сайт для кофейни', siteType: 'Лендинг', contact: '@veboratest' });
  const env = { DB, TELEGRAM_BOT_TOKEN: 'test-only-bot', TELEGRAM_CHAT_ID: '12345' };
  const key = crypto.randomUUID();
  const first = await persistLead(env, lead, { source: 'ai_support', idempotencyKey: key });
  const second = await persistLead(env, lead, { source: 'ai_support', idempotencyKey: key });
  assert.equal(first.saved, true); assert.equal(first.notificationStatus, 'failed');
  assert.equal(second.id, first.id); assert.equal(second.duplicate, true);
  assert.equal(notifications, 1);
  const saved = await DB.prepare('SELECT source, updated_at FROM leads WHERE id = ?').bind(first.id).first();
  assert.equal(saved.source, 'ai_support'); assert.ok(saved.updated_at > '2026-01-01');
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM leads').first()).n, 1);
});

test('CMS can save and publish existing split hero heading without accepting arbitrary HTML fields', async (t) => {
  const DB = createTestDb(); t.after(() => DB.close());
  const value = { titleLead: 'Ваш бизнес.', titleAccent: 'В цифровом мире.' };
  assert.equal((await saveContent({ DB }, 'owner', 'hero.title', value)).status, 200);
  assert.equal((await publishContent({ DB }, 'owner', 'hero.title')).status, 200);
  const entry = await DB.prepare("SELECT published_json FROM content_entries WHERE content_key = 'hero.title'").first();
  assert.deepEqual(JSON.parse(entry.published_json), value);
  assert.equal((await saveContent({ DB }, 'owner', 'evil.content', { html: '<script>unsafe</script>' })).status, 400);
});

test('Worker serves AI admin deep link through the same shell and protects all AI management APIs', async (t) => {
  const DB = createTestDb(); t.after(() => DB.close());
  const env = { DB, ASSETS: { fetch: async (request) => new URL(request.url).pathname === '/admin/index.html' ? Response.redirect(new URL('/admin/', request.url)) : new Response(new URL(request.url).pathname) } };
  const shell = await worker.fetch(new Request('https://example.com/admin/ai-support'), env);
  assert.equal(shell.status, 200); assert.equal(await shell.text(), '/admin/');
  assert.equal(shell.headers.get('Cache-Control'), 'no-store');
  const modelsShell = await worker.fetch(new Request('https://example.com/admin/ai-support/models'), env);
  assert.equal(modelsShell.status, 200); assert.equal(await modelsShell.text(), '/admin/');
  for (const section of ['overview', 'settings', 'conversations', 'knowledge']) {
    const result = await worker.fetch(new Request(`https://example.com/api/admin/ai-support/${section}`), env);
    assert.equal(result.status, 401);
  }
});

test('public scripts contain no inline server credential values', () => {
  const files = ['public/config.js', 'public/script.js', 'public/support-chat.js', 'public/admin/admin.js', 'public/admin/ai-support.js'];
  for (const file of files) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/, file);
    assert.doesNotMatch(source, /\bsk-[A-Za-z0-9_-]{20,}\b/, file);
    assert.doesNotMatch(source, /AIza[A-Za-z0-9_-]{30,}/, file);
  }
});
