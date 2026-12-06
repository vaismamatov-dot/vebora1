// Тесты к правкам аудита: новый тип сайта доходит до D1 и Telegram,
// публичные файлы не содержат служебных формулировок, контакты и миграция согласованы.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.js";

const ORIGIN = "https://vebora1.vaismamatov.workers.dev";

function environment() {
  const inserted = [];
  const env = {
    TELEGRAM_BOT_TOKEN: "test-token",
    TELEGRAM_CHAT_ID: "test-chat",
    DB: {
      prepare(sql) {
        return {
          bind(...values) { return { run: async () => { inserted.push({ sql, values }); return { success: true, meta: { last_row_id: inserted.length, changes: 1 } }; } }; },
          run: async () => ({ success: true, meta: {} }),
          first: async () => null,
        };
      },
    },
  };
  return { env, inserted };
}

test("«Многостраничный сайт» сохраняется в D1 и попадает в Telegram-уведомление", async () => {
  const { env, inserted } = environment();
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
  try {
    const response = await worker.fetch(new Request(`${ORIGIN}/api/leads`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": "198.51.100.90" },
      body: JSON.stringify({ name: "Тест", business: "", siteType: "Многостраничный сайт", budget: "", task: "Нужен сайт на несколько страниц", contact: "+998901234567", plan: "PREMIUM", website: "", formStartedAt: Date.now() - 5_000 }),
    }), env);
    const result = await response.json();
    assert.equal(response.status, 201);
    assert.equal(result.saved, true);
    assert.equal(result.notificationStatus, "sent");
    const leadInsert = inserted.find((item) => item.sql.startsWith("INSERT INTO leads"));
    assert.ok(leadInsert, "lead insert expected");
    assert.equal(leadInsert.values[2], "Многостраничный сайт");
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /Тип: Многостраничный сайт/);
  } finally { globalThis.fetch = originalFetch; }
});

