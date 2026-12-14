# ============================================================================
#  LW-VPN — закрепить сервер (чтобы лаунчер всегда подключался к нему первым)
# ============================================================================
$ErrorActionPreference = 'Stop'
$scriptDir = $PSScriptRoot
$vpnDir = Split-Path -Parent $scriptDir
. (Join-Path $scriptDir '..\lib\Common.ps1')

Write-Host ''
Write-Host '  === Закрепление сервера VPN ===' -ForegroundColor Cyan
Write-Host ''

$links = @()
try {
    $links = @(Get-SubscriptionLinks -VpnDir $vpnDir)
} catch {
    Write-Host ('  Подписка недоступна: ' + $_.Exception.Message) -ForegroundColor Yellow
}
$servers = @(Get-RealityServers -Links $links)
if ($servers.Count -eq 0) {
    Write-Host '  Нет списка серверов. Сначала запусти «2 - Обновить подписку.cmd».' -ForegroundColor Yellow
    exit 1
}

$state = Get-State -VpnDir $vpnDir
$n = 0
foreach ($s in $servers) {
    $n++
    $mark = '  '
    if ($state.pinnedKey -and $s.Key -eq $state.pinnedKey) { $mark = '* ' }
    Write-Host ('   ' + $mark + $n + '. ' + $s.Name + '   [' + $s.Host + ':' + $s.Port + ']')
}
if ($state.pinnedKey) { Write-Host '  (* — закреплён сейчас)' -ForegroundColor DarkGray }
Write-Host ''
Write-Host '  0 — снять закрепление (выбирать сервер автоматически)' -ForegroundColor DarkGray

$choice = Read-Host '  Введи номер сервера (Enter — отмена)'
$choice = $choice.Trim()
if (-not $choice) { exit 0 }
if ($choice -eq '0') {
    $state.pinnedKey = $null
    Save-State -VpnDir $vpnDir -State $state
    Write-Host '  Закрепление снято. Сервер будет выбираться автоматически.' -ForegroundColor Green
    exit 0
}
$num = 0
if (-not [int]::TryParse($choice, [ref]$num) -or $num -lt 1 -or $num -gt $servers.Count) {
    Write-Host '  Неверный номер.' -ForegroundColor Red
    exit 1
}
$picked = $servers[$num - 1]
$state.pinnedKey = $picked.Key
Save-State -VpnDir $vpnDir -State $state
Write-Host ('  Закреплён сервер: ' + $picked.Name + ' (' + $picked.Host + ':' + $picked.Port + ')') -ForegroundColor Green
Write-Host '  Лаунчер будет подключаться к нему первым; при недоступности сам переключится на другой.' -ForegroundColor DarkGray
Write-Host ''
