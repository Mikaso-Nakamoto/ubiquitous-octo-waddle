# ============================================================================
#  LW-VPN — главный лаунчер: VPN (VLESS+REALITY) + портативный LibreWolf
#  Режимы:
#    (без ключей)  — подключить VPN, открыть LibreWolf, после закрытия браузера
#                    остановить VPN и почистить следы
#    -UpdateOnly   — обновить подписку и показать список серверов
#    -Test         — подключиться, показать выбранный сервер и внешний IP, отключиться
#    -Fresh        — не использовать сохранённые подсказки (перебрать все серверы)
#    -ReuseProxy   — тихий режим: если VPN уже поднят этим комплектом, просто
#                    открыть браузер и после его закрытия остановить VPN
# ============================================================================
param(
    [switch]$UpdateOnly,
    [switch]$Test,
    [switch]$Fresh,
    [switch]$ReuseProxy,
    [int]$SocksPort = 0
)
$ErrorActionPreference = 'Stop'
try { $Host.UI.RawUI.WindowTitle = 'LW-VPN — LibreWolf + VLESS/REALITY' } catch { }

$scriptDir = $PSScriptRoot
$vpnDir = Split-Path -Parent $scriptDir
$lwDir = Split-Path -Parent $vpnDir
$logDir = Join-Path $vpnDir 'logs'
$runtimeDir = Join-Path $vpnDir 'runtime'
$profileDir = Join-Path $lwDir 'Profiles\Default'
$portableExe = Join-Path $lwDir 'LibreWolf-Portable.exe'

. (Join-Path $scriptDir '..\lib\Common.ps1')

if (-not (Test-Path -LiteralPath $logDir)) { [void](New-Item -ItemType Directory -Force -Path $logDir) }
if (-not (Test-Path -LiteralPath $runtimeDir)) { [void](New-Item -ItemType Directory -Force -Path $runtimeDir) }

# ---------------------------------------------------------------- функции ---

function Write-SessionLog {
    param([string]$Text)
    try {
        $line = '[' + (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + '] ' + $Text + "`r`n"
        [System.IO.File]::AppendAllText((Join-Path $logDir 'launcher.log'), $line, (New-Object System.Text.UTF8Encoding($false)))
    } catch { }
}

function Get-ActiveProxy {
    # Возвращает active.json, если процесс Xray из этого комплекта реально жив
    # и слушает свой SOCKS-порт; иначе $null.
    $p = Join-Path $vpnDir 'runtime\active.json'
    if (-not (Test-Path -LiteralPath $p)) { return $null }
    try {
        $o = ConvertFrom-Json (Read-Utf8Text -Path $p)
    } catch { return $null }
    if (-not $o -or -not $o.pid -or -not $o.socksPort) { return $null }
    $proc = $null
    try { $proc = Get-Process -Id ([int]$o.pid) -ErrorAction SilentlyContinue } catch { }
    if (-not $proc) { return $null }
    $xrayExe = Join-Path $vpnDir 'xray.exe'
    try {
        if ($proc.Path -and (-not $proc.Path.Equals($xrayExe, [System.StringComparison]::OrdinalIgnoreCase))) { return $null }
    } catch { }
    if (-not (Test-TcpPortInUse -Port ([int]$o.socksPort))) { return $null }
    return $o
}

function Get-ActiveProxyInfo {
    $p = Join-Path $vpnDir 'runtime\active.json'
    try { return (ConvertFrom-Json (Read-Utf8Text -Path $p)) } catch { return $null }
}

function Close-Session {
    # Останавливает Xray этого комплекта и чистит файлы состояния.
    # user.js НЕ удаляется: браузер всегда настроен на локальный SOCKS (fail-closed),
    # так что без VPN он просто не выйдет в интернет напрямую.
    [void](Stop-OurXray -VpnDir $vpnDir)
    foreach ($f in @('runtime\active.json', 'runtime\xray.pid')) {
        $fp = Join-Path $vpnDir $f
        try { if (Test-Path -LiteralPath $fp) { Remove-Item -LiteralPath $fp -Force } } catch { }
    }
}

function Invoke-ConnectScript {
    # Запускает Connect.ps1 отдельным процессом PowerShell в ЭТОМ ЖЕ окне.
    # Пути скрипт вычисляет сам, поэтому через командную строку идут только числа
    # и ключи; "закреплённый сервер" (кириллица/кавычки в имени) передаётся через
    # переменную окружения.
    # ВАЖНО: нельзя вызывать через & — PowerShell перехватил бы весь вывод
    # Connect.ps1 (строки «Пробую: ...») в переменную вместе с кодом возврата,
    # пользователь ничего бы не увидел, а «$code -ne 0» сравнивал бы массив.
    # Поэтому дочерний процесс стартует напрямую и печатает в общую консоль.
    param([string]$PreferredKey = '', [switch]$ForceRefresh, [switch]$Fresh, [int]$Port = 0)
    $psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $connectScript = Join-Path $vpnDir 'scripts\Connect.ps1'
    # Arguments — это готовая командная строка, поэтому путь со скриптом сразу в кавычках.
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $connectScript + '"'))
    if ($ForceRefresh) { $argList += '-ForceRefresh' }
    if ($Fresh) { $argList += '-Fresh' }
    if ($Port -gt 0) { $argList += @('-SocksPort', [string]$Port) }
    $oldKey = $env:LWVPN_PREFERRED_KEY
    try {
        if ($PreferredKey) { $env:LWVPN_PREFERRED_KEY = $PreferredKey } else { $env:LWVPN_PREFERRED_KEY = '' }
        try {
            $psi = New-Object System.Diagnostics.ProcessStartInfo
            $psi.FileName = $psExe
            $psi.Arguments = ($argList -join ' ')
            $psi.UseShellExecute = $false
            $psi.CreateNoWindow = $false
            $p = [System.Diagnostics.Process]::Start($psi)
            $p.WaitForExit()
            return $p.ExitCode
        } catch {
            Write-Host ('  Не удалось запустить Connect.ps1: ' + $_.Exception.Message) -ForegroundColor Red
            return 1
        }
    } finally {
        if ($null -eq $oldKey) { Remove-Item Env:LWVPN_PREFERRED_KEY -ErrorAction SilentlyContinue }
        else { $env:LWVPN_PREFERRED_KEY = $oldKey }
    }
}

