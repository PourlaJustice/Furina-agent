@echo off
chcp 65001 >nul
title 芙宁娜点歌台 · 一键配置
cd /d "%~dp0"

echo ==================================================
echo     欢迎使用【芙宁娜点歌台】一键配置
echo ==================================================
echo.
echo 全程不用输入任何命令，跟着提示走就行：
echo.
echo   第 1 步：自动检查你是否已经登录
echo   第 2 步：没登录的话，自动打开网易云音乐网页版
echo           （在浏览器里登录你的网易云账号即可）
echo   第 3 步：登录好后回到本窗口，按任意键，自动完成
echo.
echo ==================================================
echo.

set "NODE=%~dp0node-portable\node.exe"
set "CLI=%~dp0vendor\neteasecli\dist\index.js"

if not exist "%NODE%" (
  echo [错误] 找不到内置 Node 程序，请确认文件夹完整后重试。
  echo         （缺少 node-portable 文件夹）
  pause
  exit /b 1
)
if not exist "%CLI%" (
  echo [错误] 找不到内置网易云工具，请确认文件夹完整后重试。
  echo         （缺少 vendor\neteasecli 文件夹）
  pause
  exit /b 1
)

echo [第 1 步] 正在检查登录状态……
"%NODE%" "%CLI%" --pretty auth check > "%TEMP%\furina-auth.json" 2>nul
findstr /c:nickname "%TEMP%\furina-auth.json" >nul 2>nul
if not errorlevel 1 (
  echo.
  echo 太棒了！你的网易云已经登录过了，点歌台可以直接使用。
  echo 现在打开桌宠里的「点歌台」就能点歌啦～
  echo.
  pause
  exit /b 0
)

echo.
echo [第 2 步] 正在为你打开网易云音乐网页版……
start "" "https://music.163.com"
echo.
echo 请在弹出的浏览器里登录你的网易云账号
echo （没有账号就注册一个，手机号登录或扫码都行）。
echo.
echo 登录成功后，回到本窗口，按任意键继续……
pause >nul

echo.
echo [第 3 步] 正在自动导入登录信息，请稍候……
"%NODE%" "%CLI%" auth login > "%TEMP%\furina-login-result.txt" 2>&1
set "LOGINRC=%errorlevel%"

echo.
if "%LOGINRC%"=="0" (
  echo 配置成功！现在打开桌宠里的「点歌台」就能点歌了。
) else (
  echo 这次没有配置成功，通常是下面几种情况：
  echo.
  echo   1. 浏览器里没有真正登录成功
  echo      请重新打开 music.163.com 登录后，再运行一次本脚本
  echo   2. 用的是无痕/隐私窗口登录的
  echo      请用普通浏览器窗口登录
  echo   3. 电脑上的浏览器不支持自动读取
  echo      可以换用 Chrome 或 Edge 浏览器登录后再试
  echo.
  echo 如果还是不行，请把下面内容发给开发者：
  echo ----------------------------------------
  type "%TEMP%\furina-login-result.txt"
  echo ----------------------------------------
)
echo.
pause
