# ============================================================================
#  LW-VPN — обновить подписку (и при необходимости сохранить новую ссылку)
# ============================================================================
$ErrorActionPreference = 'Stop'
$scriptDir = $PSScriptRoot
$vpnDir = Split-Path -Parent $scriptDir
. (Join-Path $scriptDir '..\lib\Common.ps1')

Write-Host ''
Write-Host '  === Обновление подписки VPN ===' -ForegroundColor Cyan
Write-Host ''

[void](Initialize-SubscriptionFile -VpnDir $vpnDir)
$cur = Get-SubscriptionUrl -VpnDir $vpnDir
if ($cur) {
    $mask = ''
    try {
        $u = New-Object System.Uri($cur)
        $path = $u.AbsolutePath
        if ($path.Length -gt 18) { $path = $path.Substring(0, 8) + '...' + $path.Substring($path.Length - 8) }
        $mask = $u.Scheme + '://' + $u.Host + $path
    } catch { $mask = '(не удалось разобрать адрес)' }
    Write-Host ('  Текущая ссылка:  ' + $mask) -ForegroundColor DarkGray
}
$ans = Read-Host '  Вставить НОВУЮ ссылку на подписку? (Enter — оставить текущую, q — выход)'
$ans = $ans.Trim()
if ($ans -ieq 'q' -or $ans -ieq 'exit' -or $ans -ieq 'выход') { exit 0 }
if ($ans.Length -gt 0) {
    $ans = $ans.Trim('"', "'", ' ')
    if ($ans -notmatch '^https?://') {
        Write-Host '  Это не похоже на ссылку (должна начинаться с http:// или https://). Ничего не изменено.' -ForegroundColor Red
        exit 1
    }
    Save-SubscriptionUrl -VpnDir $vpnDir -Url $ans
    Write-Host '  Новая ссылка сохранена в vpn\subscription.txt' -ForegroundColor Green
    $cur = $ans
}
if (-not $cur) {
    Write-Host '  Ссылка на подписку ещё не задана. Запусти скрипт снова и вставь ссылку.' -ForegroundColor Yellow
    exit 1
}

# --- HWID (x-hwid) -----------------------------------------------------------
# Панели вроде Remnawave узнают устройство по заголовку x-hwid: без него, с чужим
# или неверным по формату значением они отдают заглушку «Приложение не
# поддерживается / Используйте INCY или Happ». HWID лежит в файле vpn\hwid.txt
# на флешке, поэтому он один и тот же дома и в колледже. Здесь его можно
# посмотреть или заменить на свой (например, UUID из Happ/INCY или из прошлых версий).
[void](Get-StableHwid -VpnDir $vpnDir)
$curHwid = Get-ConfiguredHwid -VpnDir $vpnDir
Write-Host ('  HWID устройства (x-hwid): ' + $curHwid) -ForegroundColor DarkGray
$hw = Read-Host '  Ввести СВОЙ HWID (UUID из Happ/INCY или прошлых версий)? (Enter — оставить текущий)'
$hw = $hw.Trim()
if ($hw.Length -gt 0) {
    $norm = Get-NormalizedHwid -Value $hw
    if (-not $norm) {
        Write-Host '  HWID не подходит: нужно 8-64 символа из латинских букв, цифр, = и - (обычно это UUID вида xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx). Ничего не изменено.' -ForegroundColor Red
    } else {
        [void](Save-ConfiguredHwid -VpnDir $vpnDir -Value $norm)
        Write-Host ('  HWID сохранён в vpn\hwid.txt: ' + $norm) -ForegroundColor Green
    }
}

Write-Host '  Получаю список серверов...' -ForegroundColor Cyan
$links = @()
$fetchErr = ''
try {
    $links = @(Update-SubscriptionCache -VpnDir $vpnDir -Url $cur)
} catch {
    $fetchErr = $_.Exception.Message
}

if ($fetchErr) {
    Write-Host ''
    Write-Host ('  ОШИБКА: ' + $fetchErr) -ForegroundColor Red
    # Показать, что ответил каждый клиент (файл уже записан Update-SubscriptionCache)
    $attFile = Join-Path $vpnDir 'sub\sub_attempts.txt'
    if (Test-Path -LiteralPath $attFile) {
        Write-Host ''
        Write-Host '  Что ответил сервер каждому клиенту:' -ForegroundColor DarkGray
        foreach ($ln in ((Read-Utf8Text -Path $attFile) -split "`r?`n")) {
            if ($ln.Trim()) { Write-Host ('   ' + $ln.Trim()) -ForegroundColor DarkGray }
        }
    }
    $hdrFile = Join-Path $vpnDir 'sub\last_headers.txt'
    if (Test-Path -LiteralPath $hdrFile) {
        Write-Host ''
        Write-Host '  Заголовки ответа сервера:' -ForegroundColor DarkGray
        foreach ($ln in ((Read-Utf8Text -Path $hdrFile) -split "`r?`n")) {
            if ($ln.Trim()) { Write-Host ('   ' + $ln.Trim()) -ForegroundColor DarkGray }
        }
    }
    Write-Host ''
    Write-Host '  Если сервер отдал заглушку — нужен «родной» HWID (x-hwid) этого аккаунта: введи его при запуске скрипта' -ForegroundColor Yellow
    Write-Host '  или впиши в файл LW-VPN\vpn\hwid.txt одной строкой, затем запусти «2 - Обновить подписку.cmd» ещё раз.' -ForegroundColor Yellow
    Write-Host '  HWID обычно виден в Happ/INCY в настройках подписки (кнопка «HWID»/«Устройства») или в личном кабинете.' -ForegroundColor Yellow
    exit 1
}

$servers = @(Get-RealityServers -Links $links)
Write-Host ''
Write-Host ('  Ссылок в подписке: ' + $links.Count + ', подходит VLESS+REALITY (tcp): ' + $servers.Count) -ForegroundColor Green
$clientFile = Join-Path $vpnDir 'sub\links.client'
if (Test-Path -LiteralPath $clientFile) {
    $clName = (Read-Utf8Text -Path $clientFile).Trim()
    if ($clName) { Write-Host ('  Клиент, под которым сервер отдал список: ' + $clName) -ForegroundColor DarkGray }
}
$hwidNoteFile = Join-Path $vpnDir 'sub\hwid_status.txt'
if (Test-Path -LiteralPath $hwidNoteFile) {
    $hn = (Read-Utf8Text -Path $hwidNoteFile).Trim()
    if ($hn) { Write-Host ('  Заголовки HWID от сервера: ' + $hn) -ForegroundColor Yellow }
}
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
Write-Host ''
Write-Host '  Готово. Список сохранён в vpn\sub\links.txt' -ForegroundColor Green
Write-Host ''
