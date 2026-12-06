# VEBORA Admin — аудит исходного проекта

Дата аудита: 2026-11-07

## Текущая production-архитектура

- Активный deploy target: каталог `.publish-repo`; Cloudflare Worker `vebora1` обслуживает файлы из `public/` и маршруты `/api/*`.
- Backend: Cloudflare Workers, ES module в `src/worker.js`.
- Database: Cloudflare D1, binding `DB`, база `vebora-leads`.
- Frontend: существующий статический сайт на HTML, CSS и Vanilla JavaScript. Заявки отправляются на `POST /api/leads`; Telegram уведомляется сервером, а запись в D1 от его успешности не зависит.
- `vebora/` — отдельный Vite/React scaffold, не указан в `wrangler.jsonc` и не входит в production Worker. Переносить админку на него не требуется.
- Сборка: отдельной build-команды нет; доступны `npm run check` и `npm test`. Worker assets публикуются через Wrangler.
- `wrangler.jsonc` содержит D1 binding и имя базы. R2 и Analytics Engine bindings отсутствуют.
- В репозитории найдены `README.md` и `API_CONTRACT.md`; файлов `AGENTS.md` и проектных `SKILL.md` в активном checkout не обнаружено. Переменные окружения и локальные секреты при аудите не выводились.

## Данные и функциональность на момент аудита

- Единственная миграция создаёт таблицу `leads` с исходными контактными данными и индексом по дате.
- В заявках нет CRM-статуса, архива, источника, заметок и ключа идемпотентности.
- Портфолио и цены хранятся в `public/config.js`. Проекты включают концепции кофейни и барбершопа, Developer Portfolio и AUTOFORM; отзывы и редактор контента отсутствуют.
- На публичной форме/сайте нет подключённой аналитики. Поэтому dashboard не должен показывать фиктивные посещения, конверсию или историю изменений.
- Административной аутентификации, сессий, CSRF-контроля и приватных API-маршрутов пока нет.
- Пользовательская загрузка медиа и R2 отсутствуют. До определения реальной потребности файлы хранить в R2 не следует.

## Риски и ограничения

1. `/admin` можно безопасно раздавать как статическую оболочку входа, но все данные и операции должны быть только за API с проверкой серверной сессии.
2. Первоначальную учётную запись нельзя создавать публичным HTTP endpoint. Настройка должна использовать случайный пароль/хеш через CLI или Worker secret и не попадать в Git.
3. Существующие данные `leads` должны сохраняться. Расширение CRM требует только additive migration и сохранения текущего контракта публичной формы.
4. Telegram secrets не должны читаться или копироваться в клиентскую конфигурацию.
5. Analytics Engine, R2 и реальные production secrets/bindings не настроены/не подтверждены. Их состояние нельзя подменять демонстрационными метриками.
6. Задание запрещает production deployment без отдельного явного разрешения. Миграции production D1 также не применять без такого разрешения.

## Предлагаемые проверяемые этапы

1. **Security/API foundation:** additive D1 schema, PBKDF2 password hash verification, opaque hashed server sessions, Secure/HttpOnly/SameSite cookies, origin + CSRF checks, auth rate limit, setup instructions and tests.
2. **CRM:** protected list/search/filter/update/archive/note/export APIs, migration preserving existing leads, idempotency for new submissions, accessible admin interface.
3. **Structured CMS:** typed records and revision/publish workflow for content/projects/services; no arbitrary HTML editor; preserve existing defaults until explicit published records exist.
4. **Reviews/media/analytics:** review moderation; only after a real storage decision add checked R2 uploads; privacy-minimized events with honest empty states.
5. **Preview and rollout:** local/API tests, Cloudflare preview and migration runbook, then production deploy only after explicit owner authorization.

## Existing checks

`package.json` provides `npm run check` (Node syntax checks for public script and Worker) and `npm test` (Worker API unit tests). There is no configured lint, frontend build, browser test, preview environment, Analytics Engine binding, or R2 binding.
