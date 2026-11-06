@echo off
chcp 65001 >nul
cd /d "%~dp0"
title QQ Furina Launcher
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-qq-furina.ps1" %*
if errorlevel 1 (
  echo.
  echo 启动未全部完成，请查看上方提示。
  pause
)
