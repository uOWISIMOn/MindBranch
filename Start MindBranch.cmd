@echo off
setlocal
cd /d "%~dp0"
title MindBranch

where node.exe >nul 2>nul
if errorlevel 1 goto :node_missing

if not exist "node_modules\" (
  echo [MindBranch] First run: installing dependencies...
  call npm.cmd install
  if errorlevel 1 goto :failed
)

if not exist ".env" (
  copy /y ".env.example" ".env" >nul
  echo [MindBranch] Created .env from .env.example.
)

echo [MindBranch] Starting backend and web frontend...
echo [MindBranch] Your browser will open at http://localhost:5173
echo [MindBranch] Close this window or press Ctrl+C to stop both services.
echo.

start "" /b powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$deadline=(Get-Date).AddMinutes(2); while((Get-Date)-lt $deadline){ try { $web=Invoke-WebRequest -UseBasicParsing 'http://localhost:5173' -TimeoutSec 2; $api=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:8787/api/health' -TimeoutSec 2; if($web.StatusCode -eq 200 -and $api.StatusCode -eq 200){ Start-Process 'http://localhost:5173'; exit } } catch {}; Start-Sleep -Milliseconds 500 }"

call npm.cmd run dev
exit /b %errorlevel%

:node_missing
echo [MindBranch] Node.js is required but is not installed.
where winget.exe >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js LTS from https://nodejs.org/ and run this file again.
  start "" "https://nodejs.org/"
  pause
  exit /b 1
)

echo [MindBranch] Installing Node.js LTS. Windows may ask for permission...
winget install --id OpenJS.NodeJS.LTS --exact --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto :failed
echo.
echo [MindBranch] Node.js was installed. Double-click this file once more to start.
pause
exit /b 0

:failed
echo.
echo [MindBranch] Startup preparation failed. See the message above.
pause
exit /b 1
