@echo off
chcp 65001 >nul
rem Публикация сайта VEBORA на Cloudflare: бэкап D1 -> миграции -> deploy.
rem Секреты не трогает. Логи шагов: .wrangler\deploy\
cd /d "%~dp0"
set CI=1
set LOGDIR=.wrangler\deploy
if not exist "%LOGDIR%" mkdir "%LOGDIR%"
if not exist ".wrangler\backups" mkdir ".wrangler\backups"
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set TS=%%i
echo START %TS% > "%LOGDIR%\status.txt"

echo [1/4] Проверяю вход в Cloudflare...
call npx --yes wrangler@4 whoami > "%LOGDIR%\1-whoami.log" 2>&1
type "%LOGDIR%\1-whoami.log"
findstr /i /c:"not authenticated" /c:"You are not" "%LOGDIR%\1-whoami.log" >nul && (echo FAIL whoami >> "%LOGDIR%\status.txt" & echo Нужно войти: npx wrangler login & pause & exit /b 1)

echo [2/4] Резервная копия боевой базы...
call npx --yes wrangler@4 d1 export vebora-leads --remote --output=".wrangler\backups\prod-before-deploy-%TS%.sql" > "%LOGDIR%\2-backup.log" 2>&1
if errorlevel 1 (type "%LOGDIR%\2-backup.log" & echo FAIL backup >> "%LOGDIR%\status.txt" & echo Бэкап не удался, деплой остановлен. & pause & exit /b 1)
echo OK backup .wrangler\backups\prod-before-deploy-%TS%.sql >> "%LOGDIR%\status.txt"

echo [3/4] Миграции боевой базы...
call npx --yes wrangler@4 d1 migrations apply vebora-leads --remote > "%LOGDIR%\3-migrations.log" 2>&1
type "%LOGDIR%\3-migrations.log"
if errorlevel 1 (echo FAIL migrations >> "%LOGDIR%\status.txt" & echo Миграции не применились, деплой остановлен. & pause & exit /b 1)
echo OK migrations >> "%LOGDIR%\status.txt"

echo [4/4] Публикую сайт...
call npx --yes wrangler@4 deploy > "%LOGDIR%\4-deploy.log" 2>&1
type "%LOGDIR%\4-deploy.log"
if errorlevel 1 (echo FAIL deploy >> "%LOGDIR%\status.txt" & pause & exit /b 1)
echo OK deploy >> "%LOGDIR%\status.txt"
echo.
echo Готово: https://vebora1.vaismamatov.workers.dev/
pause
