@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "TEMP=%~dp0vendor\furina-singing\tmp"
set "TMP=%TEMP%"
set "PYTHONUTF8=1"
set "PYTHONNOUSERSITE=1"
if not exist "%~dp0vendor\furina-singing\.venv\Scripts\python.exe" (
  echo 缺少本地翻唱环境，请先查看《芙芙本地翻唱-部署与使用.md》。
  pause
  exit /b 1
)
"%~dp0vendor\furina-singing\.venv\Scripts\python.exe" "%~dp0scripts\make-furina-cover.py" --offline --source "%~dp0voice\singing-work\la-vaguelette-original.mp3"
if errorlevel 1 (
  echo 翻唱制作失败，原有成品未被替换，请查看上方错误。
) else (
  echo 翻唱制作完成。QQ群中 @芙宁娜 唱轻涟 即可点播。
)
pause
