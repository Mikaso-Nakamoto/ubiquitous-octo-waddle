# ============================================================================
#  LW-VPN — автоматическая установка комплекта:
#   1) скачивает актуальный Xray-core (xray.exe) с github.com/XTLS/Xray-core
#   2) скачивает актуальный портативный LibreWolf с librewolf.net
#   3) раскладывает всё по папкам рядом со скриптами
#  Запускать при подключённом интернете. Повторный запуск обновляет версии.
# ============================================================================
param(
    [switch]$Force,
    [switch]$SkipXray,
    [switch]$SkipLibreWolf
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$scriptDir = $PSScriptRoot
$vpnDir = Split-Path -Parent $scriptDir
$lwDir = Split-Path -Parent $vpnDir
. (Join-Path $scriptDir '..\lib\Common.ps1')

Write-Host ''
Write-Host '  ============================================' -ForegroundColor DarkCyan
Write-Host '   LW-VPN  —  установка компонентов' -ForegroundColor Cyan
Write-Host '  ============================================' -ForegroundColor DarkCyan
Write-Host ('  Папка комплекта: ' + $lwDir)
Write-Host ''

# Если LibreWolf уже запущен из этой папки — файлы заняты, обновить не выйдет
$running = @(Get-OurProcesses -Root $lwDir -Names @('librewolf.exe', 'LibreWolf-Portable.exe', 'LibreWolf-WinUpdater.exe'))
if ($running.Count -gt 0) {
    Write-Host '  LibreWolf сейчас запущен. Закрой все его окна и запусти установку ещё раз.' -ForegroundColor Red
    exit 1
}

function Get-RemoteFile {
    param([string]$Url, [string]$DestPath)
    [System.Net.HttpWebRequest]$req = [System.Net.WebRequest]::Create($Url)
    $req.UserAgent = 'LW-VPN-setup/1.0'
    $req.Timeout = 60000
    $req.ReadWriteTimeout = 120000
    $req.AllowAutoRedirect = $true
    $resp = $req.GetResponse()
    try {
        $total = $resp.ContentLength
        $inS = $resp.GetResponseStream()
        $out = [System.IO.File]::Create($DestPath)
        try {
            $buf = New-Object byte[] 131072
            $done = 0L
            $lastShown = -1
            while ($true) {
                $n = $inS.Read($buf, 0, $buf.Length)
                if ($n -le 0) { break }
                $out.Write($buf, 0, $n)
                $done += $n
                if ($total -gt 0) {
                    $pct = [int](($done * 100) / $total)
                    if ($pct -ne $lastShown -and ($pct % 10) -eq 0) {
                        $lastShown = $pct
                        Write-Host -NoNewline ("`r  ... " + $pct + '% ')
                    }
                }
            }
            Write-Host ("`r  ... готово (" + [math]::Round($done / 1048576, 1) + ' МБ)        ')
        } finally {
            $out.Close()
            $inS.Close()
        }
    } finally {
        $resp.Close()
    }
}

# ============================================================================
#  1. Xray-core
# ============================================================================
if (-not $SkipXray) {
    $xrayExe = Join-Path $vpnDir 'xray.exe'
    $needXray = $Force -or (-not (Test-Path -LiteralPath $xrayExe))
    if (-not $needXray) {
        Write-Host ('  Xray уже установлен: ' + (Get-XrayVersion -XrayExe $xrayExe)) -ForegroundColor Green
    } else {
        Write-Host '  Скачиваю Xray-core (github.com/XTLS/Xray-core)...' -ForegroundColor Cyan
        try {
            $dlUrl = ''
            $dlNote = 'последняя версия'
            try {
                $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/XTLS/Xray-core/releases/latest' -UseBasicParsing -Headers @{ 'User-Agent' = 'LW-VPN-setup' }
                $asset = @($rel.assets | Where-Object { $_.name -eq 'Xray-windows-64.zip' }) | Select-Object -First 1
                if ($asset) {
                    $dlUrl = $asset.browser_download_url
                    $dlNote = 'версия ' + $rel.tag_name + ', размер ' + [math]::Round($asset.size / 1048576, 1) + ' МБ'
                }
            } catch { }
            if (-not $dlUrl) {
                # API GitHub может быть недоступен/ограничен (общий IP колледжа) — берём latest напрямую
                $dlUrl = 'https://github.com/XTLS/Xray-core/releases/latest/download/Xray-windows-64.zip'
            }
            $tmpDir = Join-Path $env:TEMP ('lwvpn-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
            [void](New-Item -ItemType Directory -Force -Path $tmpDir)
            $zipPath = Join-Path $tmpDir 'xray.zip'
            Write-Host ('  Скачиваю Xray: ' + $dlNote)
            Get-RemoteFile -Url $dlUrl -DestPath $zipPath
            $extractDir = Join-Path $tmpDir 'x'
            try { Add-Type -AssemblyName System.IO.Compression } catch { }
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $extractDir)
            $found = @(Get-ChildItem -LiteralPath $extractDir -Recurse -Filter 'xray.exe' | Select-Object -First 1)
            if ($found.Count -eq 0) { throw 'в архиве Xray не найден xray.exe' }
            Copy-Item -LiteralPath $found[0].FullName -Destination $xrayExe -Force
            try { Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue } catch { }
            Write-Host ('  Xray установлен: ' + (Get-XrayVersion -XrayExe $xrayExe)) -ForegroundColor Green
        } catch {
            Write-Host ('  ОШИБКА загрузки Xray: ' + $_.Exception.Message) -ForegroundColor Red
            Write-Host '  Скачай Xray-windows-64.zip вручную: https://github.com/XTLS/Xray-core/releases' -ForegroundColor Yellow
            Write-Host ('  и распакуй xray.exe в: ' + $vpnDir) -ForegroundColor Yellow
            exit 1
        }
    }
}

# ============================================================================
#  2. LibreWolf Portable
# ============================================================================
if (-not $SkipLibreWolf) {
    $portableExe = Join-Path $lwDir 'LibreWolf-Portable.exe'
    $verFile = Join-Path $vpnDir 'lw-portable.version'
    $have = $false
    if (Test-Path -LiteralPath $portableExe) { $have = $true }
    $localVer = ''
    if (Test-Path -LiteralPath $verFile) {
        try { $localVer = (Read-Utf8Text -Path $verFile).Trim() } catch { }
    }

    Write-Host '  Проверяю актуальную версию портативного LibreWolf (librewolf.net)...' -ForegroundColor Cyan
    $zipUrl = ''
    $remoteVer = ''
    try {
        $html = Invoke-HttpGetText -Url 'https://librewolf.net/installation/windows/' -UserAgent 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) LW-VPN-setup/1.0' -TimeoutMs 15000
        $pattern = '/librewolf/([0-9][0-9A-Za-z.\-]*)/librewolf-[0-9][0-9A-Za-z.\-]*-windows-x86_64-portable\.zip'
        $m = [regex]::Match($html, $pattern)
        if (-not $m.Success) {
            # запасной вариант: полный URL с доменом
            $pattern2 = 'https?://[^"''\s<>]+/librewolf/([0-9][0-9A-Za-z.\-]*)/librewolf-[0-9][0-9A-Za-z.\-]*-windows-x86_64-portable\.zip'
            $m = [regex]::Match($html, $pattern2)
            if ($m.Success) { $zipUrl = $m.Value } else { throw 'на странице librewolf.net не найдена ссылка на portable zip' }
        } else {
            $zipUrl = 'https://dl.librewolf.net' + $m.Value
        }
        $remoteVer = $m.Groups[1].Value
    } catch {
        if ($have) {
            Write-Host ('  Не удалось проверить обновления LibreWolf (' + $_.Exception.Message + '). Уже установлена версия, продолжаю с ней.') -ForegroundColor Yellow
        } else {
            Write-Host ('  ОШИБКА: не удалось получить ссылку на LibreWolf: ' + $_.Exception.Message) -ForegroundColor Red
            Write-Host '  Скачай librewolf-*-windows-x86_64-portable.zip вручную: https://librewolf.net/installation/windows/' -ForegroundColor Yellow
            Write-Host ('  и распакуй содержимое архива в: ' + $lwDir) -ForegroundColor Yellow
            exit 1
        }
        $zipUrl = ''
    }

    $needLW = $Force -or (-not $have)
    if ($have -and $zipUrl -and $remoteVer) {
        if ($localVer -and $localVer -ne $remoteVer) {
            $needLW = $true
            Write-Host ('  Доступна новая версия LibreWolf: ' + $remoteVer + ' (сейчас ' + $localVer + ') — обновляю...') -ForegroundColor Cyan
        } else {
            $shown = 'неизвестна'
            if ($localVer) { $shown = $localVer }
            Write-Host ('  LibreWolf уже установлен (версия ' + $shown + '), обновление не требуется.') -ForegroundColor Green
        }
    }

    if ($needLW -and $zipUrl) {
        $tmpDir = Join-Path $env:TEMP ('lwvpn-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
        [void](New-Item -ItemType Directory -Force -Path $tmpDir)
        $zipPath = Join-Path $tmpDir 'librewolf-portable.zip'
        try {
            Write-Host ('  Скачиваю LibreWolf ' + $remoteVer + ' Portable...')
            Get-RemoteFile -Url $zipUrl -DestPath $zipPath
            Write-Host '  Распаковываю...'
            try { Add-Type -AssemblyName System.IO.Compression } catch { }
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            $zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
            try {
                # В архиве LibreWolf всё лежит внутри вложенной папки librewolf-<версия>/ —
                # эту обёртку снимаем, чтобы LibreWolf-Portable.exe оказался прямо в $lwDir.
                $prefix = ''
                $allNames = @($zip.Entries | ForEach-Object { $_.FullName -replace '\\', '/' })
                if ($allNames.Count -gt 0) {
                    $topDirs = @($allNames | ForEach-Object { ($_ -split '/')[0] } | Where-Object { $_ } | Select-Object -Unique)
                    $hasTopFile = @($allNames | Where-Object { $_ -notmatch '/' }).Count -gt 0
                    if ($topDirs.Count -eq 1 -and -not $hasTopFile) {
                        $cand = $topDirs[0]
                        $hasExe = @($allNames | Where-Object { $_ -eq ($cand + '/LibreWolf-Portable.exe') }).Count -gt 0
                        if ($hasExe) { $prefix = $cand + '/' }
                    }
                }
                foreach ($entry in $zip.Entries) {
                    if (-not $entry.Name) { continue }   # каталоги
                    $rel = $entry.FullName -replace '\\', '/'
                    if ($prefix) {
                        if (-not $rel.StartsWith($prefix)) { continue }
                        $rel = $rel.Substring($prefix.Length)
                    }
                    if (-not $rel) { continue }
                    $relWin = $rel -replace '/', '\'
                    if ($relWin -match '(^|\\)\.\.(\\|$)') { continue }   # защита от небезопасных путей
                    $dest = Join-Path $lwDir $relWin
                    $dir = Split-Path -Parent $dest
                    if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Force -Path $dir) }
                    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
                }
            } finally {
                $zip.Dispose()
            }
            try { Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue } catch { }
            if (-not (Test-Path -LiteralPath (Join-Path $lwDir 'LibreWolf-Portable.exe'))) {
                throw 'после распаковки не найден LibreWolf-Portable.exe'
            }
            Write-Utf8NoBom -Path $verFile -Text ($remoteVer + "`n")
            # Настройки портативного лаунчера (не перезаписываем пользовательские)
            $ini = Join-Path $lwDir 'LibreWolf-Portable.ini'
            if (-not (Test-Path -LiteralPath $ini)) {
                Write-Utf8NoBom -Path $ini -Text "[Settings]`r`nHideTrayIcon=1`r`nStartMaximized=1`r`n"
            }
            Write-Host ('  LibreWolf ' + $remoteVer + ' установлен.') -ForegroundColor Green
        } catch {
            Write-Host ('  ОШИБКА распаковки LibreWolf: ' + $_.Exception.Message) -ForegroundColor Red
            Write-Host '  Скачай librewolf-*-windows-x86_64-portable.zip вручную: https://librewolf.net/installation/windows/' -ForegroundColor Yellow
            Write-Host ('  и распакуй содержимое архива в: ' + $lwDir) -ForegroundColor Yellow
            exit 1
        }
    } elseif ($needLW -and -not $zipUrl) {
        Write-Host '  LibreWolf не установлен. Скачай librewolf-*-windows-x86_64-portable.zip вручную: https://librewolf.net/installation/windows/' -ForegroundColor Yellow
        Write-Host ('  и распакуй содержимое архива в: ' + $lwDir) -ForegroundColor Yellow
        exit 1
    }

    # Папка профиля должна существовать
    $profDir = Join-Path $lwDir 'Profiles\Default'
    if (-not (Test-Path -LiteralPath $profDir)) { [void](New-Item -ItemType Directory -Force -Path $profDir) }
}

