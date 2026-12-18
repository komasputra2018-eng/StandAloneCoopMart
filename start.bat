@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
title Co-op Mart Back-Office - First-Time Setup & Start

echo ==================================================
echo   Co-op Mart Back-Office (Local Server Launcher)
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is required. Download from https://nodejs.org/
  pause
  exit /b 1
)

for /f "delims=" %%v in ('node -p "Number(process.versions.node.split('.')[0])" 2^>nul') do set "NODE_MAJ=%%v"
if "%NODE_MAJ%"=="" set "NODE_MAJ=0"
if %NODE_MAJ% lss 22 (
  echo [ERROR] Node.js 22+ is required ^(found v%NODE_MAJ%^). Please upgrade from https://nodejs.org/
  pause
  exit /b 1
)

if not exist "data" mkdir "data"

if not exist ".env" (
  echo [First-Time Setup] Creating .env configuration file...
  (
    echo # Optional: Add your Gemini API key below if using AI receipt/statement reading while online.
    echo GEMINI_API_KEY=""
  ) > ".env"
)

set "NEED_INSTALL=0"
if not exist "node_modules\.bin\tsx.cmd" set "NEED_INSTALL=1"
if "%NEED_INSTALL%"=="0" (
  node -e "const fs=require('fs'),c=require('crypto');const h=c.createHash('sha256').update(fs.readFileSync('package.json')).update(fs.existsSync('package-lock.json')?fs.readFileSync('package-lock.json'):'').digest('hex');const s=fs.existsSync('node_modules/.coop-pkg-stamp')?fs.readFileSync('node_modules/.coop-pkg-stamp','utf8').trim():'';process.exit(h===s?0:1)"
  if errorlevel 1 set "NEED_INSTALL=1"
)

set "NEED_BUILD=0"
if not exist "dist\index.html" set "NEED_BUILD=1"
if "%NEED_BUILD%"=="0" (
  node -e "const fs=require('fs'),path=require('path');const out='dist/index.html';const b=fs.statSync(out).mtimeMs;let n=0;function walk(p){if(!fs.existsSync(p))return;const st=fs.statSync(p);if(st.isDirectory()){for(const e of fs.readdirSync(p))walk(path.join(p,e))}else if(st.mtimeMs>n){n=st.mtimeMs}}walk('src');walk('public');walk('index.html');walk('package.json');walk('vite.config.ts');walk('tsconfig.json');process.exit(n>b?1:0)"
  if errorlevel 1 set "NEED_BUILD=1"
)

if "%NEED_INSTALL%"=="1" set "NEED_BUILD=1"

if "%NEED_BUILD%"=="1" (
  powershell -NoProfile -Command "try { $c = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue; if ($c) { $c | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }; Start-Sleep -Milliseconds 600 } } catch {}" >nul 2>nul
)

if "%NEED_INSTALL%"=="1" (
  echo [1/3] Installing required packages ^(first-time setup or package update^)...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo [ERROR] npm install failed. Check your internet connection and retry.
    pause
    exit /b 1
  )
  node -e "const fs=require('fs'),c=require('crypto');const h=c.createHash('sha256').update(fs.readFileSync('package.json')).update(fs.existsSync('package-lock.json')?fs.readFileSync('package-lock.json'):'').digest('hex');fs.writeFileSync('node_modules/.coop-pkg-stamp',h)"
)

if "%NEED_BUILD%"=="1" (
  echo [2/3] Building production UI bundle...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] npm run build failed.
    pause
    exit /b 1
  )
)

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 1; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo [3/3] Starting Co-op Mart Back-Office server on http://localhost:3000 ...
  set "NODE_ENV=production"
  if exist "node_modules\.bin\tsx.cmd" (
    start "Co-op Mart Back-Office Server" /min cmd /c ""%~dp0node_modules\.bin\tsx.cmd" "%~dp0server.ts" > "%~dp0data\server.log" 2>&1"
  ) else (
    start "Co-op Mart Back-Office Server" /min cmd /c "node "%~dp0server.ts" > "%~dp0data\server.log" 2>&1"
  )

  set /a tries=0
  :wait_loop
  set /a tries+=1
  if !tries! gtr 45 (
    echo.
    echo [ERROR] Server did not respond within 45 seconds. Last log lines:
    if exist "data\server.log" type "data\server.log"
    pause
    exit /b 1
  )
  timeout /t 1 /nobreak >nul
  powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 1; exit 0 } catch { exit 1 }"
  if errorlevel 1 goto wait_loop

  powershell -NoProfile -Command "try { $p = (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess); if ($p) { Set-Content -Path 'data\server.pid' -Value $p -NoNewline } } catch {}" >nul 2>nul
) else (
  echo Server is already running on http://localhost:3000.
)

echo.
echo App ready at http://localhost:3000
echo Use stop.bat whenever you want to stop and close the server.
start "" "http://localhost:3000"
timeout /t 2 /nobreak >nul
endlocal
