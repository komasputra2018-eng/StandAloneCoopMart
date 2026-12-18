@echo off
setlocal
cd /d "%~dp0"

set "EXE=%~dp0Co-op Mart Control Panel.exe"
set "SRC=%~dp0CoopMartControlPanel.cs"
set "ICO=%~dp0favicon.ico"

if exist "%EXE%" (
  start "" "%EXE%"
  endlocal
  exit /b 0
)

set "CSC="
if exist "%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" (
  set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
) else if exist "%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe" (
  set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)

if not "%CSC%"=="" if exist "%SRC%" (
  set "ICON_ARG="
  if exist "%ICO%" set "ICON_ARG=/win32icon:"%ICO%""
  "%CSC%" /nologo /target:winexe /optimize+ /out:"%EXE%" %ICON_ARG% /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll "%SRC%" >nul 2>&1
  if exist "%EXE%" (
    start "" "%EXE%"
    endlocal
    exit /b 0
  )
)

start "" powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0server-manager.ps1"
endlocal
exit /b 0