# ============================================================================
#  Итог
# ============================================================================
Write-Host ''
Write-Host '  --- Проверка комплекта ---' -ForegroundColor Cyan
$ok = $true
if (Test-Path -LiteralPath (Join-Path $lwDir 'LibreWolf-Portable.exe')) {
    Write-Host '   [OK] LibreWolf-Portable.exe на месте' -ForegroundColor Green
} else { Write-Host '   [НЕТ] LibreWolf-Portable.exe' -ForegroundColor Red; $ok = $false }
if (Test-Path -LiteralPath (Join-Path $vpnDir 'xray.exe')) {
    Write-Host ('   [OK] xray.exe на месте (' + (Get-XrayVersion -XrayExe (Join-Path $vpnDir 'xray.exe')) + ')') -ForegroundColor Green
} else { Write-Host '   [НЕТ] xray.exe' -ForegroundColor Red; $ok = $false }
[void](Initialize-SubscriptionFile -VpnDir $vpnDir)
$subUrl = Get-SubscriptionUrl -VpnDir $vpnDir
if ($subUrl) {
    Write-Host '   [OK] ссылка на подписку задана' -ForegroundColor Green
} else {
    Write-Host '   [!]  ссылка на подписку НЕ задана — запусти «2 - Обновить подписку.cmd» и вставь ссылку' -ForegroundColor Yellow
    Write-Host '        (или впиши её в vpn\subscription.txt, он уже создан)' -ForegroundColor Yellow
}
Write-Host ''
if ($ok) {
    Write-Host '  Установка завершена. Теперь: 1) «2 - Обновить подписку.cmd» (если ещё не задана ссылка),' -ForegroundColor Cyan
    Write-Host '  2) «3 - Тест подключения VPN.cmd» — проверить, что VPN реально работает,' -ForegroundColor Cyan
    Write-Host '  3) «1 - Запуск LibreWolf (VPN).cmd» — повседневный запуск.' -ForegroundColor Cyan
} else {
    Write-Host '  Не все компоненты на месте — смотри сообщения выше.' -ForegroundColor Yellow
    exit 1
}
Write-Host ''
exit 0
