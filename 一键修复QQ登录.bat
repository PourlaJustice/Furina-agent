@echo off
chcp 65001 >nul
cd /d "%~dp0"
title QQ Furina Login Repair
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-qq-furina.ps1" -RestartNapCat %*
if errorlevel 1 (
  echo.
  echo 修复启动未完成，请查看上方具体提示。
  pause
)
