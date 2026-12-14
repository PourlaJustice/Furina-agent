param(
    [switch]$DryRun,
    [switch]$Rebuild,
    [switch]$OpenGateway,
    [string]$ProjectDirectory = $PSScriptRoot
)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath($ProjectDirectory).TrimEnd('\')
$helperFile = Join-Path $PSScriptRoot 'scripts\qq-launcher-helper.cjs'
$portableNode = Join-Path $projectRoot 'node-portable'
$nodeExe = Join-Path $portableNode 'node.exe'
if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) { $nodeExe = (Get-Command node.exe).Source }

function Invoke-LauncherHelper([string]$operation) {
    $result = (@(& $nodeExe $helperFile $operation $projectRoot) -join "`n") | ConvertFrom-Json
    if ($result.ok -eq $false) {
        $hints = @{
            QQ_DISABLED = '请在 qq-bot.json 启用机器人。'
            ONEBOT_TOKEN_EMPTY = '请检查 qq-bot.json 中的 OneBot Token。'
            ONEBOT_URL_INVALID = '请检查 qq-bot.json 中的本机 WebSocket 地址。'
            BOT_ACCOUNT_INVALID = '请检查 qq-launcher.json 与 qq-bot.json 中的机器人 QQ 号。'
            WEBUI_PORT_INVALID = '请设置独立的 SnowLuma 管理端口。'
        }
        $message = $hints[[string]$result.reason]
        if (-not $message) { $message = '启动配置检查失败：' + $result.reason }
        throw $message
    }
    return $result
}

function Get-LauncherRuntime($info) {
    try { Get-Content -LiteralPath $info.runtimeFile -Raw -Encoding UTF8 | ConvertFrom-Json }
    catch { return $null }
}

function Get-ProjectElectronMain($info) {
    # GPU, renderer and utility processes use the same executable as the main process.
    try {
        $matches = @(Get-CimInstance Win32_Process -Filter "Name='electron.exe'" -ErrorAction Stop | Where-Object {
            $_.ExecutablePath -eq $info.electron -and $_.CommandLine -and $_.CommandLine -notmatch '(?:^|\s)--type(?:=|\s)'
        })
        if ($matches.Count) {
            foreach ($item in $matches) { Get-Process -Id $item.ProcessId -ErrorAction SilentlyContinue }
            return
        }
    } catch { }
    # CIM can be unavailable. Use the PID published by the QQ main process, checking
    # executable and creation time so a recycled PID cannot pass this fallback.
    $state = Get-LauncherRuntime $info
    if ($state -and $state.pid -gt 0 -and $state.updatedAt -gt 0) {
        $process = Get-Process -Id $state.pid -ErrorAction SilentlyContinue
        if ($process -and $process.Path -eq $info.electron -and
            $process.StartTime.ToUniversalTime() -le [DateTimeOffset]::FromUnixTimeMilliseconds([long]$state.updatedAt).UtcDateTime) {
            return $process
        }
    }
}

function Get-AgentReadiness($info) {
    $state = Get-LauncherRuntime $info
    if (-not $state) { return '尚未写入运行状态' }
    $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [double]$state.updatedAt
    if ($age -lt -5000 -or $age -ge 45000) { return '运行状态已过期' }
    if ($state.mode -ne $info.mode) { return '运行模式与配置不一致' }
    if ([Math]::Abs([double]$state.moduleStamp - [double]$info.qqModuleStamp) -ge 1) { return '桌宠正在运行旧版本' }
    if ($info.conversationVersion -eq 2 -and $state.configStamp -ne $info.qqConfigStamp) { return '桌宠尚未加载当前 QQ 配置' }
    if (-not @(Get-ProjectElectronMain $info | Where-Object Id -eq $state.pid).Count) { return '状态对应的桌宠主进程已退出或无法访问' }
    if ($state.connected -ne $true) { return '桌宠已运行，正等待 OneBot 连接' }
    return 'READY'
}

function Start-SnowLuma($info) {
    $variables = @{
        SNOWLUMA_WEBUI_HOST = '127.0.0.1'
        SNOWLUMA_WEBUI_PORT = [string]$info.webUiPort
        SNOWLUMA_WEBUI_TLS = 'false'
        SNOWLUMA_HOOK_AUTOLOAD = 'false'
        SNOWLUMA_HOOK_AUTOLOAD_ALL = '0'
        SNOWLUMA_ACCEPT_EULA = 'false'
        SNOWLUMA_ACCEPT_PRIVACY = 'false'
        SNOWLUMA_DEV_MODE = $null
        SNOWLUMA_DEV_NO_NATIVE = $null
        SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD = $null
        SNOWLUMA_LOG_DIR = (Join-Path $info.snowlumaHome 'logs')
    }
    $previous = @{}
    try {
        foreach ($name in $variables.Keys) {
            $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
            [Environment]::SetEnvironmentVariable($name, $variables[$name], 'Process')
        }
        return Start-Process -FilePath $info.snowlumaNode -ArgumentList ('"' + $info.snowlumaEntry + '"') `
            -WorkingDirectory $info.snowlumaHome -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $info.snowlumaHome 'gateway.out.log') `
            -RedirectStandardError (Join-Path $info.snowlumaHome 'gateway.err.log')
    } finally {
        foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
    }
}