function Wait-LauncherPause {
    # Пауза в конце работы собственного окна лаунчера (запуск через «1 - Запуск ...cmd»),
    # чтобы пользователь успел прочитать сообщение. В режимах -Test/-UpdateOnly/-ReuseProxy
    # пауза не нужна: там окно держит .cmd-обёртка.
    param([int]$MaxSeconds = 0)
    if ($Test -or $UpdateOnly -or $ReuseProxy) { return }
    Write-Host ''
    if ($MaxSeconds -le 0) {
        Write-Host '  Нажмите Enter, чтобы закрыть окно...' -ForegroundColor DarkGray
        try { [void][Console]::ReadLine() } catch { }
        return
    }
    Write-Host ('  Окно закроется через ' + $MaxSeconds + ' сек. (или нажмите Enter)...') -ForegroundColor DarkGray
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.Elapsed.TotalSeconds -lt $MaxSeconds) {
        try {
            if ([Console]::KeyAvailable) {
                [void][Console]::ReadKey($true)
                return
            }
        } catch {
            Start-Sleep -Milliseconds 500
            if ($sw.Elapsed.TotalSeconds -ge $MaxSeconds) { return }
            continue
        }
        Start-Sleep -Milliseconds 200
    }
}

function Wait-BrowserClosed {
    # Ждёт, пока закроются все окна LibreWolf из этой папки (уже запущенного).
    # Возвращает $true, если браузер был замечен работающим.
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $browserSeen = $false
    $goneAt = $null
    while ($true) {
        $procs = @(Get-OurProcesses -Root $lwDir -Names @('librewolf.exe', 'LibreWolf-Portable.exe', 'LibreWolf-WinUpdater.exe'))
        if (@($procs | Where-Object { $_.Name -ieq 'librewolf.exe' }).Count -gt 0) {
            if (-not $browserSeen) {
                $browserSeen = $true
                if (-not $ReuseProxy) {
                    Write-Host ''
                    Write-Host '  LibreWolf запущен. Не закрывай это окно, пока работает браузер.' -ForegroundColor Green
                    Write-Host '  Когда закроешь все окна LibreWolf, VPN отключится автоматически.' -ForegroundColor DarkGray
                    Write-Host ''
                }
            }
            $goneAt = $null
        } elseif ($browserSeen) {
            if ($null -eq $goneAt) {
                $goneAt = [DateTime]::UtcNow
            } else {
                $quiet = ([DateTime]::UtcNow - $goneAt).TotalMilliseconds
                # Все процессы комплекта завершились и браузера нет 2,5 с — сессия окончена.
                if ($quiet -ge 2500 -and $procs.Count -eq 0) { break }
                # Браузера нет уже минуту (даже если WinUpdater/лаунчер зависли) — тоже заканчиваем.
                if ($quiet -ge 60000) { break }
            }
        } elseif ($sw.Elapsed.TotalSeconds -ge 45 -and $procs.Count -eq 0) {
            break   # браузер так и не появился, процессов комплекта нет
        } elseif ($sw.Elapsed.TotalSeconds -ge 900) {
            break   # 15 минут — пора заканчивать
        }
        Start-Sleep -Milliseconds 1000
    }
    return $browserSeen
}