test("типы сайта в форме, AI-чате и на сервере совпадают", async () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const chat = readFileSync(new URL("../public/support-chat.js", import.meta.url), "utf8");
  const leads = readFileSync(new URL("../src/leads.js", import.meta.url), "utf8");
  const formOptions = [...html.match(/<select id="siteType"[\s\S]*?<\/select>/)[0].matchAll(/<option>([^<]+)<\/option>/g)].map((m) => m[1]);
  const chatOptions = [...chat.match(/<select name="siteType"[\s\S]*?<\/select>/)[0].matchAll(/<option>([^<]+)<\/option>/g)].map((m) => m[1]);
  const serverTypes = [...leads.match(/SITE_TYPES = new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(formOptions.includes("Многостраничный сайт"));
  assert.deepEqual(formOptions, chatOptions);
  assert.deepEqual([...formOptions].sort(), [...serverTypes].sort());
});

test("в публичных файлах нет служебных формулировок и обращения на «ты»", () => {
  for (const file of ["index.html", "script.js", "config.js"]) {
    const source = readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8")
      .replace(/<!--[\s\S]*?-->/g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const word of [/Worker/, /Cloudflare D1/, /в базе/, /секрет/i, /TELEGRAM_/, /LET'S TALK/, /CONCEPT PROJECT/, /Concept \/ Demo/]) {
      assert.doesNotMatch(source, word, `${file}: ${word}`);
    }
    assert.doesNotMatch(source, /(^|[\s>«"])(Давай|давай|Расскажи|расскажи|твой|твоя|твоё|твои)[\s,.!?»"<]/, `${file}: обращение на «ты»`);
  }
});

test("контакты задаются только в config.js, кнопки не ведут на «#»", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /href="#"/);
  assert.doesNotMatch(html, /t\.me\//, "Telegram-ссылка должна браться из config.js");
  globalThis.window = {};
  const source = readFileSync(new URL("../public/config.js", import.meta.url), "utf8");
  new Function("window", source)(globalThis.window);
  const contacts = globalThis.window.VEBORA_CONFIG.contacts;
  for (const key of ["telegram", "phone", "whatsapp", "email", "github"]) assert.ok(Object.hasOwn(contacts, key), key);
});

test("названия проектов в конфиге и миграции совпадают с сайтами по ссылкам", () => {
  globalThis.window = {};
  new Function("window", readFileSync(new URL("../public/config.js", import.meta.url), "utf8"))(globalThis.window);
  const bySlug = Object.fromEntries(globalThis.window.VEBORA_CONFIG.projects.map((p) => [p.slug, p]));
  assert.equal(bySlug["vebora-coffee"].name, "Aurora Coffee");
  assert.match(bySlug["vebora-coffee"].siteUrl, /aurora-coffee/);
  assert.equal(bySlug["vebora-barber"].name, "BLACKLINE");
  assert.match(bySlug["vebora-barber"].siteUrl, /blackline/);
  for (const project of Object.values(bySlug)) assert.ok(project.cardTask && project.cardSolution, project.slug);
  const migration = readFileSync(new URL("../migrations/0007_audit_content_fixes.sql", import.meta.url), "utf8");
  assert.match(migration, /name = 'Aurora Coffee'[\s\S]*slug = 'vebora-coffee'/);
  assert.match(migration, /name = 'BLACKLINE'[\s\S]*slug = 'vebora-barber'/);
  assert.doesNotMatch(migration, /DELETE|DROP/i);
});

test("админка принимает cardTask/cardSolution и по-прежнему отклоняет неизвестные поля", async () => {
  const { saveRecord } = await import("../src/admin/records.js");
  const { createTestDb } = await import("./helpers/d1.js");
  const env = { DB: createTestDb() };
  const base = { slug: "test-project", name: "Тест", category: "", description: "", technologies: [], siteUrl: "", demoUrl: "", status: "draft", sortOrder: 1 };
  const ok = await saveRecord(env, "owner", "projects", null, { ...base, details: { visual: "cafe", cardTask: "Задача", cardSolution: "Решение" } });
  assert.equal(ok.status, 201);
  assert.equal((await ok.json()).item.details.cardTask, "Задача");
  const bad = await saveRecord(env, "owner", "projects", null, { ...base, slug: "test-project-2", details: { unknownField: "x" } });
  assert.equal(bad.status, 400);
});

test("миграция 0007 на данных как в проде: меняет названия и сохраняет остальные поля", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { readdirSync } = await import("node:fs");
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  const files = readdirSync(dir).filter((name) => /^\d+.*\.sql$/.test(name)).sort();
  for (const file of files.filter((name) => name < "0007")) db.exec(readFileSync(new URL(file, dir), "utf8"));
  db.prepare("INSERT OR IGNORE INTO portfolio_projects (id, slug, name, status) VALUES ('seed-vebora-coffee', 'vebora-coffee', 'x', 'published')").run();
  db.prepare("UPDATE portfolio_projects SET name = 'Vebora Coffee', details_json = ? WHERE slug = 'vebora-coffee'")
    .run(JSON.stringify({ visual: "cafe", objective: "Цель", previewItems: ["Меню"] }));
  db.prepare("INSERT OR IGNORE INTO services (id, name, is_visible) VALUES ('seed-landing', 'Продающий лендинг', 1)").run();
  db.prepare("UPDATE services SET features_json = ?, included_text = ? WHERE id = 'seed-landing'")
    .run(JSON.stringify(["Форма заявки на базе текущей архитектуры"]), "адаптивный дизайн, CTA и форма заявки с подключённым API.");
  const migration = readFileSync(new URL("0007_audit_content_fixes.sql", dir), "utf8");
  db.exec(migration);
  db.exec(migration); // повторный запуск безопасен
  const project = db.prepare("SELECT name, details_json FROM portfolio_projects WHERE slug = 'vebora-coffee'").get();
  const details = JSON.parse(project.details_json);
  assert.equal(project.name, "Aurora Coffee");
  assert.equal(details.visual, "cafe");
  assert.equal(details.objective, "Цель");
  assert.deepEqual(details.previewItems, ["Меню"]);
  assert.equal(details.type, "Демо-проект");
  const service = db.prepare("SELECT features_json, included_text FROM services WHERE id = 'seed-landing'").get();
  assert.deepEqual(JSON.parse(service.features_json), ["Форма заявки с уведомлением в Telegram"]);
  assert.doesNotMatch(service.included_text, /API|CTA/);
});

test("словарь i18n/ru.json совпадает с текстами в index.html и script.js", async () => {
  const { spawnSync } = await import("node:child_process");
  const result = spawnSync(process.execPath, [new URL("../scripts/extract-i18n.mjs", import.meta.url).pathname, "--check"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const ru = JSON.parse(readFileSync(new URL("../public/i18n/ru.json", import.meta.url), "utf8"));
  assert.ok(Object.keys(ru).length > 100);
  assert.equal(ru["form.status.success"], "Спасибо! Заявка отправлена — скоро свяжусь с вами.");
});
