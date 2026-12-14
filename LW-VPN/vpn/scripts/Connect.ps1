# ============================================================================
#  LW-VPN — подключение к VPN (VLESS + REALITY через подписку)
#  Запускается из Launcher.ps1 во внешнем процессе powershell.exe.
#  Коды выхода: 0 — подключено (Xray остаётся работать), 1 — ошибка.
# ============================================================================
param(
    [string]$VpnDir = '',
    [int]$SocksPort = 0,
    [string]$PreferredKey = '',
    [string]$LogDir = '',
    [switch]$ForceRefresh,
    [switch]$Fresh
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\lib\Common.ps1')

# Папка VPN: скрипт лежит в <LW-VPN>\vpn\scripts, значит <LW-VPN>\vpn — на один уровень выше.
# Так пути можно не передавать через командную строку (пробелы/кириллица не сломают вызов).
if (-not $VpnDir) { $VpnDir = Split-Path -Parent $PSScriptRoot }
if (-not $PreferredKey -and $env:LWVPN_PREFERRED_KEY) { $PreferredKey = [string]$env:LWVPN_PREFERRED_KEY }
if (-not $LogDir) { $LogDir = Join-Path $VpnDir 'logs' }
if (-not (Test-Path -LiteralPath $LogDir)) { [void](New-Item -ItemType Directory -Force -Path $LogDir) }
$runtimeDir = Join-Path $VpnDir 'runtime'
if (-not (Test-Path -LiteralPath $runtimeDir)) { [void](New-Item -ItemType Directory -Force -Path $runtimeDir) }

$xrayExe = Join-Path $VpnDir 'xray.exe'
if (-not (Test-Path -LiteralPath $xrayExe)) {
    Write-Host ('Не найден xray.exe в папке ' + $VpnDir) -ForegroundColor Red
    Write-Host 'Запусти «6 - Установить или обновить компоненты.cmd» — он сам скачает xray.exe.' -ForegroundColor Yellow
    exit 1
}

# В прошлом запуске Xray мог остаться висеть (например, браузер закрыли аварийно) — убираем.
[void](Stop-OurXray -VpnDir $VpnDir)
foreach ($f in @('runtime\active.json', 'runtime\xray.pid')) {
    $fp = Join-Path $VpnDir $f
    try { if (Test-Path -LiteralPath $fp) { Remove-Item -LiteralPath $fp -Force } } catch { }
}

# --- Список серверов из подписки --------------------------------------------
$links = @()
$subErr = $null
try {
    $links = @(Get-SubscriptionLinks -VpnDir $VpnDir -ForceRefresh:$ForceRefresh)
} catch {
    $subErr = $_.Exception.Message
}
if ($links.Count -eq 0) {
    if ($subErr) { Write-Host ('Не удалось получить подписку: ' + $subErr) -ForegroundColor Red }
    else { Write-Host 'Список серверов пуст. Запусти «2 - Обновить подписку.cmd» и вставь ссылку на подписку.' -ForegroundColor Red }
    exit 1
}

$servers = @(Get-RealityServers -Links $links)
if ($servers.Count -eq 0) {
    $reasons = @{}
    $i = 0
    foreach ($l in $links) {
        $i++
        $s = Parse-VlessLink -Link $l -Index $i
        if ($null -eq $s) { $reasons['нераспознанная ссылка'] = 1 + [int]$reasons['нераспознанная ссылка'] }
        elseif (-not $s.Supported) { $reasons[$s.Reason] = 1 + [int]$reasons[$s.Reason] }
    }
    $parts = @()
    foreach ($k in $reasons.Keys) { $parts += ($k + ' x' + $reasons[$k]) }
    Write-Host ('В подписке ' + $links.Count + ' ссылок, но ни одной поддерживаемой VLESS+REALITY (tcp). Причины: ' + ($parts -join '; ')) -ForegroundColor Red
    $stubNames = @(Get-SubscriptionStubNames -Links $links)
    if ($stubNames.Count -gt 0) {
        Write-Host ('Похоже, панель отдала заглушку: ' + ($stubNames -join ' | ')) -ForegroundColor Yellow
        Write-Host 'Укажи HWID (x-hwid) из Happ/INCY: запусти «2 - Обновить подписку.cmd» и введи его, либо впиши в vpn\hwid.txt.' -ForegroundColor Yellow
    }
    exit 1
}

# --- Порядок кандидатов: закреплённый -> последний рабочий -> остальные -----
$pinnedMissing = $false
$pinnedFailed = $false
$state0 = Get-State -VpnDir $VpnDir

$fallback = @()
$used = @{}
if ($state0.lastWorkingKey) {
    $m = @($servers | Where-Object { $_.Key -eq $state0.lastWorkingKey })
    if ($m.Count -gt 0) {
        $fallback += $m[0]
        $used[$m[0].Key] = $true
    }
}
foreach ($s in $servers) {
    if ($PreferredKey -and $s.Key -eq $PreferredKey) { continue }   # закреплённый не дублируем
    if ($used.ContainsKey($s.Key)) { continue }
    $fallback += $s
    $used[$s.Key] = $true
}
if ($Fresh -and $fallback.Count -gt 1) {
    # При -Fresh переворачиваем хвост списка, чтобы перебор шёл с конца подписки
    # (последний рабочий сервер при этом остаётся первым в очереди).
    $first = $fallback[0]
    $rest = @($fallback | Select-Object -Skip 1)
    [array]::Reverse($rest)
    $fallback = @($first) + $rest
}

$tryList = @()
if ($PreferredKey) {
    $p = @($servers | Where-Object { $_.Key -eq $PreferredKey })
    if ($p.Count -gt 0) {
        $tryList += $p[0]
    } else {
        $pinnedMissing = $true
        # Закреплённого сервера больше нет в подписке — снимаем закрепление
        $st = Get-State -VpnDir $VpnDir
        if ($st.pinnedKey -eq $PreferredKey) {
            $st.pinnedKey = $null
            Save-State -VpnDir $VpnDir -State $st
        }
    }
}
$tryList += $fallback
if ($tryList.Count -eq 0) { $tryList = $servers }

# --- Свободный локальный порт для SOCKS5 ------------------------------------
$socks = $SocksPort
if ($socks -le 0) {
    $socks = Get-FreeSocksPort -Preferred 10808
} elseif (Test-TcpPortInUse -Port $socks) {
    $alt = Get-FreeSocksPort -Preferred 10808
    if ($alt -le 0) {
        Write-Host 'Не удалось найти свободный локальный порт для SOCKS (порты 10808–10832 заняты).' -ForegroundColor Red
        exit 1
    }
    Write-Host ('Локальный порт ' + $socks + ' занят другой программой — использую ' + $alt + '.') -ForegroundColor Yellow
    $socks = $alt
}
if ($socks -le 0) {
    Write-Host 'Не удалось найти свободный локальный порт для SOCKS (порты 10808–10832 заняты).' -ForegroundColor Red
    exit 1
}

# --- Перебор серверов -------------------------------------------------------
$cfgPath = Join-Path $runtimeDir 'config.json'
$stdoutLog = Join-Path $LogDir 'xray-stdout.log'
$stderrLog = Join-Path $LogDir 'xray-stderr.log'
$errorLog = Join-Path $LogDir 'xray-error.log'
$tried = @()
$lastDetail = ''
$attempt = 0

foreach ($srv in $tryList) {
    $attempt++
    $tried += $srv.Name
    Write-Host -NoNewline ('  Пробую: ' + $srv.Name + ' (' + $srv.Host + ':' + $srv.Port + ') ... ')

    $cfgObj = New-XrayConfigObject -Server $srv -SocksPort $socks -ErrorLogPath 'logs\xray-error.log'
    $json = [string](ConvertTo-Json -InputObject $cfgObj -Depth 12)
    Write-Utf8NoBom -Path $cfgPath -Text $json

    foreach ($lf in @($stdoutLog, $stderrLog, $errorLog)) {
        try { if (Test-Path -LiteralPath $lf) { Remove-Item -LiteralPath $lf -Force } } catch { }
    }

    $proc = $null
    $ip = $null
    $failReason = 'процесс Xray не запустился'
    try {
        $proc = Start-XrayProcess -XrayExe $xrayExe -WorkDir $VpnDir -StdOutLog $stdoutLog -StdErrLog $stderrLog
    } catch {
        $proc = $null
        $failReason = 'не запустился: ' + $_.Exception.Message
    }
    if ($proc) {
        $listening = Wait-TcpListen -Port $socks -TimeoutMs 4000 -Process $proc
        if (-not $listening) {
            $d = Get-XrayFailureDetail -LogDir $LogDir
            if ($d) { $failReason = 'ошибка запуска (' + $d + ')' } else { $failReason = 'процесс не открыл локальный порт' }
        } else {
            $ip = Get-VpnExitIp -SocksPort $socks -TimeoutMs 12000
            if (-not $ip) {
                $failReason = 'локальный порт открыт, но через VPN нет ответа (сервер недоступен?)'
            }
        }
    }

    if ($ip) {
        # УСПЕХ
        Write-Host 'ОК' -ForegroundColor Green
        $state = Get-State -VpnDir $VpnDir
        $state.lastWorkingKey = $srv.Key
        Save-State -VpnDir $VpnDir -State $state
        Write-Utf8NoBom -Path (Join-Path $runtimeDir 'xray.pid') -Text ([string]$proc.Id)
        $active = [ordered]@{
            pid        = $proc.Id
            key        = $srv.Key
            name       = $srv.Name
            host       = $srv.Host
            port       = [int]$srv.Port
            socksPort  = $socks
            exitIp     = $ip
            startedUtc = [DateTime]::UtcNow.ToString('o')
        }
        Write-Utf8NoBom -Path (Join-Path $runtimeDir 'active.json') -Text ([string](ConvertTo-Json -InputObject $active))
        exit 0
    }

    Write-Host ('не вышло: ' + $failReason) -ForegroundColor Yellow
    $lastDetail = $failReason
    if ($proc) { Stop-ProcessSafe -Process $proc }
    # Даём ОС время освободить локальный порт перед следующей попыткой
    $swPort = [System.Diagnostics.Stopwatch]::StartNew()
    while ($swPort.ElapsedMilliseconds -lt 1000 -and (Test-TcpPortInUse -Port $socks)) { Start-Sleep -Milliseconds 80 }

    if ($PreferredKey -and $attempt -eq 1 -and $srv.Key -eq $PreferredKey) {
        $pinnedFailed = $true
        if ($tryList.Count -gt 1) {
            Write-Host '  Закреплённый сервер не ответил — пробую остальные и снимаю закрепление.' -ForegroundColor Yellow
            $st = Get-State -VpnDir $VpnDir
            if ($st.pinnedKey -eq $PreferredKey) { $st.pinnedKey = $null; Save-State -VpnDir $VpnDir -State $st }
        }
    }
}

Write-Host ('Не удалось подключиться ни к одному серверу (проверено ' + $tryList.Count + ': ' + ($tried -join ', ') + '). Последняя ошибка: ' + $lastDetail + ' Логи: ' + $LogDir) -ForegroundColor Red
# Последние строки лога Xray (если есть) — по ним видно, почему сервер не пустил
foreach ($lg in @('xray-stderr.log', 'xray-error.log')) {
    $lp = Join-Path $LogDir $lg
    if (Test-Path -LiteralPath $lp) {
        try {
            $lines = @([System.IO.File]::ReadAllLines($lp) | Where-Object { $_.Trim().Length -gt 0 })
            if ($lines.Count -gt 0) {
                Write-Host ('  ' + $lg + ':') -ForegroundColor DarkGray
                $from = [Math]::Max(0, $lines.Count - 4)
                for ($li = $from; $li -lt $lines.Count; $li++) {
                    $ln = $lines[$li].Trim()
                    if ($ln.Length -gt 200) { $ln = $ln.Substring(0, 200) + '...' }
                    Write-Host ('    ' + $ln) -ForegroundColor DarkGray
                }
            }
        } catch { }
    }
}
exit 1
