@echo off
setlocal
echo Stopping Co-op Mart Back-Office server on port 3000...

powershell -NoProfile -Command "$stopped = $false; try { $conns = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue; if ($conns) { $conns | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue; $stopped = $true } } } catch {}; if (-not $stopped) { exit 1 } else { exit 0 }"
if errorlevel 1 (
  for /f "tokens=5" %%p in ('netstat -ano ^| findstr /R ":3000 .*LISTENING"') do (
    taskkill /PID %%p /F >nul 2>nul && set "FOUND=1"
  )
  if not defined FOUND (
    echo Server is not currently running on port 3000.
    timeout /t 2 /nobreak >nul
    exit /b 0
  )
)

echo Server stopped cleanly.
timeout /t 2 /nobreak >nul
endlocal
