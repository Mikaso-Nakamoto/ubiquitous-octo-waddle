# ============================================================================
#  LW-VPN — принудительно остановить VPN-процесс Xray этого комплекта
#  (нужно, если окно лаунчера закрыли вручную, пока работал браузер)
# ============================================================================
param([switch]$Quiet)
$ErrorActionPreference = 'Stop'
$scriptDir = $PSScriptRoot
$vpnDir = Split-Path -Parent $scriptDir
. (Join-Path $scriptDir '..\lib\Common.ps1')

$count = Stop-OurXray -VpnDir $vpnDir
foreach ($f in @('runtime\active.json', 'runtime\xray.pid')) {
    $fp = Join-Path $vpnDir $f
    try { if (Test-Path -LiteralPath $fp) { Remove-Item -LiteralPath $fp -Force } } catch { }
}

if (-not $Quiet) {
    Write-Host ''
    if ($count -gt 0) {
        Write-Host ('  VPN остановлен (завершено процессов Xray: ' + $count + ').') -ForegroundColor Green
    } else {
        Write-Host '  VPN-процесс не запущен — останавливать нечего. Файлы состояния очищены.' -ForegroundColor Yellow
    }
    Write-Host '  Настройки браузера (user.js) намеренно оставлены: LibreWolf всегда ходит'
    Write-Host '  только через локальный прокси, поэтому без VPN в интернет он не выйдет.'
    Write-Host ''
}
exit 0