function Start-BrowserSession {
    # Запускает LibreWolf-Portable.exe и ждёт, пока закроются все окна браузера.
    # Возвращает $true, если браузер был замечен запущенным.
    Write-Host ''
    Write-Host '  Запускаю LibreWolf...' -ForegroundColor Cyan
    Start-Process -FilePath $portableExe -WorkingDirectory $lwDir | Out-Null

    # LibreWolf Portable при выходе может перезапускать себя для обновления
    # (LibreWolf-WinUpdater остаётся в процессах) — пауза после исчезновения
    # librewolf.exe защищает от преждевременной остановки VPN.
    # Если WinUpdater скачивает обновление, браузер может появиться не сразу —
    # пока живы процессы комплекта, ждём до 15 минут.
    return (Wait-BrowserClosed)
}

# ============================================================================
#  Режим: только обновить подписку
# ============================================================================
if ($UpdateOnly) {
    Write-Host ''
    Write-Host '  Обновление подписки...' -ForegroundColor Cyan
    $subU = Get-SubscriptionUrl -VpnDir $vpnDir
    if (-not $subU) {
        Write-Host ''
        Write-Host '  ОШИБКА: ссылка на подписку не задана.' -ForegroundColor Red
        Write-Host '  Запусти «2 - Обновить подписку.cmd» и вставь ссылку (или впиши её в vpn\subscription.txt).' -ForegroundColor Yellow
        exit 1
    }
    try {
        $links = @(Update-SubscriptionCache -VpnDir $vpnDir -Url $subU)
    } catch {
        Write-Host ''
        Write-Host ('  ОШИБКА: ' + $_.Exception.Message) -ForegroundColor Red
        Write-Host '  Проверь ссылку в vpn\subscription.txt и интернет.' -ForegroundColor Yellow
        exit 1
    }
    $servers = @(Get-RealityServers -Links $links)
    Write-Host ''
    Write-Host ('  Ссылок в подписке: ' + $links.Count + ', подходит VLESS+REALITY (tcp): ' + $servers.Count) -ForegroundColor Green
    $n = 0
    foreach ($s in $servers) {
        $n++
        $flow = ''
        if ($s.Flow) { $flow = '  flow=' + $s.Flow }
        Write-Host ('   ' + $n + '. ' + $s.Name + '   [' + $s.Host + ':' + $s.Port + ']  sni=' + $s.Sni + $flow)
    }
    $bad = @()
    $i = 0
    foreach ($l in $links) {
        $i++
        $s = Parse-VlessLink -Link $l -Index $i
        if ($null -eq $s) { $bad += ('ссылка #' + $i + ': не распознана'); continue }
        if (-not $s.Supported) { $bad += ($s.Name + ': ' + $s.Reason) }
    }
    if ($bad.Count -gt 0) {
        Write-Host ''
        Write-Host '  Пропущены (не VLESS+REALITY):' -ForegroundColor Yellow
        foreach ($b in $bad) { Write-Host ('   - ' + $b) -ForegroundColor Yellow }
    }
    if ($servers.Count -gt 0) {
        Write-Host ''
        Write-Host '  Готово. Список сохранён в vpn\sub\links.txt' -ForegroundColor DarkGray
    }
    Write-SessionLog ('subscription updated: ' + $links.Count + ' links, ' + $servers.Count + ' supported')
    exit 0
}

