@echo off
setlocal
cd /d "%~dp0"

set "SRC=%~dp0CoopMartControlPanel.cs"
set "ICO=%~dp0favicon.ico"
set "OUT=%~dp0Co-op Mart Control Panel.exe"

if not exist "%SRC%" (
  echo [ERROR] Source file not found: %SRC%
  pause
  exit /b 1
)

set "CSC="
if exist "%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" (
  set "CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
) else if exist "%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe" (
  set "CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe"
)

if "%CSC%"=="" (
  echo [ERROR] Built-in Windows .NET Framework compiler ^(csc.exe v4.0^) was not found.
  echo You can still launch the Control Panel via "Co-op Mart Control Panel.vbs".
  pause
  exit /b 1
)

echo Compiling Co-op Mart Control Panel.exe with app icon...
set "ICON_ARG="
if exist "%ICO%" set "ICON_ARG=/win32icon:"%ICO%""

"%CSC%" /nologo /target:winexe /optimize+ /out:"%OUT%" %ICON_ARG% /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll "%SRC%"
if errorlevel 1 (
  echo.
  echo [ERROR] Failed to compile Co-op Mart Control Panel.exe.
  pause
  exit /b 1
)

echo.
echo [OK] Created: "%OUT%"
echo Launching Co-op Mart Control Panel.exe...
start "" "%OUT%"
endlocal
exit /b 0
