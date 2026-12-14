@echo off
setlocal
cd /d "%~dp0"
if not exist "%~dp0node_modules\electron\dist\electron.exe" (
  echo Electron runtime was not found. Please install project dependencies first.
  pause
  exit /b 1
)
if not exist "%~dp0dist\renderer\control.html" (
  echo Control center build was not found. Please run npm.cmd run build first.
  pause
  exit /b 1
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0." --control-center
endlocal