# ============================================================================
#  Режим: тест подключения
# ============================================================================
if ($Test) {
    Write-Host ''
    Write-Host '  Тест подключения к VPN (LibreWolf не запускается)...' -ForegroundColor Cyan
    Write-Host ''
    if (@(Get-OurProcesses -Root $lwDir -Names @('librewolf.exe', 'LibreWolf-Portable.exe', 'LibreWolf-WinUpdater.exe')).Count -gt 0) {
        Write-Host '  LibreWolf сейчас запущен — тест прервал бы его VPN. Закрой браузер и повтори тест.' -ForegroundColor Yellow
        exit 1
    }
    $statePre = Get-State -VpnDir $vpnDir
    $pinKey = ''
    if ($statePre.pinnedKey) { $pinKey = $statePre.pinnedKey }
    $code = Invoke-ConnectScript -PreferredKey $pinKey -Fresh:$Fresh -Port $SocksPort
    if ($code -ne 0) {
        Write-Host ''
        Write-Host '  Результат: ПОДКЛЮЧИТЬСЯ НЕ УДАЛОСЬ.' -ForegroundColor Red
        Write-SessionLog 'test failed'
        exit 1
    }
    $info = Get-ActiveProxyInfo
    if (-not $info) {
        Write-Host ''
        Write-Host '  Результат: не удалось прочитать сведения о подключении (runtime\active.json).' -ForegroundColor Red
        Write-SessionLog 'test failed (no active.json)'
        exit 1
    }
    Write-Host ''
    Write-Host ('  Сервер:      ' + $info.name + ' (' + $info.host + ':' + $info.port + ')') -ForegroundColor Green
    Write-Host ('  Внешний IP:  ' + $info.exitIp + '  <- этот IP видят сайты, пока ты в VPN') -ForegroundColor Green
    $exitSt = Get-State -VpnDir $vpnDir
    if ($exitSt.pinnedKey) {
        if ($exitSt.pinnedKey -eq $info.key) { Write-Host '  Закрепление: сервер закреплён и работает.' -ForegroundColor DarkGray }
        else { Write-Host '  Закрепление: сервер сменился (закреплённый не ответил, закрепление снято).' -ForegroundColor Yellow }
    }
    Write-Host ''
    Close-Session
    Write-SessionLog ('test ok: ' + $info.name + ' exit=' + $info.exitIp)
    Write-Host '  Тест завершён, VPN остановлен.' -ForegroundColor Cyan
    exit 0
}

# ============================================================================
#  Обычный запуск
# ============================================================================
$exitCodeFinal = 0
$browserRunning = (@(Get-OurProcesses -Root $lwDir -Names @('librewolf.exe', 'LibreWolf-Portable.exe', 'LibreWolf-WinUpdater.exe')).Count -gt 0)

# --- Защита от одновременного запуска двух копий лаунчера из одной папки -----
# (мьютекс на папку комплекта; при завершении процесса ОС отпускает его сама)
$mutexHash = Get-UrlHash -Url $lwDir.ToLowerInvariant()
if (-not $mutexHash) { $mutexHash = 'default' }
if ($mutexHash.Length -gt 16) { $mutexHash = $mutexHash.Substring(0, 16) }
$mutexName = 'Local\LW-VPN-' + $mutexHash
$script:LauncherMutex = New-Object System.Threading.Mutex($false, $mutexName)
$haveLock = $false
try { $haveLock = $script:LauncherMutex.WaitOne(0) }
catch [System.Threading.AbandonedMutexException] { $haveLock = $true }
catch { $haveLock = $false }
if (-not $haveLock) {
    Write-Host ''
    Write-Host '  Лаунчер LW-VPN уже запущен в другом окне. Переключись на него.' -ForegroundColor Yellow
    Start-Sleep -Seconds 3
    exit 0
}

