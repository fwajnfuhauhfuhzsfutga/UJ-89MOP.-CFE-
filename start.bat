@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo [Skye clnx] Starting bot + Mini App with Cloudflare HTTPS Tunnel...

if not exist "node_modules" (
  echo [Skye clnx] Installing dependencies...
  call npm.cmd install
  if errorlevel 1 (
    echo [Error] npm install failed.
    pause
    exit /b 1
  )
)

node src\tunnel-start.js
if errorlevel 1 (
  echo [Error] Bot exited with an error.
  pause
)
