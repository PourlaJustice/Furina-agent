param(
    [switch]$DryRun,
    [switch]$Rebuild,
    [switch]$RestartNapCat,
    [string]$ProjectDirectory = $PSScriptRoot
)
$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath($ProjectDirectory).TrimEnd('\')
$helperFile = Join-Path $PSScriptRoot 'scripts\qq-launcher-helper.cjs'
$portableNode = Join-Path $projectRoot 'node-portable'
$nodeExe = Join-Path $portableNode 'node.exe'
if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) {
    $nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
}
$script:launcherLog = ''
$script:openedLogin = $false

function Write-ProgressLine([string]$message, [string]$color = 'Cyan') {
    Write-Host $message -ForegroundColor $color
    if ($script:launcherLog) {
        Add-Content -LiteralPath $script:launcherLog -Value ((Get-Date -Format 'HH:mm:ss') + ' ' + $message) -Encoding UTF8
    }
}

function Invoke-LauncherHelper([string]$operation) {
    $lines = @(& $nodeExe $helperFile $operation $projectRoot)
    $result = ($lines -join "`n") | ConvertFrom-Json
    if ($result.ok -eq $false) {
        $hints = @{
            QQ_DISABLED = '请将qq-bot.json中的enabled设为true。'
            QQ_MODE_INVALID = 'qq-bot.json中的mode不正确。'
            ONEBOT_TOKEN_EMPTY = '请填写与NapCat WS服务端一致的Token。'
            ONEBOT_URL_INVALID = 'qq-bot.json需要本机正向WS根地址。'
            BOT_ACCOUNT_NOT_UNIQUE = '无法唯一识别机器人QQ号，请在qq-launcher.json中填写botQQ。'
            CONFIG_OR_FILES_INVALID = '请检查qq-launcher.json、NapCat安装目录及版本配置。'
            GROUPS_EMPTY = '请在qq-bot.json中填写群白名单。'
        }
        $hint = $hints[[string]$result.reason]
        if (-not $hint) { $hint = '启动配置检查失败，代码：' + [string]$result.reason }
        throw $hint
    }
    return $result
}

function Get-ComponentProcesses([string]$kind, $info) {
    $items = @(Get-CimInstance Win32_Process -Filter "Name='QQ.exe' OR Name='NapCatWinBootMain.exe' OR Name='electron.exe'" -ErrorAction Stop)
    if ($kind -eq 'app') {
        return @($items | Where-Object {
            $_.ExecutablePath -and $_.ExecutablePath.Equals([string]$info.electron, [System.StringComparison]::OrdinalIgnoreCase) -and
            $_.CommandLine -notmatch '(?:^|\s)--type='
        })
    }
    $prefix = ([string]$info.napcatDirectory).TrimEnd('\') + '\'
    return @($items | Where-Object {
        $_.Name -in @('QQ.exe', 'NapCatWinBootMain.exe') -and $_.ExecutablePath -and
        $_.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)
    })
}

