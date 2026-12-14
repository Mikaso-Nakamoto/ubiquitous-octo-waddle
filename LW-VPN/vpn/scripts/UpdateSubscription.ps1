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

Write-Host '  Получаю список серверов...' -ForegroundColor Cyan
try {
    $links = @(Update-SubscriptionCache -VpnDir $vpnDir -Url $cur)
} catch {
    Write-Host ''
    Write-Host ('  ОШИБКА: ' + $_.Exception.Message) -ForegroundColor Red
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
if ($servers.Count -eq 0) {
    Write-Host ''
    Write-Host '  Сервер не отдал ни одного VLESS+REALITY сервера.' -ForegroundColor Yellow
    Write-Host '  Что можно сделать:' -ForegroundColor Yellow
    Write-Host '   1) Проверь ссылку подписки в личном кабинете (не истекла ли).' -ForegroundColor Yellow
    Write-Host '   2) Посмотри, что ответил сервер: vpn\sub\last_response.txt и vpn\sub\sub_attempts.txt' -ForegroundColor Yellow
    Write-Host '   3) Если сервер требует другой клиент/HWID — напиши, какие клиенты он поддерживает.' -ForegroundColor Yellow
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
    Write-Host '  Пропущены:' -ForegroundColor Yellow
    foreach ($b in $bad) { Write-Host ('   - ' + $b) -ForegroundColor Yellow }
}
Write-Host ''
Write-Host '  Готово. Список сохранён в vpn\sub\links.txt' -ForegroundColor Green
Write-Host ''
