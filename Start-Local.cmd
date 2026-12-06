@echo off
chcp 65001 >nul
rem Локальный запуск сайта VEBORA. Ничего не публикует: только --local.
cd /d "%~dp0"
set CI=1
where npx >nul 2>nul || (echo Нужен Node.js 22+: https://nodejs.org & pause & exit /b 1)
echo [1/2] Применяю миграции к ЛОКАЛЬНОЙ базе...
call npx --yes wrangler@4 d1 migrations apply vebora-leads --local
echo [2/2] Запускаю сайт: http://127.0.0.1:8787  (остановить: Ctrl+C)
start "" cmd /c "timeout /t 8 >nul & start http://127.0.0.1:8787/"
call npx --yes wrangler@4 dev --local --port 8787 --ip 127.0.0.1
pause
