@echo off
rem Runs MeMuse from source. If you downloaded MeMuse.exe, just double-click the exe instead.
setlocal
cd /d "%~dp0"
title MeMuse (this computer only, 127.0.0.1:47899)
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed. Get Node 22.13 or newer from https://nodejs.org/
  pause
  exit /b 1
)
set MEMUSE_HOST=127.0.0.1
if /I not "%~1"=="--no-open" start "" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:47899"
node "%~dp0server.mjs"
pause
