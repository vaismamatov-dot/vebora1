import { pbkdf2Sync, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PASSWORD_HASH_ITERATIONS } from "../src/admin/password.js";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoDir = join(scriptDir, "..");
const localWrangler = join(repoDir, "node_modules", "wrangler", "bin", "wrangler.js");
const cachedWrangler = "C:\\Users\\user\\AppData\\Local\\npm-cache\\_npx\\32026684e21afda6\\node_modules\\wrangler\\bin\\wrangler.js";
const wrangler = existsSync(localWrangler) ? localWrangler : cachedWrangler;

if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
  console.error("Запустите файл прямо в интерактивном PowerShell, не через pipe.");
  process.exit(1);
}
if (!existsSync(wrangler)) {
  console.error("Wrangler не найден. Установите зависимости проекта или войдите в Cloudflare через Wrangler.");
  process.exit(1);
}

process.stdout.write("Новый пароль администратора (минимум 15 символов, ввод скрыт): ");
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.resume();
let password = "";
let confirmation = "";
let confirming = false;
let finished = false;

function finish(cancelled = false) {
  if (finished) return;
  process.stdout.write("\n");
  if (cancelled) {
    finished = true;
    process.stdin.setRawMode(false);
    process.stdin.pause();
    password = "";
    confirmation = "";
    process.exit(130);
  }
  if (!confirming) {
    if ([...password].length < 15) {
      finished = true;
      process.stdin.setRawMode(false);
      process.stdin.pause();
      password = "";
      console.error("Пароль должен содержать минимум 15 символов. Запустите файл повторно.");
      process.exit(1);
    }
    confirming = true;
    process.stdout.write("Повторите пароль (ввод скрыт): ");
    return;
  }
  if (password !== confirmation) {
    finished = true;
    process.stdin.setRawMode(false);
    process.stdin.pause();
    password = "";
    confirmation = "";
    console.error("Пароли не совпали. Cloudflare не изменён; запустите файл ещё раз.");
    process.exit(1);
  }

  finished = true;
  process.stdin.setRawMode(false);
  process.stdin.pause();
  const iterations = PASSWORD_HASH_ITERATIONS;
  const salt = randomBytes(16).toString("base64url");
  const hash = pbkdf2Sync(password, Buffer.from(salt, "base64url"), iterations, 32, "sha256").toString("base64url");
  const passwordForCheck = password;
  confirmation = "";
  const encoded = `pbkdf2-sha256$${iterations}$${salt}$${hash}`;
  const child = spawn(process.execPath, [wrangler, "secret", "put", "ADMIN_PASSWORD_HASH"], {
    cwd: repoDir,
    stdio: ["pipe", "inherit", "inherit"],
    windowsHide: true,
  });
  child.on("error", () => {
    console.error("Не удалось запустить Wrangler. Пароль Cloudflare не изменён.");
    password = "";
    process.exitCode = 1;
  });
  child.on("exit", async (code) => {
    password = "";
    if (code !== 0) {
      console.error("Wrangler не подтвердил сохранение секрета; проверка входа пропущена.");
      process.exitCode = code ?? 1;
      return;
    }
    console.log("Секрет сохранён. Проверяю вход на production Worker с логином admin...");
    try {
      const result = await fetch("https://vebora1.vaismamatov.workers.dev/api/admin/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://vebora1.vaismamatov.workers.dev",
        },
        body: JSON.stringify({ username: "admin", password: passwordForCheck }),
        redirect: "manual",
      });
      const payload = await result.json().catch(() => ({}));
      if (result.ok && payload.success) {
        console.log("Проверка пройдена: Worker принял логин admin и новый пароль.");
        console.log("Войдите на сайте с тем же паролем. Проверочная сессия в браузере не сохранялась.");
      } else if (result.status === 401) {
        console.error("Worker отклонил проверочную пару логин/пароль (401). Проверьте ADMIN_USERNAME в Production; если он не задан, причина в значении секрета или активной версии Worker.");
        process.exitCode = 1;
      } else if (result.status === 429) {
        console.error("Worker включил ограничение попыток (429). Подождите 15 минут и повторите проверку позже.");
        process.exitCode = 1;
      } else {
        console.error(`Worker ответил HTTP ${result.status}; пароль был загружен, но проверка не завершилась.`);
        process.exitCode = 1;
      }
    } catch {
      console.error("Секрет сохранён, но не удалось связаться с production Worker для проверки.");
      process.exitCode = 1;
    }
  });
  child.stdin.end(`${encoded}\n`);
}

process.stdin.on("data", (chunk) => {
  for (const character of chunk) {
    if (character === "\u0003") return finish(true);
    if (character === "\r" || character === "\n") return finish(false);
    if (character === "\u007f" || character === "\b") {
      const current = confirming ? confirmation : password;
      if (current.length) {
        const shortened = [...current].slice(0, -1).join("");
        if (confirming) confirmation = shortened; else password = shortened;
        process.stdout.write("\b \b");
      }
      continue;
    }
    if (character >= " ") {
      if (confirming) confirmation += character; else password += character;
      process.stdout.write("*");
    }
  }
});
