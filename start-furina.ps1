# 启动芙宁娜桌宠（后台运行，无需打开终端）
$ErrorActionPreference = 'SilentlyContinue'
$root = $PSScriptRoot

# ★ 自动使用项目内置的便携版 Node：别人电脑没装 Node 也能直接运行
$portableNode = Join-Path $root 'node-portable'
if ((Test-Path (Join-Path $portableNode 'node.exe')) -and (Test-Path (Join-Path $portableNode 'npm.cmd'))) {
  $env:Path = $portableNode + ';' + (Join-Path $portableNode 'node_modules\npm\bin') + ';' + $env:Path
}

# 如果桌宠已经在运行，就不重复启动
$already = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'furina-agent' -and $_.Name -eq 'electron.exe' }
if ($already) {
  Write-Host '桌宠已经在运行中，无需重复启动。' -ForegroundColor Yellow
  exit 0
}

# 清掉旧日志，后台启动开发服务器 + 桌宠
$out = Join-Path $root 'dev-restart.log'
$err = Join-Path $root 'dev-restart.err.log'
Remove-Item -LiteralPath $out, $err -Force -ErrorAction SilentlyContinue

$proc = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', 'npm run dev' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err -PassThru

Write-Host '正在启动桌宠，首次启动需要先编译，请稍候（最多约 3 分钟）…' -ForegroundColor Cyan

# ★ 轮询等待 Electron 进程出现：首次启动要先编译（tsc + vite），10 秒往往不够
$deadline = (Get-Date).AddSeconds(180)
$started = $false
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 3
  $procs = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'furina-agent' -and $_.Name -eq 'electron.exe' }
  if ($procs) {
    $started = $true
    break
  }
  # 如果启动进程已经退出（编译失败等），立即结束等待并查看日志
  if ($proc.HasExited) { break }
}

if ($started) {
  Write-Host '启动成功！芙宁娜应该已经出现在桌面上了。' -ForegroundColor Green
} else {
  Write-Host '启动似乎没有成功，请把下面的日志内容发给开发者：' -ForegroundColor Red
  if (Test-Path $out) { Get-Content -LiteralPath $out -Tail 30 }
  if (Test-Path $err) { Get-Content -LiteralPath $err -Tail 10 }
}
