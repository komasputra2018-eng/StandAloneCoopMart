@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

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
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
  node -e "const fs=require('fs'),c=require('crypto');const h=c.createHash('sha256').update(fs.readFileSync('package.json')).update(fs.existsSync('package-lock.json')?fs.readFileSync('package-lock.json'):'').digest('hex');fs.writeFileSync('node_modules/.coop-pkg-stamp',h)"
)

if "%NEED_BUILD%"=="1" (
  echo Building production UI bundle...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] npm run build failed.
    pause
    exit /b 1
  )
)

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 1; exit 0 } catch { exit 1 }"
if errorlevel 1 (
  echo Starting Co-op Mart Back-Office on http://localhost:3000 ...
  if exist "node_modules\.bin\tsx.cmd" (
    start /min "Co-op Mart Server (Close to Stop)" cmd /c "set "NODE_ENV=production" && call "%~dp0node_modules\.bin\tsx.cmd" "%~dp0server.ts" || pause"
  ) else (
    start /min "Co-op Mart Server (Close to Stop)" cmd /c "set "NODE_ENV=production" && node "%~dp0server.ts" || pause"
  )

  set /a tries=0
  :wait_loop
  set /a tries+=1
  if !tries! gtr 45 (
    echo Server is still starting. Opening browser anyway...
    goto open_browser
  )
  timeout /t 1 /nobreak >nul
  powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/api/health' -TimeoutSec 1; exit 0 } catch { exit 1 }"
  if errorlevel 1 goto wait_loop
)

:open_browser
start "" "http://localhost:3000"
endlocal