function Stop-ProjectNapCat($info) {
    $targetRoot = [IO.Path]::GetFullPath([string]$info.napcatDirectory).TrimEnd('\')
    if ($targetRoot -eq [IO.Path]::GetPathRoot($targetRoot).TrimEnd('\') -or
        -not (Test-Path -LiteralPath (Join-Path $targetRoot 'NapCatWinBootMain.exe') -PathType Leaf)) {
        throw 'NapCat目标目录校验失败，未结束任何进程。'
    }
    $prefix = $targetRoot + '\'
    $targets = @(Get-ComponentProcesses 'napcat' $info)
    # Validate all targets before stopping any of them. Ordinary QQ is outside this directory.
    foreach ($item in $targets) {
        if (-not $item.ExecutablePath -or $item.Name -notin @('QQ.exe', 'NapCatWinBootMain.exe') -or
            -not ([IO.Path]::GetFullPath($item.ExecutablePath).StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase))) {
            throw 'NapCat进程路径校验失败，未结束任何进程。'
        }
    }
    $ids = @($targets | ForEach-Object { [int]$_.ProcessId })
    $targets = @($targets | Sort-Object @{ Expression = { if ($ids -contains [int]$_.ParentProcessId) { 1 } else { 0 } } })
    foreach ($item in $targets) {
        Write-ProgressLine ('仅结束NapCat目录进程：' + $item.Name + ' PID=' + $item.ProcessId) 'Yellow'
        Stop-Process -Id ([int]$item.ProcessId) -Force -ErrorAction Stop
    }
    if ($targets.Count) { Start-Sleep -Seconds 2 }
    if (@(Get-ComponentProcesses 'napcat' $info).Count) { throw 'NapCat进程仍未退出，已停止，避免重复启动。' }
}

function Start-BackgroundComponent([string]$exe, [string]$argument, [string]$directory, [string]$outputLog, [string]$errorLog) {
    foreach ($value in @($exe, $argument, $outputLog, $errorLog)) {
        if ($value -match '["\r\n%]') { throw '启动路径包含不支持的引号、换行或百分号，请检查路径配置。' }
    }
    # 重定向由独立cmd进程持有；启动窗口退出后日志仍可持续写入。
    $command = '""{0}" "{1}" 1>>"{2}" 2>>"{3}""' -f $exe, $argument, $outputLog, $errorLog
    return Start-Process -FilePath 'cmd.exe' -ArgumentList @('/d', '/v:off', '/s', '/c', $command) -WorkingDirectory $directory -WindowStyle Hidden -PassThru
}

function Open-NapCatLogin($info) {
    if ($script:openedLogin) { return }
    $config = Get-Content -LiteralPath (Join-Path $info.napcatConfigDirectory 'webui.json') -Raw | ConvertFrom-Json
    $url = 'http://127.0.0.1:{0}/webui/?token={1}' -f $config.port, [uri]::EscapeDataString([string]$config.token)
    Start-Process -FilePath $url -WindowStyle Normal
    $script:openedLogin = $true
    Write-ProgressLine '已打开NapCat管理页；如提示登录，请用机器人账号扫码确认。' 'Yellow'
}

function Test-AgentReady($info, $processes) {
    if (-not (Test-Path -LiteralPath $info.runtimeFile -PathType Leaf)) { return $false }
    try {
        $state = Get-Content -LiteralPath $info.runtimeFile -Raw | ConvertFrom-Json
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $hasProcess = @($processes | Where-Object { [int]$_.ProcessId -eq [int]$state.pid }).Count -gt 0
        if ($info.conversationVersion -eq 2 -and ($state.conversationVersion -ne 2 -or $state.configStamp -ne $info.qqConfigStamp)) { return $false }
        return $hasProcess -and $state.connected -eq $true -and $state.mode -eq $info.mode -and
            ($now - [double]$state.updatedAt) -ge 0 -and ($now - [double]$state.updatedAt) -lt 45000 -and
            [Math]::Abs([double]$state.moduleStamp - [double]$info.qqModuleStamp) -lt 1
    } catch { return $false }
}

$mutex = $null
$ownsMutex = $false
try {
    Write-ProgressLine '[1/6] 检查路径、机器人配置和构建状态……'
    $info = Invoke-LauncherHelper 'inspect'
    foreach ($requiredFile in @($info.napcatBoot, $info.electron)) {
        if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) { throw ('文件不存在：' + $requiredFile) }
    }
    if ($info.openQQ -and -not (Test-Path -LiteralPath $info.qqExecutable -PathType Leaf)) {
        throw '未找到普通QQ客户端，请修改qq-launcher.json里的qqExecutable。'
    }
    if ($DryRun) {
        Write-Host '检查通过：配置可读取，NapCat、便携Node、Electron与普通QQ均已定位。'
        [pscustomobject]@{
            Project = $projectRoot; NapCat = $info.napcatDirectory; QQ = $info.qqExecutable
            Mode = $info.mode; NeedsBuild = [bool]$info.needsBuild
            NapCatSingleProcess = [bool]$info.napcatSingleProcess; RestartNapCatRequested = [bool]$RestartNapCat
            Groups = (@($info.allowedGroups) -join ','); DryRun = $true
        } | Format-List
        Write-Host 'DryRun完成：未启动程序、未连接网络、未修改运行数据。'
        exit 0
    }

    $hashAlgorithm = [System.Security.Cryptography.SHA256]::Create()
    try { $rootHash = ([BitConverter]::ToString($hashAlgorithm.ComputeHash([Text.Encoding]::UTF8.GetBytes($projectRoot)))).Replace('-', '').Substring(0,16) }
    finally { $hashAlgorithm.Dispose() }
    $mutex = [System.Threading.Mutex]::new($false, ('Local\FurinaQQLauncher-' + $rootHash))
    try { $ownsMutex = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { Write-ProgressLine '另一个一键启动任务正在执行，请稍候。' 'Yellow'; exit 0 }
    $runtimeDirectory = Join-Path $env:LOCALAPPDATA ('FurinaQQLauncher\' + $rootHash)
    New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $script:launcherLog = Join-Path $runtimeDirectory ('launcher-' + $stamp + '.log')
    $appOut = Join-Path $runtimeDirectory ('app-' + $stamp + '.log')
    $appErr = Join-Path $runtimeDirectory ('app-' + $stamp + '.err.log')
    $napcatOut = Join-Path $runtimeDirectory ('napcat-' + $stamp + '.log')
    $napcatErr = Join-Path $runtimeDirectory ('napcat-' + $stamp + '.err.log')
    Write-ProgressLine ('本次日志目录：' + $runtimeDirectory)
    $appProcesses = @(Get-ComponentProcesses 'app' $info)

    if ($Rebuild -or $info.needsBuild) {
        if ($appProcesses.Count -gt 0) {
            throw '需要构建新版代码，但旧桌宠仍在运行。请从托盘退出桌宠并结束旧npm run dev，再双击此入口。'
        }
        Write-ProgressLine '[2/6] 首次运行或代码有更新，正在构建；后续无更新会跳过……'
        $previousPath = $env:Path
        try {
            $env:Path = $portableNode + ';' + $env:Path
            Push-Location -LiteralPath $projectRoot
            try {
                $npmExe = Join-Path $portableNode 'npm.cmd'
                if (-not (Test-Path -LiteralPath $npmExe)) { $npmExe = (Get-Command npm.cmd).Source }
                & $npmExe run build
                if ($LASTEXITCODE -ne 0) { throw '构建失败，请查看上方编译错误。' }
            } finally { Pop-Location }
        } finally { $env:Path = $previousPath }
        $null = Invoke-LauncherHelper 'mark-built'
        $info = Invoke-LauncherHelper 'inspect'
    } else { Write-ProgressLine '[2/6] 构建产物是最新的，跳过编译。' }

    Write-ProgressLine '[3/6] 检查并启动NapCat……'
    if ($RestartNapCat) { Stop-ProjectNapCat $info }
    if ($info.napcatSingleProcess) { Write-ProgressLine 'NapCat单进程兼容选项已开启（仅对本次新启动的进程生效）。' 'Yellow' }
    $backend = Invoke-LauncherHelper 'onebot'
    if (-not $backend.ready) {
        if ($backend.reason -eq 'BOT_ACCOUNT_MISMATCH') { throw 'WS接口登录的账号不是配置的机器人账号，请检查NapCat。' }
        $napcatProcesses = @(Get-ComponentProcesses 'napcat' $info)
        if ($napcatProcesses.Count -eq 0) {
            $previousSingle = $env:NAPCAT_DISABLE_MULTI_PROCESS
            try {
                if ($info.napcatSingleProcess) { $env:NAPCAT_DISABLE_MULTI_PROCESS = '1' }
                $napcatProcess = Start-BackgroundComponent $info.napcatBoot ([string]$info.botQQ) $info.napcatDirectory $napcatOut $napcatErr
                Write-ProgressLine ('NapCat启动请求已提交，PID=' + $napcatProcess.Id)
            } finally {
                if ($null -eq $previousSingle) { Remove-Item Env:NAPCAT_DISABLE_MULTI_PROCESS -ErrorAction SilentlyContinue }
                else { $env:NAPCAT_DISABLE_MULTI_PROCESS = $previousSingle }
            }
        } else { Write-ProgressLine '检测到NapCat正在运行，将复用当前进程。' }
    } else { Write-ProgressLine 'NapCat账号在线且WS鉴权成功。' }

    Write-ProgressLine '[4/6] 检查并启动桌宠、QQ Agent和现有MCP服务……'
    $appProcesses = @(Get-ComponentProcesses 'app' $info)
    $reusingApp = $appProcesses.Count -gt 0
    if ($appProcesses.Count -eq 0) {
        $previousDev = $env:VITE_DEV
        $previousNodeMode = $env:ELECTRON_RUN_AS_NODE
        $previousPath = $env:Path
        try {
            Remove-Item Env:VITE_DEV -ErrorAction SilentlyContinue
            Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
            $env:Path = $portableNode + ';' + $env:Path
            $appProcess = Start-BackgroundComponent $info.electron $projectRoot $projectRoot $appOut $appErr
        } finally {
            if ($null -eq $previousDev) { Remove-Item Env:VITE_DEV -ErrorAction SilentlyContinue } else { $env:VITE_DEV = $previousDev }
            if ($null -eq $previousNodeMode) { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue } else { $env:ELECTRON_RUN_AS_NODE = $previousNodeMode }
            $env:Path = $previousPath
        }
    } elseif (-not (Test-AgentReady $info $appProcesses)) {
        Write-ProgressLine '已有桌宠进程，正在等待它报告QQ连接状态；旧版本需要先从托盘退出。' 'Yellow'
    } else { Write-ProgressLine '桌宠和QQ Agent已就绪，复用当前进程。' }

    Write-ProgressLine '[5/6] 等待QQ登录、WS鉴权及Agent连接就绪……'
    $waitStarted = Get-Date
    $deadline = $waitStarted.AddSeconds([int]$info.startupTimeoutSeconds)
    $ready = $false
    $lastUiProbe = $waitStarted.AddSeconds(-10)
    $noQrSince = $null
    while ((Get-Date) -lt $deadline) {
        $backend = Invoke-LauncherHelper 'onebot'
        $appProcesses = @(Get-ComponentProcesses 'app' $info)
        if ($backend.ready -and (Test-AgentReady $info $appProcesses)) { $ready = $true; break }
        if ($backend.reason -eq 'BOT_ACCOUNT_MISMATCH') { throw 'WS接口的QQ账号不匹配，已停止就绪检查。' }
        if (-not $backend.ready -and ((Get-Date) - $lastUiProbe).TotalSeconds -ge 8 -and ((Get-Date) - $waitStarted).TotalSeconds -ge 6) {
            $lastUiProbe = Get-Date
            $webui = Invoke-LauncherHelper 'webui'
            if ($webui.reachable -and -not $webui.ready) {
                Open-NapCatLogin $info
                if (-not $webui.hasQRCode -and $webui.phase -in @('waiting_qrcode', 'generating_qrcode', 'offline')) {
                    if ($null -eq $noQrSince) {
                        $noQrSince = Get-Date
                        Write-ProgressLine '管理页可访问，但QQ登录服务尚未返回二维码；正在检查，页面里的模糊图不是可扫码的二维码。' 'Yellow'
                    }
                    if (((Get-Date) - $noQrSince).TotalSeconds -ge 45) {
                        throw 'QQ登录服务持续45秒未生成二维码。请关闭本窗口，双击“一键修复QQ登录.bat”只重启本套NapCat；不要连续重复启动。'
                    }
                } else { $noQrSince = $null }
            } elseif ($webui.ready -and -not $backend.ready) {
                $noQrSince = $null
                Write-ProgressLine 'QQ已登录，但WS尚不可用；请在NapCat网络配置中确认正向WS已启用。' 'Yellow'
                Open-NapCatLogin $info
            }
        }
        if ($appProcesses.Count -eq 0 -and ((Get-Date) - $waitStarted).TotalSeconds -gt 10) {
            throw ('桌宠进程没有持续运行。请检查日志：' + $appErr)
        }
        if ($reusingApp -and $backend.ready -and ((Get-Date) - $waitStarted).TotalSeconds -gt 15 -and
            -not (Test-AgentReady $info $appProcesses)) {
            throw '现有桌宠未报告当前版本的QQ就绪状态。请从托盘退出旧桌宠，结束旧开发终端，再双击一键启动。'
        }
        Start-Sleep -Seconds 2
    }
    if (-not $ready) {
        throw ('等待超时。请确认NapCat登录、WS启用及旧桌宠已退出。日志目录：' + $runtimeDirectory)
    }

    $liveInfo = Invoke-LauncherHelper 'inspect'
    if ($liveInfo.runtime.capabilities) {
        $cap = $liveInfo.runtime.capabilities
        Write-ProgressLine ('V2能力：最近10条群消息；MCP工具=' + $cap.mcp.tools + '；表情=' + $cap.media.stickers + '；语音=' + $cap.media.voice + '；提醒调度=' + $cap.reminders)
        if (-not $cap.mcp.initialized) { Write-ProgressLine 'MCP仍在后台初始化，工具就绪后即可使用。' 'Yellow' }
        Write-ProgressLine '语音状态区分已配置、合成验证和QQ发送确认；手机播放请在群里验收。'
    }
    Write-ProgressLine '[6/6] 机器人已就绪，打开普通QQ客户端……' 'Green'
    if ($info.openQQ) { Start-Process -FilePath $info.qqExecutable -WorkingDirectory (Split-Path $info.qqExecutable -Parent) -WindowStyle Normal }
    if ($info.conversationVersion -eq 2) {
        Write-ProgressLine ('完成！进入群 ' + (@($info.allowedGroups) -join ' / ') + '，@或叫“芙宁娜”即可聊天；她也会适时自然接话。') 'Green'
    } else {
        Write-ProgressLine ('完成！进入群 ' + (@($info.allowedGroups) -join ' / ') + '，@芙宁娜即可聊天。') 'Green'
    }
    Write-ProgressLine '日常启动不需要再手动npm run dev。此窗口关闭后，后台进程继续运行。' 'Green'
    Start-Sleep -Seconds 3
    exit 0
} catch {
    Write-ProgressLine ('启动未完成：' + $_.Exception.Message) 'Red'
    if ($script:launcherLog) { Write-Host ('启动日志：' + $script:launcherLog) }
    exit 1
} finally {
    if ($ownsMutex -and $mutex) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
}