function Start-ProjectElectron($info) {
    $previousDev = $env:VITE_DEV
    $previousNodeMode = $env:ELECTRON_RUN_AS_NODE
    $previousPath = $env:Path
    try {
        Remove-Item Env:VITE_DEV,Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
        $env:Path = $portableNode + ';' + $env:Path
        Start-Process -FilePath $info.electron -ArgumentList ('"' + $projectRoot + '"') `
            -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $info.snowlumaHome 'furina.out.log') `
            -RedirectStandardError (Join-Path $info.snowlumaHome 'furina.err.log')
    } finally {
        $env:VITE_DEV = $previousDev
        $env:ELECTRON_RUN_AS_NODE = $previousNodeMode
        $env:Path = $previousPath
    }
}

$mutex = $null
$ownsMutex = $false
try {
    $info = Invoke-LauncherHelper 'inspect'
    foreach ($file in @($info.snowlumaNode, $info.snowlumaEntry, $info.electron)) {
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw ('找不到启动文件 ' + $file) }
    }
    if ($info.openQQ -and -not (Test-Path -LiteralPath $info.qqExecutable -PathType Leaf)) {
        throw '找不到 QQ 客户端，请检查 qq-launcher.json 中的 qqExecutable。'
    }
    $url = 'http://127.0.0.1:{0}/' -f $info.webUiPort
    if ($DryRun) {
        [pscustomobject]@{
            Gateway = 'SnowLuma'; WebUI = $url; OneBotPort = $info.oneBotPort; BotQQ = $info.botQQ
            Mode = $info.mode; NeedsBuild = [bool]$info.needsBuild; Groups = (@($info.allowedGroups) -join ',')
            Home = $info.snowlumaHome
        } | Format-List
        exit 0
    }
    $mutex = [Threading.Mutex]::new($false, ('Local\FurinaSnowLuma-' + [string]$info.webUiPort))
    try { $ownsMutex = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { Write-Host '一键启动已在运行。'; exit 0 }

    Write-Host '[1/3] 检查 SnowLuma 管理服务。'
    $web = Invoke-LauncherHelper 'webui'
    if (-not $web.reachable) {
        $listeners = @(netstat.exe -ano -p tcp | Where-Object {
            $_ -match ('^\s*TCP\s+\S+:(' + $info.webUiPort + '|' + $info.oneBotPort + ')\s+\S+:0\s+')
        })
        if ($listeners.Count) { throw 'SnowLuma 所需端口已被占用。请检查管理端口和 OneBot 端口。' }
        $null = Invoke-LauncherHelper 'prepare-snowluma'
        $gateway = Start-SnowLuma $info
        $webDeadline = (Get-Date).AddSeconds(25)
        do {
            Start-Sleep -Milliseconds 750
            $web = Invoke-LauncherHelper 'webui'
            if ($gateway.HasExited) { throw ('SnowLuma 启动退出，请查看 ' + (Join-Path $info.snowlumaHome 'gateway.err.log')) }
        } until ($web.reachable -or (Get-Date) -ge $webDeadline)
        if (-not $web.reachable) { throw ('SnowLuma 管理页未响应，请查看 ' + $info.snowlumaHome) }
    }
    Write-Host ('SnowLuma 管理页已就绪 ' + $url)

    Write-Host '[2/3] 检查机器人 QQ 登录和 OneBot 鉴权。'
    $backend = Invoke-LauncherHelper 'onebot'
    if ($backend.reason -eq 'BOT_ACCOUNT_MISMATCH' -or $backend.reason -eq 'WRONG_PROVIDER') {
        throw 'OneBot 返回的账号或网关不匹配，请核对端口和机器人 QQ 号。'
    }
    if ($OpenGateway -or -not $backend.ready) {
        try { Start-Process -FilePath $url -WindowStyle Normal }
        catch { Write-Host ('请在浏览器打开 ' + $url) -ForegroundColor Yellow }
    }
    if ($info.openQQ) {
        $qq = @(Get-Process -Name QQ -ErrorAction SilentlyContinue | Where-Object Path -eq $info.qqExecutable)
        if (-not $qq.Count) {
            try { Start-Process -FilePath $info.qqExecutable -WorkingDirectory (Split-Path $info.qqExecutable -Parent) -WindowStyle Normal }
            catch { Write-Host ('请手动打开 QQ ' + $info.qqExecutable) -ForegroundColor Yellow }
        }
    }
    if (-not $backend.ready) {
        Write-Host ('请在 QQ 登录机器人 ' + $info.botQQ + '，然后到 SnowLuma 的进程页加载对应 QQ 进程。') -ForegroundColor Yellow
        Write-Host ('首次进入管理页，在本机查看初始密码 ' + (Join-Path $info.snowlumaHome 'gateway.out.log')) -ForegroundColor Yellow
        $loginDeadline = (Get-Date).AddSeconds([int]$info.startupTimeoutSeconds)
        do {
            Start-Sleep -Seconds 3
            $backend = Invoke-LauncherHelper 'onebot'
            if ($backend.reason -eq 'BOT_ACCOUNT_MISMATCH' -or $backend.reason -eq 'WRONG_PROVIDER') {
                throw 'OneBot 返回的账号或网关不匹配，请核对端口和机器人 QQ 号。'
            }
        } until ($backend.ready -or (Get-Date) -ge $loginDeadline)
        if (-not $backend.ready) {
            throw ('机器人账号尚未通过 SnowLuma 鉴权（' + $backend.reason + '）。完成 QQ 登录和进程加载后再运行此入口。')
        }
    }
    Write-Host 'SnowLuma OneBot 鉴权通过，机器人 QQ 在线。' -ForegroundColor Green

    Write-Host '[3/3] 检查 Furina Agent。'
    $running = @(Get-ProjectElectronMain $info)
    if ($Rebuild -or $info.needsBuild) {
        if ($running.Count) { throw '源码已更新。请先从托盘退出旧桌宠，如在开发终端运行则按 Ctrl+C，再运行一键启动。' }
        $npm = Join-Path $portableNode 'npm.cmd'
        if (-not (Test-Path -LiteralPath $npm)) { $npm = (Get-Command npm.cmd).Source }
        $previousPath = $env:Path
        Push-Location -LiteralPath $projectRoot
        try {
            $env:Path = $portableNode + ';' + $env:Path
            & $npm run build
            if ($LASTEXITCODE -ne 0) { throw '构建失败，请查看上方编译错误。' }
        } finally { Pop-Location; $env:Path = $previousPath }
        $null = Invoke-LauncherHelper 'mark-built'
        $info = Invoke-LauncherHelper 'inspect'
    }
    $agent = $null
    $retried = $false
    if (-not $running.Count) {
        New-Item -ItemType Directory -Path $info.snowlumaHome -Force | Out-Null
        Write-Host '正在启动芙宁娜桌宠主进程。'
        $agent = Start-ProjectElectron $info
    }
    $agentDeadline = (Get-Date).AddSeconds(40)
    while (($readiness = Get-AgentReadiness $info) -ne 'READY') {
        if ($agent -and $agent.HasExited -and -not @(Get-ProjectElectronMain $info).Count) {
            if ($retried) { throw ('桌宠进程启动后退出，退出码 ' + $agent.ExitCode + '。请查看 ' + (Join-Path $info.snowlumaHome 'furina.err.log')) }
            $retried = $true
            Write-Host ('桌宠首次启动退出，正在重试，退出码 ' + $agent.ExitCode) -ForegroundColor Yellow
            $agent = Start-ProjectElectron $info
        }
        if ((Get-Date) -ge $agentDeadline) {
            $hint = if ($readiness -eq '桌宠正在运行旧版本') { '请从托盘退出桌宠后重新运行。' }
                elseif ($readiness -eq '桌宠尚未加载当前 QQ 配置' -or $readiness -eq '桌宠已运行，正等待 OneBot 连接') { '请在桌宠控制台点“重新连接”。' }
                else { '请查看桌宠启动日志。' }
            throw ('Furina Agent 未就绪：' + $readiness + '。' + $hint + ' 日志目录 ' + $info.snowlumaHome)
        }
        Start-Sleep -Seconds 2
    }
    Write-Host 'Furina Agent 已连接 SnowLuma。请在白名单群里 @芙宁娜 /qq-status 验收。' -ForegroundColor Green
    exit 0
} catch {
    Write-Host ('启动未完成：' + $_.Exception.Message) -ForegroundColor Red
    exit 1
} finally {
    if ($ownsMutex) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
}
