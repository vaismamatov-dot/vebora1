import { pbkdf2Sync, randomBytes } from "node:crypto";
import { PASSWORD_HASH_ITERATIONS } from "../src/admin/password.js";

if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
  console.error("Запустите скрипт в интерактивном терминале, не передавая пароль аргументом или через pipe.");
  process.exit(1);
}

process.stdout.write("Новый пароль администратора (минимум 15 символов, ввод скрыт): ");
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.resume();
let password = "";
let finished = false;

function finish(cancelled = false) {
  if (finished) return;
  finished = true;
  process.stdin.setRawMode(false);
  process.stdin.pause();
  process.stdout.write("\n");
  if (cancelled) process.exit(130);
  if ([...password].length < 15) {
    console.error("Пароль должен содержать минимум 15 символов. Запустите скрипт повторно.");
    process.exit(1);
  }
  const iterations = PASSWORD_HASH_ITERATIONS;
  const salt = randomBytes(16).toString("base64url");
  const hash = pbkdf2Sync(password, Buffer.from(salt, "base64url"), iterations, 32, "sha256").toString("base64url");
  password = "";
  process.stdout.write(`ADMIN_PASSWORD_HASH=pbkdf2-sha256$${iterations}$${salt}$${hash}\n`);
}

process.stdin.on("data", (chunk) => {
  for (const character of chunk) {
    if (character === "\u0003") return finish(true);
    if (character === "\r" || character === "\n") return finish(false);
    if (character === "\u007f" || character === "\b") {
      if (password.length) { password = [...password].slice(0, -1).join(""); process.stdout.write("\b \b"); }
      continue;
    }
    if (character >= " ") { password += character; process.stdout.write("*"); }
  }
});