try {
    if (-not $ReuseProxy) {
        Write-Host ''
        Write-Host '  ============================================' -ForegroundColor DarkCyan
        Write-Host '   LW-VPN  —  LibreWolf + VLESS/REALITY' -ForegroundColor Cyan
        Write-Host '  ============================================' -ForegroundColor DarkCyan
        Write-Host ''
    }

    # --- Режим «VPN уже включён»: браузер перезапустили отдельным ярлыком -----
    if ($ReuseProxy) {
        $active = Get-ActiveProxy
        if ($active) {
            if ($browserRunning) { exit 0 }
            Write-BrowserUserJs -ProfileDir $profileDir -SocksPort ([int]$active.socksPort)
            $seen = Start-BrowserSession
            if ($seen) {
                Write-Host ''
                Write-Host '  LibreWolf закрыт. Останавливаю VPN...' -ForegroundColor Cyan
            }
            Close-Session
            exit 0
        }
        if ($browserRunning) { exit 0 }   # браузер и так работает; VPN, видимо, отключили вручную
        # Активного VPN нет — работаем как обычный запуск (тихо, без шапки).
    }

    # --- LibreWolf уже запущен этим комплектом? ------------------------------
    if ($browserRunning) {
        $active = Get-ActiveProxy
        if ($active) {
            Write-Host '  LibreWolf уже запущен, VPN работает — перезапускать ничего не нужно.' -ForegroundColor Yellow
            Write-Host '  Это окно просто дождётся закрытия браузера и затем выключит VPN.' -ForegroundColor DarkGray
            $seenNow = Wait-BrowserClosed
            if ($seenNow) {
                Write-Host ''
                Write-Host '  LibreWolf закрыт. Останавливаю VPN и убираю за собой...' -ForegroundColor Cyan
            }
            Close-Session
            if ($seenNow) {
                Write-Host '  VPN отключён. Все данные сессии — на SSD, флешку можно безопасно извлекать.' -ForegroundColor Green
                Write-Host ''
            }
            Wait-LauncherPause -MaxSeconds 8
            exit 0
        }
        # Браузер работает, а Xray умер — поднимаем VPN заново
        Write-Host '  LibreWolf уже запущен, но VPN-процесс не найден — переподключаю...' -ForegroundColor Yellow
        $oldPort = 0
        $oldInfo = Get-ActiveProxyInfo
        if ($oldInfo -and $oldInfo.socksPort) { $oldPort = [int]$oldInfo.socksPort }
        $usePort = $SocksPort
        if ($usePort -le 0 -and $oldPort -gt 0) { $usePort = $oldPort }
        $c1 = Invoke-ConnectScript -Port $usePort
        if ($c1 -ne 0) { $c1 = Invoke-ConnectScript -Port $usePort -ForceRefresh }
        if ($c1 -ne 0) {
            Write-Host ''
            Write-Host '  Переподключиться не удалось. Закрой LibreWolf и запусти заново.' -ForegroundColor Red
            Wait-LauncherPause
            exit 1
        }
        $info = Get-ActiveProxyInfo
        if ($info) {
            Write-Host ('  VPN восстановлен: ' + $info.name + ', IP ' + $info.exitIp) -ForegroundColor Green
            if ($oldPort -gt 0 -and [int]$info.socksPort -ne $oldPort) {
                Write-Host '  Внимание: локальный порт прокси изменился — закрой LibreWolf и запусти заново, иначе браузер останется без VPN.' -ForegroundColor Yellow
            }
        }
        exit 0
    }

    # --- Проверка комплекта --------------------------------------------------
    if (-not (Test-Path -LiteralPath $portableExe)) {
        throw ('Не найден LibreWolf-Portable.exe в папке ' + $lwDir + '. Распакуй архив librewolf-*-windows-x86_64-portable.zip в эту папку (рядом должно появиться: LibreWolf-Portable.exe, папка LibreWolf, папка Profiles).')
    }
    $xrayExe = Join-Path $vpnDir 'xray.exe'
    if (-not (Test-Path -LiteralPath $xrayExe)) {
        throw ('Не найден xray.exe в папке vpn. Скачай Xray-windows-64.zip с https://github.com/XTLS/Xray-core/releases и распакуй xray.exe в ' + $vpnDir)
    }
    $subUrl = Get-SubscriptionUrl -VpnDir $vpnDir
    if (-not $subUrl) {
        [void](Initialize-SubscriptionFile -VpnDir $vpnDir)
        throw ('Не задана ссылка на подписку. Запусти «2 - Обновить подписку.cmd» и вставь ссылку (или впиши её в vpn\subscription.txt).')
    }

    # --- Подключение к VPN ---------------------------------------------------
    Write-Host '  Подключаюсь к VPN (перебор серверов из подписки)...' -ForegroundColor Cyan
    $statePre = Get-State -VpnDir $vpnDir
    $pinKey = ''
    if ($statePre.pinnedKey) { $pinKey = $statePre.pinnedKey }
    $code = Invoke-ConnectScript -PreferredKey $pinKey -Fresh:$Fresh -Port $SocksPort
    if ($code -ne 0 -and -not $Fresh) {
        Write-Host ''
        Write-Host '  Первая попытка не удалась. Жду 3 секунды, обновляю подписку и пробую ещё раз...' -ForegroundColor Yellow
        Start-Sleep -Seconds 3
        $statePre = Get-State -VpnDir $vpnDir
        $pinKey = ''
        if ($statePre.pinnedKey) { $pinKey = $statePre.pinnedKey }
        $code = Invoke-ConnectScript -PreferredKey $pinKey -ForceRefresh -Fresh -Port $SocksPort
    }
    if ($code -ne 0) {
        Close-Session
        Write-Host ''
        Write-Host '  ПОДКЛЮЧИТЬСЯ НЕ УДАЛОСЬ.' -ForegroundColor Red
        Write-Host '  Что проверить:' -ForegroundColor Yellow
        Write-Host '   • установлены ли Xray и LibreWolf (6 - Установить или обновить компоненты.cmd)' -ForegroundColor Yellow
        Write-Host '   • есть ли интернет на этом компьютере (сайты без VPN открываются?)' -ForegroundColor Yellow
        Write-Host '   • не устарела ли ссылка на подписку (проверь её в браузере/телефоне)' -ForegroundColor Yellow
        Write-Host '   • не блокирует ли сеть колледжа исходящие соединения (попробуй мобильный интернет)' -ForegroundColor Yellow
        Write-Host ('   • логи: ' + $logDir) -ForegroundColor Yellow
        Write-SessionLog 'connect failed'
        Wait-LauncherPause
        exit 1
    }

    $info = Get-ActiveProxyInfo
    if (-not $info) { throw 'Не удалось прочитать сведения о подключении (runtime\active.json).' }

    Write-Host ''
    Write-Host ('  VPN подключён:  ' + $info.name) -ForegroundColor Green
    Write-Host ('  Выходной IP:    ' + $info.exitIp + ' (если это IP твоего VPN — всё работает)') -ForegroundColor Green
    $exitSt = Get-State -VpnDir $vpnDir
    if ($exitSt.pinnedKey -and $exitSt.pinnedKey -ne $info.key) {
        Write-Host '  Закреплённый сервер не ответил — выбран другой, закрепление снято.' -ForegroundColor Yellow
    }

    # --- Настройки браузера: весь трафик в SOCKS5 Xray ------------------------
    Write-BrowserUserJs -ProfileDir $profileDir -SocksPort ([int]$info.socksPort)

    # --- Запуск LibreWolf и ожидание закрытия ---------------------------------
    $browserSeen = Start-BrowserSession

    if (-not $browserSeen) {
        Write-Host '  LibreWolf не запустился (процесс не появился за 45 секунд).' -ForegroundColor Yellow
        Write-Host '  Попробуй запустить LibreWolf-Portable.exe вручную и посмотри на ошибку.' -ForegroundColor Yellow
        $exitCodeFinal = 1
    } elseif (-not $ReuseProxy) {
        Write-Host ''
        Write-Host '  LibreWolf закрыт. Останавливаю VPN и убираю за собой...' -ForegroundColor Cyan
    }

    Close-Session
    if ($browserSeen -and -not $ReuseProxy) {
        Write-Host '  VPN отключён. Все данные сессии — на SSD, флешку можно безопасно извлекать.' -ForegroundColor Green
        Write-Host ''
    }
    Write-SessionLog ('session done: ' + $info.name + ' exit=' + $info.exitIp + ' browserSeen=' + $browserSeen)
    Wait-LauncherPause -MaxSeconds 8
} catch {
    Write-Host ''
    Write-Host ('  ОШИБКА: ' + $_.Exception.Message) -ForegroundColor Red
    Write-Host ''
    try { Close-Session } catch { }
    Write-SessionLog ('launcher error: ' + $_.Exception.Message)
    Wait-LauncherPause
    exit 1
}
exit $exitCodeFinal
