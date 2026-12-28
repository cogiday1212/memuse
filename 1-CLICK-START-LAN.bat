@echo off
rem Shares MeMuse with other PCs on your home or office network.
rem Other PCs open http://<this-PC-IP>:47899 and must send an mmk_ key (create one on the API ^& Agent page).
setlocal
cd /d "%~dp0"
title MeMuse (LAN, 0.0.0.0:47899)
if exist "%~dp0MeMuse.exe" (
  "%~dp0MeMuse.exe" --lan
  exit /b
)
where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Neither MeMuse.exe nor Node.js was found. Get Node 22.13 or newer from https://nodejs.org/
  pause
  exit /b 1
)
set MEMUSE_HOST=0.0.0.0
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:47899"
node "%~dp0server.mjs"
pause
