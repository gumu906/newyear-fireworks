@echo off
setlocal
cd /d "%~dp0"
title Fireworks New Year - Local Site

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js was not found. Install Node.js 20 or newer first.
  pause
  exit /b 1
)

if not exist "node_modules\vite\package.json" (
  echo First run: installing dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed. Check your network connection and retry.
    pause
    exit /b 1
  )
)

echo Starting into http://127.0.0.1:5173 ...
echo Keep this window open while the show is running. Press Ctrl+C to stop.
call npm run dev -- --open
if errorlevel 1 pause
