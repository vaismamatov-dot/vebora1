// Собирает словарь public/i18n/ru.json из исходников:
//  - index.html: data-i18n (текст), data-i18n-html (текст с <br>/<span>), data-i18n-placeholder;
//  - script.js: вызовы t("ключ", "текст по умолчанию").
// Перевод на узбекский: скопируйте ru.json в uz.json и переведите значения (ключи не трогать).
// Запуск: npm run i18n:extract   Проверка актуальности: npm run i18n:check
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";

const publicDir = new URL("../public/", import.meta.url);
const html = readFileSync(new URL("index.html", publicDir), "utf8");
const js = readFileSync(new URL("script.js", publicDir), "utf8");
const decode = (value) => value
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&");

const messages = {};
const add = (key, value) => {
  if (Object.hasOwn(messages, key) && messages[key] !== value) throw new Error(`Ключ «${key}» встречается с разными текстами`);
  messages[key] = value;
};
for (const match of html.matchAll(/<(\w+)\b[^>]*\sdata-i18n="([^"]+)"[^>]*>([^<]*)<\/\1>/g)) add(match[2], decode(match[3]));
for (const match of html.matchAll(/<(\w+)\b[^>]*\sdata-i18n-html="([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) {
  // Оставляем только разметку, которую пропускает санитайзер в script.js.
  const value = match[3].replace(/<span\b[^>]*?(\sclass="[^"]*")?[^>]*>/g, (_, cls) => `<span${cls || ""}>`);
  add(match[2], decode(value));
}
for (const tag of html.matchAll(/<(?:input|textarea)\b[^>]*>/g)) {
  const key = tag[0].match(/\sdata-i18n-placeholder="([^"]+)"/)?.[1];
  const text = tag[0].match(/\splaceholder="([^"]*)"/)?.[1];
  if (key && text != null) add(key, decode(text));
}
for (const match of js.matchAll(/\bt\("([\w.-]+)",\s*("(?:[^"\\]|\\.)*")\)/g)) add(match[1], JSON.parse(match[2]));

const output = `${JSON.stringify(messages, null, 2)}\n`;
const target = new URL("i18n/ru.json", publicDir);
if (process.argv.includes("--check")) {
  const current = existsSync(target) ? readFileSync(target, "utf8") : "";
  if (current !== output) {
    console.error("public/i18n/ru.json устарел: выполните npm run i18n:extract");
    process.exit(1);
  }
  console.log(`ru.json актуален: ${Object.keys(messages).length} ключей.`);
} else {
  mkdirSync(new URL("i18n/", publicDir), { recursive: true });
  writeFileSync(target, output);
  console.log(`Записано ${Object.keys(messages).length} ключей в public/i18n/ru.json`);
}
