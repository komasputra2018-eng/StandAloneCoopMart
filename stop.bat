@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"
title Stop Co-op Mart Back-Office Server

echo Stopping Co-op Mart Back-Office server on port 3000...

set "FOUND=0"

if exist "data\server.pid" (
  set /p SAVED_PID=<"data\server.pid"
  if not "!SAVED_PID!"=="" (
    taskkill /PID !SAVED_PID! /T /F >nul 2>nul && set "FOUND=1"
  )
  del /q "data\server.pid" >nul 2>nul
)

powershell -NoProfile -Command "$killed = $false; try { $conns = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue; if ($conns) { $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique; foreach ($pidVal in $pids) { $proc = Get-CimInstance Win32_Process -Filter \"ProcessId=$pidVal\" -ErrorAction SilentlyContinue; $ppid = if ($proc) { $proc.ParentProcessId } else { $null }; taskkill /PID $pidVal /T /F 2>$null | Out-Null; if ($ppid) { $pproc = Get-CimInstance Win32_Process -Filter \"ProcessId=$ppid\" -ErrorAction SilentlyContinue; if ($pproc -and $pproc.Name -match '^cmd(\.exe)?$' -and $pproc.CommandLine -match 'server\.ts') { Stop-Process -Id $ppid -Force -ErrorAction SilentlyContinue } }; $killed = $true } } } catch {}; if ($killed) { exit 0 } else { exit 1 }" >nul 2>nul
if not errorlevel 1 set "FOUND=1"

for /f "tokens=5" %%p in ('netstat -ano 2^>nul ^| findstr /R ":3000 .*LISTENING"') do (
  taskkill /PID %%p /T /F >nul 2>nul && set "FOUND=1"
)

taskkill /FI "WINDOWTITLE eq Co-op Mart Back-Office Server*" /T /F >nul 2>nul && set "FOUND=1"
taskkill /FI "WINDOWTITLE eq Co-op Mart Server*" /T /F >nul 2>nul && set "FOUND=1"

timeout /t 1 /nobreak >nul
powershell -NoProfile -Command "try { $c = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue; if ($c) { exit 1 } else { exit 0 } } catch { exit 0 }" >nul 2>nul
if errorlevel 1 (
  echo [WARNING] Port 3000 may still be held by another application.
  pause
  exit /b 1
)

if "%FOUND%"=="1" (
  echo Server stopped cleanly and window closed.
) else (
  echo Server is not currently running on port 3000.
)

timeout /t 2 /nobreak >nul
endlocal
