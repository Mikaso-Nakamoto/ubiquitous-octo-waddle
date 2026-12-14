# ============================================================================
#  LW-VPN — общие функции (Windows PowerShell 5.1+)
#  Подключается через dot-source из остальных скриптов комплекта.
# ============================================================================

function Enable-Tls12 {
    try {
        [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12
    } catch { }
}

function Write-Utf8NoBom {
    param([string]$Path, [string]$Text)
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        [void](New-Item -ItemType Directory -Force -Path $dir)
    }
    [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

function Read-Utf8Text {
    param([string]$Path)
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
        return [System.Text.Encoding]::UTF8.GetString($bytes, 3, $bytes.Length - 3)
    }
    return [System.Text.Encoding]::UTF8.GetString($bytes)
}

# ------------------------------------------------------------------ подписка -

function Get-SubscriptionUrl {
    param([string]$VpnDir)
    $p = Join-Path $VpnDir 'subscription.txt'
    if (-not (Test-Path -LiteralPath $p)) { return $null }
    $text = Read-Utf8Text -Path $p
    foreach ($line in ($text -split "`r?`n")) {
        $t = $line.Trim()
        if ($t.Length -eq 0) { continue }
        if ($t.StartsWith('#')) { continue }
        if ($t -match '^https?://') { return $t }
    }
    return $null
}

function Initialize-SubscriptionFile {
    # Создаёт vpn\subscription.txt из шаблона, если файла ещё нет.
    param([string]$VpnDir)
    $p = Join-Path $VpnDir 'subscription.txt'
    if (Test-Path -LiteralPath $p) { return $p }
    $tpl = Join-Path $VpnDir 'subscription.example.txt'
    if (Test-Path -LiteralPath $tpl) {
        Write-Utf8NoBom -Path $p -Text (Read-Utf8Text -Path $tpl)
    } else {
        Write-Utf8NoBom -Path $p -Text "# Вставь сюда ссылку на подписку VLESS+REALITY (https://...)`r`n"
    }
    return $p
}

function Save-SubscriptionUrl {
    param([string]$VpnDir, [string]$Url)
    $p = Join-Path $VpnDir 'subscription.txt'
    $lines = @(
        '# Ссылка на подписку VLESS+REALITY (одна строка, начинается с https://).',
        '# Строки, начинающиеся с #, игнорируются. Файл секретный — не делитесь им.',
        '# Чтобы сменить ссылку: замени строку ниже либо запусти «2 - Обновить подписку.cmd».',
        $Url.Trim()
    )
    Write-Utf8NoBom -Path $p -Text (($lines -join "`r`n") + "`r`n")
}

function Get-NormalizedHwid {
    # Проверяет HWID и убирает лишнее (пробелы, кавычки, фигурные скобки вокруг
    # GUID). Значение НЕ переформатируется: панель запоминает HWID ровно таким,
    # каким его увидела, поэтому 32 hex, UUID с дефисами и т.п. сохраняются как есть.
    # Допустимые символы: A-Z a-z 0-9 = - (как требует Remnawave), длина 8-64.
    # Пустая строка = значение не подходит.
    param([string]$Value)
    if (-not $Value) { return '' }
    $v = $Value.Trim()
    $v = $v.Trim('"', "'", ' ', "`t", "`r", "`n")
    if ($v.StartsWith('{') -and $v.EndsWith('}') -and $v.Length -gt 2) {
        $v = $v.Substring(1, $v.Length - 2).Trim()
    }
    if ($v -match '^[0-9A-Za-z=-]{8,64}$') { return $v }
    return ''
}

function Get-ConfiguredHwid {
    # HWID, который задал пользователь: переменная окружения LWVPN_HWID или
    # файл vpn\hwid.txt. Если ничего не задано — пустая строка.
    param([string]$VpnDir)
    $envHwid = ''
    try { $envHwid = Get-NormalizedHwid -Value ([string]$env:LWVPN_HWID) } catch { }
    if ($envHwid) { return $envHwid }
    $p = Join-Path $VpnDir 'hwid.txt'
    if (Test-Path -LiteralPath $p) {
        try {
            $v = Get-NormalizedHwid -Value (Read-Utf8Text -Path $p)
            if ($v) { return $v }
        } catch { }
    }
    return ''
}

function Save-ConfiguredHwid {
    param([string]$VpnDir, [string]$Value)
    $v = Get-NormalizedHwid -Value $Value
    if (-not $v) { return '' }
    Write-Utf8NoBom -Path (Join-Path $VpnDir 'hwid.txt') -Text ($v + "`r`n")
    return $v
}

function Get-StableHwid {
    # Постоянный идентификатор устройства для подписок Happ/INCY (заголовок x-hwid).
    # Панели с лимитом устройств считают каждое новое значение x-hwid отдельным
    # устройством, поэтому HWID должен быть одинаковым между запусками.
    # Приоритет: 1) заданный пользователем (LWVPN_HWID или vpn\hwid.txt),
    # 2) детерминированный GUID от параметров ПК — не меняется между запусками
    #    даже если файл hwid.txt потерялся, 3) случайный GUID. Результат
    # сохраняется в vpn\hwid.txt (файл на флешке → один и тот же HWID дома и в колледже).
    param([string]$VpnDir)
    $set = Get-ConfiguredHwid -VpnDir $VpnDir
    if ($set) { return $set }
    $h = ''
    try {
        $sha = [System.Security.Cryptography.SHA256]::Create()
        $seed = ''
        try { $seed += [Environment]::MachineName } catch { }
        try { $seed += '|' + [Environment]::UserName } catch { }
        try { $seed += '|' + [Environment]::OSVersion.VersionString } catch { }
        try { $seed += '|' + [Environment]::GetEnvironmentVariable('PROCESSOR_IDENTIFIER') } catch { }
        if (-not $seed) { $seed = 'lw-vpn' }
        $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes('lwvpn:' + $seed))
        $hex = ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
        $h = $hex.Substring(0, 8) + '-' + $hex.Substring(8, 4) + '-' + $hex.Substring(12, 4) + '-' + $hex.Substring(16, 4) + '-' + $hex.Substring(20, 12)
    } catch { }
    if (-not $h) {
        try { $h = [Guid]::NewGuid().ToString() } catch { $h = 'lwvpn-0000-0000' }
    }
    $h = Get-NormalizedHwid -Value $h
    if (-not $h) { $h = 'lwvpn-0000-0000' }
    try { Write-Utf8NoBom -Path (Join-Path $VpnDir 'hwid.txt') -Text ($h + "`r`n") } catch { }
    return $h
}

function Get-DeviceHeaderValues {
    # Правдоподобные значения для заголовков x-device-os / x-ver-os / x-device-model /
    # x-device-locale. Только ASCII: HttpWebRequest не принимает не-ASCII в заголовках.
    $r = [pscustomobject]@{ Os = 'Windows'; OsVersion = '10'; Model = 'PC'; Locale = 'ru_RU' }
    try {
        if ([Environment]::OSVersion.Version.Build -ge 22000) { $r.OsVersion = '11' }
    } catch { }
    try {
        $cn = [string]$env:COMPUTERNAME
        if ($cn) {
            $clean = ($cn -replace '[^A-Za-z0-9 _.-]', '')
            if ($clean.Length -ge 1 -and $clean.Length -le 64) { $r.Model = $clean }
        }
    } catch { }
    try {
        $ci = [System.Globalization.CultureInfo]::CurrentUICulture
        if ($ci -and $ci.Name) {
            $loc = ($ci.Name -replace '[^A-Za-z0-9_]', '_')
            if ($loc.Length -ge 2 -and $loc.Length -le 16) { $r.Locale = $loc }
        }
    } catch { }
    return $r
}

function Get-SubscriptionClientProfiles {
    # Профили клиентов для запроса подписки. Панели (Remnawave и т.п.) отдают
    # список серверов только «своему» клиенту (INCY / Happ / v2RayTun), а
    # остальным — заглушку «Приложение не поддерживается» / «Используйте INCY
    # или Happ». Профили пробуются по очереди, от самого вероятного; перебор
    # останавливается на первом ответе с настоящими VLESS+REALITY серверами.
    # Возвращает список: Name, UA, Headers.
    param([string]$VpnDir)
    $hwid = Get-StableHwid -VpnDir $VpnDir
    $dev = Get-DeviceHeaderValues
    $list = @()
    # 1) Ровно тот запрос, которым подписку забирал рабочий клиент прошлых версий:
    #    INCY + x-hwid. Если HWID панели знаком — ответ придёт сразу.
    $list += [pscustomobject]@{
        Name    = 'INCY 3.0.28 (только x-hwid)'
        UA      = 'INCY/3.0.28'
        Headers = [ordered]@{ 'x-hwid' = $hwid }
    }
    $list += [pscustomobject]@{
        Name    = 'INCY (Windows)'
        UA      = 'INCY/3.8.10/Windows'
        Headers = [ordered]@{
            'x-hwid'         = $hwid
            'x-device-os'    = 'Windows'
            'x-ver-os'       = $dev.OsVersion
            'x-device-model' = $dev.Model
            'x-app-version'  = '3.8.10'
        }
    }
    $list += [pscustomobject]@{
        Name    = 'Happ (Windows)'
        UA      = 'Happ/4.5.6'
        Headers = [ordered]@{
            'x-hwid'          = $hwid
            'x-device-os'     = 'Windows'
            'x-ver-os'        = $dev.OsVersion
            'x-device-model'  = $dev.Model
            'x-device-locale' = $dev.Locale
            'x-app-version'   = '4.5.6'
        }
    }
    $list += [pscustomobject]@{
        Name    = 'Happ (Android)'
        UA      = 'Happ/4.5.6'
        Headers = [ordered]@{
            'x-hwid'          = $hwid
            'x-device-os'     = 'Android'
            'x-ver-os'        = '14'
            'x-device-model'  = 'Pixel 8'
            'x-device-locale' = 'ru_RU'
            'x-app-version'   = '4.5.6'
        }
    }
    $list += [pscustomobject]@{
        Name    = 'INCY (iOS)'
        UA      = 'INCY/2.5.1/ios'
        Headers = [ordered]@{
            'x-hwid'      = $hwid
            'x-device-os' = 'iOS'
        }
    }
    $list += [pscustomobject]@{
        Name    = 'v2RayTun'
        UA      = 'v2raytun/2.3.5'
        Headers = [ordered]@{
            'x-hwid'         = $hwid
            'x-device-os'    = 'Windows'
            'x-ver-os'       = $dev.OsVersion
            'x-device-model' = $dev.Model
            'x-app-version'  = '2.3.5'
        }
    }
    $list += [pscustomobject]@{
        Name    = 'v2rayN'
        UA      = 'v2rayN/7.10.0'
        Headers = [ordered]@{}
    }
    $list += [pscustomobject]@{
        Name    = 'v2rayNG'
        UA      = 'v2rayng/1.9.16'
        Headers = [ordered]@{}
    }
    $list += [pscustomobject]@{
        Name    = 'Clash Verge'
        UA      = 'clash-verge/v2.0.0'
        Headers = [ordered]@{}
    }
    $list += [pscustomobject]@{
        Name    = 'sing-box'
        UA      = 'sing-box/1.10.0'
        Headers = [ordered]@{}
    }
    $list += [pscustomobject]@{
        Name    = 'Без User-Agent (обычный запрос)'
        UA      = ''
        Headers = [ordered]@{}
    }
    # Необязательный свой профиль: LWVPN_SUB_UA=INCY/3.0.28 (работает вместе с LWVPN_HWID).
    try {
        $customUa = [string]$env:LWVPN_SUB_UA
        if ($customUa -and $customUa.Trim()) {
            $cu = ($customUa.Trim() -replace '[^\x20-\x7E]', '')
            if ($cu) {
                $list = @([pscustomobject]@{
                    Name    = 'Свой User-Agent (LWVPN_SUB_UA)'
                    UA      = $cu
                    Headers = [ordered]@{ 'x-hwid' = $hwid }
                }) + $list
            }
        }
    } catch { }
    return $list
}

function Invoke-HttpGetDetailed {
    # HTTP GET с возможностью задать User-Agent и произвольные заголовки.
    # Возвращает объект: Status, Text, Error, Headers. Исключений не бросает.
    param([string]$Url, [string]$UserAgent = '', $Headers = $null, [int]$TimeoutMs = 10000)
    $res = [pscustomobject]@{ Status = 0; Text = ''; Error = ''; Headers = @{} }
    try {
        Enable-Tls12
        [System.Net.HttpWebRequest]$req = [System.Net.WebRequest]::Create($Url)
        $req.Method = 'GET'
        $req.Timeout = $TimeoutMs
        $req.ReadWriteTimeout = $TimeoutMs
        if ($UserAgent) { $req.UserAgent = $UserAgent }
        $req.Accept = '*/*'
        $req.AllowAutoRedirect = $true
        if ($Headers) {
            foreach ($k in $Headers.Keys) {
                $hv = [string]$Headers[$k]
                # HttpWebRequest не принимает не-ASCII в значениях заголовков
                $hv = ($hv -replace '[^\x20-\x7E]', '')
                if ($hv) { $req.Headers[[string]$k] = $hv }
            }
        }
        $resp = $req.GetResponse()
        try {
            $res.Status = [int]$resp.StatusCode
            try {
                foreach ($hk in $resp.Headers.AllKeys) { $res.Headers[[string]$hk] = [string]$resp.Headers[$hk] }
            } catch { }
            $stream = $resp.GetResponseStream()
            $ms = New-Object System.IO.MemoryStream
            $stream.CopyTo($ms)
            $res.Text = [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
        } finally {
            $resp.Close()
        }
    } catch {
        # В PowerShell исключение из вызова .NET-метода бывает завёрнуто в
        # MethodInvocationException — ищем WebException и внутри него.
        $we = $null
        $ex = $_.Exception
        for ($depth = 0; $depth -lt 4 -and $ex; $depth++) {
            if ($ex -is [System.Net.WebException]) { $we = $ex; break }
            $ex = $ex.InnerException
        }
        if ($we) {
            try {
                if ($we.Response) {
                    $res.Status = [int]$we.Response.StatusCode
                    try {
                        foreach ($hk in $we.Response.Headers.AllKeys) { $res.Headers[[string]$hk] = [string]$we.Response.Headers[$hk] }
                    } catch { }
                    try {
                        $rs = $we.Response.GetResponseStream()
                        $ms2 = New-Object System.IO.MemoryStream
                        $rs.CopyTo($ms2)
                        $res.Text = [System.Text.Encoding]::UTF8.GetString($ms2.ToArray())
                    } catch { }
                }
            } catch { }
            $res.Error = $we.Message
        } else {
            $res.Error = $_.Exception.Message
        }
    }
    return $res
}

function Invoke-HttpGetText {
    param([string]$Url, [string]$UserAgent = 'v2rayN/7.10.0', [int]$TimeoutMs = 10000)
    $r = Invoke-HttpGetDetailed -Url $Url -UserAgent $UserAgent -TimeoutMs $TimeoutMs
    if ($r.Error) { throw $r.Error }
    return $r.Text
}

function ConvertFrom-XrayJsonText {
    # Панели (Remnawave и т.п.) для Happ/INCY могут отдавать не список vless://,
    # а JSON: массив Xray-конфигов ({"remarks": ..., "outbounds": [...]}) или
    # отдельные VLESS-outbound'ы (в т.ч. в стиле sing-box: type/server/uuid/tls).
    # Функция вытаскивает из них ссылки vless://..., чтобы остальная часть
    # скрипта работала одинаково с любым форматом.
    param([string]$Text)
    $links = @()
    if (-not $Text) { return $links }
    $trim = $Text.Trim()
    if (-not ($trim.StartsWith('[') -or $trim.StartsWith('{'))) { return $links }
    $obj = $null
    try { $obj = ConvertFrom-Json -InputObject $trim } catch { return $links }
    if ($null -eq $obj) { return $links }
    $items = @($obj)
    foreach ($item in $items) {
        if ($null -eq $item) { continue }
        $remarks = ''
        try { if ($item.remarks) { $remarks = [string]$item.remarks } } catch { }
        $outs = @()
        try {
            if ($item.outbounds) { $outs = @($item.outbounds) }
            elseif ($item.config -and $item.config.outbounds) { $outs = @($item.config.outbounds) }
            elseif ($item.proxy) { $outs = @($item) }
        } catch { }
        foreach ($o in $outs) {
            if ($null -eq $o) { continue }
            $proto = ''
            try { if ($o.protocol) { $proto = ([string]$o.protocol).ToLowerInvariant() } } catch { }
            try { if (-not $proto -and $o.type) { $proto = ([string]$o.type).ToLowerInvariant() } } catch { }
            if ($proto -ne 'vless') { continue }

            $addr = ''; $port = 0; $id = ''; $flow = ''; $enc = 'none'
            $net = 'tcp'; $sec = 'none'; $sni = ''; $fp = ''; $pbk = ''; $sid = ''; $spx = ''
            # --- Xray-конфиг: settings.vnext[0] + streamSettings ---
            try {
                if ($o.settings -and $o.settings.vnext) {
                    $vn = @($o.settings.vnext)[0]
                    if ($vn) {
                        if ($vn.address) { $addr = [string]$vn.address }
                        if ($vn.port) { $port = [int]$vn.port }
                        $u = @($vn.users)[0]
                        if ($u) {
                            if ($u.id) { $id = [string]$u.id }
                            if ($u.flow) { $flow = [string]$u.flow }
                            if ($u.encryption) { $enc = [string]$u.encryption }
                        }
                    }
                }
            } catch { }
            try {
                if ($o.streamSettings) {
                    $ss = $o.streamSettings
                    if ($ss.network) { $net = ([string]$ss.network).ToLowerInvariant() }
                    if ($ss.security) { $sec = ([string]$ss.security).ToLowerInvariant() }
                    if ($ss.realitySettings) {
                        $rs = $ss.realitySettings
                        if ($rs.serverName) { $sni = [string]$rs.serverName }
                        if ($rs.fingerprint) { $fp = [string]$rs.fingerprint }
                        if ($rs.password) { $pbk = [string]$rs.password }
                        elseif ($rs.publicKey) { $pbk = [string]$rs.publicKey }
                        if ($rs.shortId) { $sid = [string]$rs.shortId }
                        if ($rs.spiderX) { $spx = [string]$rs.spiderX }
                    }
                }
            } catch { }
            # --- sing-box / плоский формат: server/server_port/uuid/tls ---
            try {
                if (-not $addr -and $o.server) { $addr = [string]$o.server }
                if (($port -le 0) -and $o.server_port) { $port = [int]$o.server_port }
                if (-not $id -and $o.uuid) { $id = [string]$o.uuid }
                if (-not $flow -and $o.flow) { $flow = [string]$o.flow }
                if ($o.transport -and $o.transport.type) { $net = ([string]$o.transport.type).ToLowerInvariant() }
                if ($o.tls) {
                    $tl = $o.tls
                    if ($tl.reality -and $tl.reality.enabled -eq $true) { $sec = 'reality' }
                    elseif ($tl.enabled -eq $true -and $sec -eq 'none') { $sec = 'tls' }
                    if ($tl.server_name) { $sni = [string]$tl.server_name }
                    if ($tl.utls -and $tl.utls.fingerprint) { $fp = [string]$tl.utls.fingerprint }
                    if ($tl.reality) {
                        if ($tl.reality.public_key) { $pbk = [string]$tl.reality.public_key }
                        if ($tl.reality.short_id) { $sid = [string]$tl.reality.short_id }
                    }
                }
            } catch { }

            if (-not $addr -or $port -le 0 -or -not $id) { continue }
            # Интересны только REALITY-узлы; остальные в списке не нужны.
            if ($sec -ne 'reality' -or -not $pbk -or -not $sni) { continue }
            $name = $remarks
            try { if ($o.tag -and ([string]$o.tag) -notmatch '^(proxy|tunnel|out|vless|main)$') { $name = [string]$o.tag } } catch { }
            if (-not $name) { $name = $addr + ':' + $port }
            $hostPart = $addr
            if ($hostPart -match ':' -and -not $hostPart.StartsWith('[')) { $hostPart = '[' + $hostPart + ']' }
            $q = 'encryption=' + [System.Uri]::EscapeDataString($enc) + '&type=' + [System.Uri]::EscapeDataString($net)
            if ($flow) { $q += '&flow=' + [System.Uri]::EscapeDataString($flow) }
            $q += '&security=reality'
            $q += '&sni=' + [System.Uri]::EscapeDataString($sni)
            if ($fp) { $q += '&fp=' + [System.Uri]::EscapeDataString($fp) }
            $q += '&pbk=' + [System.Uri]::EscapeDataString($pbk)
            if ($sid) { $q += '&sid=' + [System.Uri]::EscapeDataString($sid) }
            if ($spx) { $q += '&spx=' + [System.Uri]::EscapeDataString($spx) }
            $link = 'vless://' + [System.Uri]::EscapeDataString($id) + '@' + $hostPart + ':' + [string]$port + '?' + $q + '#' + [System.Uri]::EscapeDataString($name)
            $links += $link
        }
    }
    return $links
}

function ConvertFrom-SubscriptionText {
    param([string]$Text)
    if (-not $Text) { return @() }
    $links = @()
    $trim = $Text.Trim()
    # 0) Ответ — JSON (Xray-конфиги / sing-box outbounds)
    if ($trim.StartsWith('[') -or $trim.StartsWith('{')) {
        $j = @(ConvertFrom-XrayJsonText -Text $Text)
        if ($j.Count -gt 0) { return $j }
    }
    # 1) Ответ уже содержит ссылки как текст
    $found = [regex]::Matches($Text, 'vless://[^\s"''<>]+', 'IgnoreCase')
    if ($found.Count -gt 0) {
        foreach ($m in $found) { $links += $m.Value }
        return $links
    }
    # 2) Классический формат подписки: весь список в base64
    $b64 = ($Text -replace '\s', '')
    $b64 = $b64.Replace('-', '+').Replace('_', '/')
    while (($b64.Length % 4) -ne 0) { $b64 += '=' }
    try {
        $decoded = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($b64))
    } catch {
        return @()
    }
    # 2a) Внутри base64 может быть JSON
    $dtrim = $decoded.Trim()
    if ($dtrim.StartsWith('[') -or $dtrim.StartsWith('{')) {
        $j = @(ConvertFrom-XrayJsonText -Text $decoded)
        if ($j.Count -gt 0) { return $j }
    }
    # 2b) Или обычный список vless://
    $found = [regex]::Matches($decoded, 'vless://[^\s"''<>]+', 'IgnoreCase')
    foreach ($m in $found) { $links += $m.Value }
    return $links
}

function Get-SubscriptionCacheKey {
    # Ключ кэша подписки: ссылка + HWID. Если сменилась ссылка ИЛИ HWID,
    # старый список серверов не используем — качаем заново.
    param([string]$VpnDir, [string]$Url)
    $h = ''
    try { $h = Get-ConfiguredHwid -VpnDir $VpnDir } catch { }
    return (Get-UrlHash -Url ($Url + '|hwid|' + $h))
}

function Get-UrlHash {
    # Короткий хэш ссылки (чтобы понимать, изменилась ли ссылка подписки)
    param([string]$Url)
    try {
        $sha = New-Object System.Security.Cryptography.SHA1Managed
        $bytes = $sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Url.Trim()))
        return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
    } catch { return '' }
}

function Get-HwidStatusNote {
    # Расшифровка заголовков ответа Remnawave-подобных панелей про HWID.
    param($Headers)
    if (-not $Headers) { return '' }
    $notes = @()
    try {
        $v = ''
        if ($Headers.ContainsKey('x-hwid-max-devices-reached')) { $v = [string]$Headers['x-hwid-max-devices-reached'] }
        if ($v -match '^(true|1|yes|on)$') { $notes += 'лимит устройств исчерпан' }
        $v = ''
        if ($Headers.ContainsKey('x-hwid-not-supported')) { $v = [string]$Headers['x-hwid-not-supported'] }
        if ($v -match '^(true|1|yes|on)$') { $notes += 'HWID не принят' }
        $v = ''
        if ($Headers.ContainsKey('x-hwid-limit')) { $v = [string]$Headers['x-hwid-limit'] }
        if ($v -match '^(true|1|yes|on)$') { $notes += 'лимит устройств' }
        $v = ''
        if ($Headers.ContainsKey('x-hwid-active')) { $v = [string]$Headers['x-hwid-active'] }
        if ($v -match '^(true|1|yes|on)$') { $notes += 'HWID-лимит активен' }
    } catch { }
    return ($notes -join ', ')
}

function Get-SubscriptionStubNames {
    # Имена ссылок-заглушек, которые панель отдаёт вместо серверов
    # («❌ Приложение не поддерживается», «Используйте INCY или Happ» и т.п.).
    param($Links)
    $names = @()
    foreach ($lnk in @($Links)) {
        $s = Parse-VlessLink -Link $lnk -Index 0
        if ($null -eq $s) { continue }
        $isStub = $false
        if ($s.Host -eq '0.0.0.0' -or $s.Host -eq '::' -or $s.Host -eq 'example.com') { $isStub = $true }
        if ($s.Port -le 1) { $isStub = $true }
        if ($s.Uuid -match '^0+(-0+)*$') { $isStub = $true }
        $nm = ([string]$s.Name).ToLowerInvariant()
        if ($nm -match 'не поддерживается|not supported|установите|используйте|hwid|обновите') { $isStub = $true }
        if ($isStub -and ($names -notcontains $s.Name)) { $names += $s.Name }
    }
    return $names
}

function Get-RunningSocksPort {
    # Порт локального SOCKS5 уже запущенного xray.exe этого комплекта (runtime\active.json
    # + живой процесс + порт слушается). 0 = туннеля нет.
    param([string]$VpnDir)
    try {
        $p = Join-Path $VpnDir 'runtime\active.json'
        if (-not (Test-Path -LiteralPath $p)) { return 0 }
        $o = ConvertFrom-Json (Read-Utf8Text -Path $p)
        if (-not $o -or -not $o.pid -or -not $o.socksPort) { return 0 }
        $alive = $false
        try {
            $proc = [System.Diagnostics.Process]::GetProcessById([int]$o.pid)
            if ($proc -and -not $proc.HasExited) { $alive = $true }
        } catch { $alive = $false }
        if (-not $alive) { return 0 }
        $port = [int]$o.socksPort
        if ($port -lt 1 -or $port -gt 65535) { return 0 }
        if (-not (Test-TcpPortInUse -Port $port)) { return 0 }
        return $port
    } catch { return 0 }
}

function Invoke-CurlViaSocks {
    # HTTP GET через локальный SOCKS5 (socks5h — DNS решает сервер) с помощью curl.exe.
    # Нужен только как запасной путь: когда домен подписки напрямую недоступен
    # (блокировка провайдером), но VPN уже поднят. Возвращает Status, Text, Error, Headers.
    param([string]$Url, [string]$UserAgent = '', $Headers = $null, [int]$SocksPort = 0, [int]$TimeoutMs = 15000)
    $res = [pscustomobject]@{ Status = 0; Text = ''; Error = ''; Headers = @{} }
    try {
        $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
        if (-not (Test-Path -LiteralPath $curl)) { $res.Error = 'curl.exe не найден'; return $res }
        if ($SocksPort -lt 1) { $res.Error = 'SOCKS-порт не задан'; return $res }
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $curl
        $sec = [int][Math]::Max(3, [Math]::Ceiling($TimeoutMs / 1000.0))
        $curlArgs = @('-s', '-L', '--max-time', [string]$sec, '--socks5-hostname', ('127.0.0.1:' + $SocksPort), "-w", "`n__LW_HTTP__:%{http_code}", '-o', '-')
        if ($UserAgent) { $curlArgs += @('-A', $UserAgent) }
        if ($Headers) {
            foreach ($k in $Headers.Keys) {
                $hv = ([string]$Headers[$k]) -replace '[^\x20-\x7E]', ''
                if ($hv) { $curlArgs += @('-H', ([string]$k + ': ' + $hv)) }
            }
        }
        $curlArgs += $Url
        $quoted = @()
        foreach ($a in $curlArgs) { $quoted += ('"' + ([string]$a).Replace('"', '\"') + '"') }
        $psi.Arguments = ($quoted -join ' ')
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $p = [System.Diagnostics.Process]::Start($psi)
        $outTask = $p.StandardOutput.ReadToEndAsync()
        if (-not $p.WaitForExit($TimeoutMs + 2000)) {
            try { $p.Kill() } catch { }
            $res.Error = 'curl: таймаут'
            return $res
        }
        $txt = $outTask.GetAwaiter().GetResult()
        $bi = $txt.LastIndexOf('__LW_HTTP__:')
        if ($bi -ge 0) {
            $code = $txt.Substring($bi + 12).Trim()
            $txt = $txt.Substring(0, $bi)
            $n = 0
            if ([int]::TryParse($code, [ref]$n)) { $res.Status = $n }
        }
        $txt = $txt.TrimStart("`r", "`n")
        $res.Text = $txt
        if ($res.Status -lt 200 -or $res.Status -ge 400) {
            if ($res.Status -ge 400) { $res.Error = 'curl: HTTP ' + $res.Status } else { $res.Error = 'curl: нет ответа' }
        }
    } catch {
        $res.Error = $_.Exception.Message
    }
    return $res
}

function Update-SubscriptionCache {
    # Скачивает подписку, перебирая профили клиентов (INCY/Happ/v2RayTun/...).
    # Панель может отдавать заглушку «Приложение не поддерживается / Используйте
    # INCY или Happ» — для незнакомого клиента, чужого или неверного по формату
    # HWID, либо когда исчерпан лимит устройств. Поэтому берётся ответ с
    # наибольшим числом настоящих VLESS+REALITY серверов; перебор
    # останавливается на первом таком ответе.
    param([string]$VpnDir, [string]$Url)
    $subDir = Join-Path $VpnDir 'sub'
    $profiles = @(Get-SubscriptionClientProfiles -VpnDir $VpnDir)
    $chosen = $null
    $bestScore = -1
    $bestLinks = @()
    $bestHint = ''
    $bestHeaders = $null
    $bestText = ''
    $tried = @()
    $lastErr = ''
    $anyHttpAnswer = $false
    $connFail = 0
    foreach ($p in $profiles) {
        # Если два запроса подряд вообще не дошли до сервера (сеть/блокировка),
        # не ждём по 10 секунд на каждый из оставшихся профилей — переходим
        # к запасному пути (через VPN, если он поднят).
        if ($connFail -ge 2) { break }
        $r = Invoke-HttpGetDetailed -Url $Url -UserAgent $p.UA -Headers $p.Headers -TimeoutMs 10000
        if ($r.Status -eq 0 -and $r.Error) { $connFail++ } else { $connFail = 0 }
        $found = @()
        $good = 0
        $hint = ''
        if ($r.Status -ge 200 -and $r.Status -lt 400) { $anyHttpAnswer = $true }
        if ($r.Text) {
            $found = @(ConvertFrom-SubscriptionText -Text $r.Text)
            $good = @(Get-RealityServers -Links $found).Count
            $hint = Get-HwidStatusNote -Headers $r.Headers
        }
        $line = $p.Name + ' (HTTP ' + $r.Status + ', ссылок: ' + $found.Count + ', REALITY: ' + $good
        if ($hint) { $line += ', HWID: ' + $hint }
        if ($r.Error) { $line += ', ошибка: ' + $r.Error }
        $tried += ($line + ')')
        if ($r.Error) { $lastErr = $r.Error }
        # Оценка: важнее всего число подходящих VLESS+REALITY серверов
        # (заглушки «Приложение не поддерживается» — тоже vless-ссылки, но не REALITY).
        $score = ($good * 1000) + $found.Count
        if ($found.Count -gt 0 -and $score -gt $bestScore) {
            $bestScore = $score
            $bestLinks = $found
            $chosen = $p
            $bestHint = $hint
            $bestHeaders = $r.Headers
            $bestText = $r.Text
        }
        if ($good -gt 0) { break }
    }
    $links = @($bestLinks)
    $goodCount = @(Get-RealityServers -Links $links).Count

    # Запасной путь: если напрямую ни один клиент не ответил (сеть/блокировка домена
    # подписки), но VPN уже поднят — пробуем те же запросы через локальный SOCKS5
    # (как socks5h: DNS решает сервер). Через туннель берём ответ даже без REALITY,
    # чтобы увидеть заглушку/диагностику сервера.
    if (-not $anyHttpAnswer -and @($bestLinks).Count -eq 0) {
        $socksPort = 0
        try { $socksPort = Get-RunningSocksPort -VpnDir $VpnDir } catch { $socksPort = 0 }
        if ($socksPort -gt 0) {
            $via = @()
            foreach ($p in $profiles) {
                if ($via.Count -ge 4) { break }
                $via += $p
            }
            foreach ($p in $via) {
                $r = Invoke-CurlViaSocks -Url $Url -UserAgent $p.UA -Headers $p.Headers -SocksPort $socksPort -TimeoutMs 15000
                $found = @()
                $good2 = 0
                $hint2 = ''
                if ($r.Text) {
                    $found = @(ConvertFrom-SubscriptionText -Text $r.Text)
                    $good2 = @(Get-RealityServers -Links $found).Count
                }
                $line2 = 'через VPN ' + $p.Name + ' (HTTP ' + $r.Status + ', ссылок: ' + $found.Count + ', REALITY: ' + $good2
                if ($r.Error) { $line2 += ', ошибка: ' + $r.Error }
                $tried += ($line2 + ')')
                if ($r.Error) { $lastErr = $r.Error }
                $score2 = ($good2 * 1000) + $found.Count
                if ($found.Count -gt 0 -and $score2 -gt $bestScore) {
                    $bestScore = $score2
                    $bestLinks = $found
                    $chosen = $p
                    $bestHint = $hint2
                    $bestHeaders = $r.Headers
                    $bestText = $r.Text
                }
                if ($good2 -gt 0) { break }
            }
            $links = @($bestLinks)
            $goodCount = @(Get-RealityServers -Links $links).Count
        }
    }

    # Диагностика: сырой ответ, заголовки, что ответил каждый клиент.
    if ($bestText) { Write-Utf8NoBom -Path (Join-Path $subDir 'last_response.txt') -Text $bestText }
    if ($bestHeaders) {
        $hlines = @()
        try {
            foreach ($hk in $bestHeaders.Keys) { $hlines += ([string]$hk + ': ' + [string]$bestHeaders[$hk]) }
        } catch { }
        if ($hlines.Count -gt 0) {
            Write-Utf8NoBom -Path (Join-Path $subDir 'last_headers.txt') -Text (($hlines -join "`r`n") + "`r`n")
        }
    }
    Write-Utf8NoBom -Path (Join-Path $subDir 'sub_attempts.txt') -Text (($tried -join "`r`n") + "`r`n")
    $hwidNoteFile = Join-Path $subDir 'hwid_status.txt'
    if ($bestHint) {
        Write-Utf8NoBom -Path $hwidNoteFile -Text ($bestHint + "`r`n")
    } else {
        try { if (Test-Path -LiteralPath $hwidNoteFile) { Remove-Item -LiteralPath $hwidNoteFile -Force } } catch { }
    }

    if ($links.Count -eq 0) {
        if ($lastErr -and -not $bestText) { throw ('Не удалось скачать подписку: ' + $lastErr + ' (' + ($tried -join '; ') + ')') }
        throw ('Ответ подписки не содержит ссылок vless:// ни для одного из клиентов (' + ($tried -join '; ') + '). Сырой ответ сохранён в vpn\sub\last_response.txt.')
    }
    if ($goodCount -eq 0) {
        # Панель ответила только заглушками. Рабочий кэш (links.txt) НЕ портим —
        # сохраняем заглушки отдельно для разбора.
        Write-Utf8NoBom -Path (Join-Path $subDir 'stub_links.txt') -Text (($links -join "`r`n") + "`r`n")
        $stubNames = @(Get-SubscriptionStubNames -Links $links)
        $msg = 'Панель отдала заглушку вместо серверов'
        if ($stubNames.Count -gt 0) { $msg += ': ' + ($stubNames -join ' | ') }
        $msg += '. Это значит, что панель не узнала клиента или устройство.'
        if ($bestHint) { $msg += ' Заголовки HWID от сервера: ' + $bestHint + '.' }
        $msg += ' Укажи свой HWID (x-hwid): запусти «2 - Обновить подписку.cmd» и введи HWID/UUID из Happ/INCY или из старых версий, либо впиши его в vpn\hwid.txt. Диагностика: vpn\sub\sub_attempts.txt, last_headers.txt'
        throw $msg
    }

    # Есть настоящие серверы — обновляем кэш.
    try { if (Test-Path -LiteralPath (Join-Path $subDir 'stub_links.txt')) { Remove-Item -LiteralPath (Join-Path $subDir 'stub_links.txt') -Force } } catch { }
    Write-Utf8NoBom -Path (Join-Path $subDir 'links.txt') -Text (($links -join "`r`n") + "`r`n")
    Write-Utf8NoBom -Path (Join-Path $subDir 'links.src') -Text (Get-SubscriptionCacheKey -VpnDir $VpnDir -Url $Url)
    Write-Utf8NoBom -Path (Join-Path $subDir 'links.client') -Text ($chosen.Name + "`r`n")
    return $links
}

function Get-SubscriptionLinks {
    param([string]$VpnDir, [switch]$ForceRefresh)
    $subDir = Join-Path $VpnDir 'sub'
    $cache = Join-Path $subDir 'links.txt'
    $srcFile = Join-Path $subDir 'links.src'
    $url = Get-SubscriptionUrl -VpnDir $VpnDir
    $hasCache = $false
    if (Test-Path -LiteralPath $cache) {
        try {
            $cachedLinks = @(ConvertFrom-SubscriptionText -Text (Read-Utf8Text -Path $cache))
            # Кэш с одними заглушками («Приложение не поддерживается») за рабочий не считаем
            if (@(Get-RealityServers -Links $cachedLinks).Count -gt 0) { $hasCache = $true }
        } catch { $hasCache = $false }
    }
    if (-not $url) {
        if ($ForceRefresh) { throw 'Ссылка на подписку не задана (файл vpn\subscription.txt).' }
        if ($hasCache) { return @(ConvertFrom-SubscriptionText -Text (Read-Utf8Text -Path $cache)) }
        return @()
    }
    $needRefresh = $ForceRefresh -or (-not $hasCache)
    if (-not $needRefresh) {
        try {
            $age = (Get-Date) - (Get-Item -LiteralPath $cache).LastWriteTime
            if ($age.TotalHours -ge 6) { $needRefresh = $true }
            # Ссылка в subscription.txt сменилась — кэш от старой ссылки не используем
            if (Test-Path -LiteralPath $srcFile) {
                $oldHash = (Read-Utf8Text -Path $srcFile).Trim()
                if ($oldHash -and $oldHash -ne (Get-SubscriptionCacheKey -VpnDir $VpnDir -Url $url)) { $needRefresh = $true }
            } else {
                $needRefresh = $true
            }
        } catch { $needRefresh = $true }
    }
    if ($needRefresh) {
        try {
            return @(Update-SubscriptionCache -VpnDir $VpnDir -Url $url)
        } catch {
            $msg = $_.Exception.Message
            if ($hasCache) {
                Write-Host ('Подписка сейчас недоступна (' + $msg + '). Использую сохранённый список серверов.') -ForegroundColor Yellow
            } else {
                throw ('Не удалось получить подписку: ' + $msg)
            }
        }
    }
    if ($hasCache) {
        return @(ConvertFrom-SubscriptionText -Text (Read-Utf8Text -Path $cache))
    }
    return @()
}

# ------------------------------------------------------------- разбор ссылок -

function Get-QParam {
    param($Dict, [string]$Key, [string]$Default = '')
    if ($Dict.ContainsKey($Key)) {
        $v = $Dict[$Key]
        if ($null -eq $v) { return $Default }
        return [string]$v
    }
    return $Default
}

function Parse-VlessLink {
    param([string]$Link, [int]$Index = 0)
    $rx = '^vless://(?<uuid>[^@/?]+)@(?<host>\[[0-9A-Fa-f:\.]+\]|[^:/?#]+)(?::(?<port>\d+))?/?(?:\?(?<query>[^#]*))?(?:#(?<name>.*))?$'
    $m = [regex]::Match($Link, $rx, 'IgnoreCase')
    if (-not $m.Success) { return $null }
    $uuid = ([System.Uri]::UnescapeDataString($m.Groups['uuid'].Value)).Trim()
    $hostStr = $m.Groups['host'].Value
    if ($hostStr.StartsWith('[') -and $hostStr.EndsWith(']')) {
        $hostStr = $hostStr.Substring(1, $hostStr.Length - 2)
    }
    $port = 443
    if ($m.Groups['port'].Success) {
        $port = 0
        if (-not [int]::TryParse($m.Groups['port'].Value, [ref]$port)) { return $null }
    }
    if ($port -lt 1 -or $port -gt 65535) { return $null }

    $q = @{}
    if ($m.Groups['query'].Success) {
        foreach ($pair in ($m.Groups['query'].Value -split '&')) {
            if ($pair.Length -eq 0) { continue }
            $idx = $pair.IndexOf('=')
            if ($idx -lt 0) { $k = $pair; $v = '' } else { $k = $pair.Substring(0, $idx); $v = $pair.Substring($idx + 1) }
            $k = ([System.Uri]::UnescapeDataString($k)).ToLowerInvariant()
            $q[$k] = [System.Uri]::UnescapeDataString($v)
        }
    }

    $security = (Get-QParam $q 'security' '').ToLowerInvariant()
    $type = (Get-QParam $q 'type' 'tcp').ToLowerInvariant()
    $headerType = (Get-QParam $q 'headertype' 'none').ToLowerInvariant()
    $flow = Get-QParam $q 'flow' ''
    $encryption = Get-QParam $q 'encryption' 'none'
    if (-not $encryption) { $encryption = 'none' }
    $sni = Get-QParam $q 'sni' ''
    $fp = (Get-QParam $q 'fp' 'chrome').ToLowerInvariant()
    $pbk = Get-QParam $q 'pbk' ''
    $sid = Get-QParam $q 'sid' ''
    if (-not $sid) { $sid = Get-QParam $q 'shortid' '' }
    $spx = Get-QParam $q 'spx' ''

    $name = ''
    if ($m.Groups['name'].Success) {
        $name = ([System.Uri]::UnescapeDataString($m.Groups['name'].Value)).Trim()
    }
    if (-not $name) {
        if ($Index -gt 0) { $name = 'Сервер ' + $Index } else { $name = $hostStr + ':' + $port }
    }

    $reason = ''
    if (-not $uuid) { $reason = 'нет UUID' }
    elseif ($security -ne 'reality') { $reason = 'не REALITY (security=' + $security + ')' }
    elseif ($type -ne 'tcp' -and $type -ne 'raw') { $reason = 'транспорт ' + $type + ' не поддерживается (нужен tcp)' }
    elseif ($headerType -ne 'none' -and $headerType -ne '') { $reason = 'headerType=' + $headerType + ' не поддерживается' }
    elseif (-not $pbk) { $reason = 'нет public key (pbk)' }
    elseif (-not $sni) { $reason = 'нет SNI (sni)' }
    elseif ($encryption.ToLowerInvariant() -ne 'none') { $reason = 'encryption=' + $encryption + ' не поддерживается (нужен none)' }
    elseif ($flow -and $flow -ne 'xtls-rprx-vision' -and $flow -ne 'xtls-rprx-vision-udp443') { $reason = 'flow=' + $flow + ' не поддерживается' }

    if (-not $reason) {
        $pbk = $pbk.Trim().TrimEnd([char]'=').Replace('+', '-').Replace('/', '_')
        if ($fp -notmatch '^(chrome|firefox|safari|ios|android|edge|360|qq|random|randomized)$') { $fp = 'chrome' }
        if ($sid -notmatch '^([0-9a-fA-F]{2}){0,8}$') { $sid = '' }
        if (-not $spx) { $spx = '/' }
        if (-not $spx.StartsWith('/')) { $spx = '/' + $spx }
    }

    return [pscustomobject]@{
        Name       = $name
        Host       = $hostStr
        Port       = $port
        Uuid       = $uuid
        Flow       = $flow
        Encryption = $encryption
        Sni        = $sni
        Fp         = $fp
        Pbk        = $pbk
        Sid        = $sid
        Spx        = $spx
        Key        = ($name + '|' + $hostStr + ':' + $port)
        Supported  = ($reason.Length -eq 0)
        Reason     = $reason
    }
}

function Get-RealityServers {
    param($Links)
    $list = @()
    $seen = @{}
    $i = 0
    foreach ($lnk in @($Links)) {
        $i++
        $s = Parse-VlessLink -Link $lnk -Index $i
        if ($null -eq $s) { continue }
        if (-not $s.Supported) { continue }
        if ($seen.ContainsKey($s.Key)) { continue }
        $seen[$s.Key] = $true
        $list += $s
    }
    return $list
}

# ---------------------------------------------------------------- состояние -

function Get-State {
    param([string]$VpnDir)
    $p = Join-Path $VpnDir 'state.json'
    $state = @{ pinnedKey = $null; lastWorkingKey = $null }
    if (Test-Path -LiteralPath $p) {
        try {
            $obj = ConvertFrom-Json (Read-Utf8Text -Path $p)
            if ($obj) {
                if ($obj.pinnedKey) { $state['pinnedKey'] = [string]$obj.pinnedKey }
                if ($obj.lastWorkingKey) { $state['lastWorkingKey'] = [string]$obj.lastWorkingKey }
            }
        } catch { }
    }
    return $state
}

function Save-State {
    param([string]$VpnDir, $State)
    $obj = [ordered]@{ pinnedKey = $State['pinnedKey']; lastWorkingKey = $State['lastWorkingKey'] }
    Write-Utf8NoBom -Path (Join-Path $VpnDir 'state.json') -Text (($obj | ConvertTo-Json) + "`n")
}

# ------------------------------------------------------------ конфиг Xray ---

function New-XrayConfigObject {
    param($Server, [int]$SocksPort, [string]$ErrorLogPath)
    $enc = 'none'
    if ($Server.Encryption) { $enc = [string]$Server.Encryption }
    $user = [ordered]@{ id = $Server.Uuid; encryption = $enc }
    if ($Server.Flow) { $user['flow'] = $Server.Flow }

    $outbound = [ordered]@{
        tag      = 'proxy'
        protocol = 'vless'
        settings = [ordered]@{
            vnext = @(
                [ordered]@{
                    address = $Server.Host
                    port    = [int]$Server.Port
                    users   = @($user)
                }
            )
        }
        streamSettings = [ordered]@{
            network          = 'tcp'
            security         = 'reality'
            realitySettings  = [ordered]@{
                serverName  = $Server.Sni
                fingerprint = $Server.Fp
                password    = $Server.Pbk
                shortId     = $Server.Sid
                spiderX     = $Server.Spx
            }
        }
    }

    return [ordered]@{
        log       = [ordered]@{ logLevel = 'warning'; access = 'none'; error = $ErrorLogPath }
        inbounds  = @(
            [ordered]@{
                tag      = 'socks-in'
                listen   = '127.0.0.1'
                port     = $SocksPort
                protocol = 'socks'
                settings = [ordered]@{ auth = 'noauth'; udp = $false; ip = '127.0.0.1' }
            }
        )
        outbounds = @($outbound)
    }
}

function Write-BrowserUserJs {
    param([string]$ProfileDir, [int]$SocksPort)
    # ВАЖНО: файл постоянный (fail-closed). Весь трафик LibreWolf всегда идёт
    # только в локальный SOCKS5 Xray. Если VPN не запущен — браузер просто
    # не откроет сайты, но НИКОГДА не пойдёт напрямую (никаких утечек IP/DNS).
    #
    # Приватность: после закрытия браузера куки, сессии сайтов (токены входа),
    # localStorage/IndexedDB, кэш, данные форм, разрешения и сохранённые пароли
    # стираются (privacy.sanitize.sanitizeOnShutdown). История остаётся — она
        '// Firefox 128+ uses the _v2 preferences instead of the ones above;',
        '// Firefox 136+ splits history and downloads into browsingHistoryAndDownloads.',
        ('user_pref("privacy.clearOnShutdown_v2.cookiesAndStorage", ' + $wipeCookies + ');'),
        ('user_pref("privacy.clearOnShutdown_v2.cache", ' + $wipeOther + ');'),
        ('user_pref("privacy.clearOnShutdown_v2.siteSettings", ' + $wipeOther + ');'),
        'user_pref("privacy.clearOnShutdown_v2.browsingHistoryAndDownloads", false);',
        ('user_pref("privacy.clearOnShutdown_v2.historyFormDataAndDownloads", false);'),
    # лежит в профиле на флешке, а не на ПК. Если нужно оставаться в аккаунтах
    # между запусками — переменная окружения LWVPN_KEEP_SESSION=1.
    $keepSession = $false
    try {
        if ([string]$env:LWVPN_KEEP_SESSION -and [string]$env:LWVPN_KEEP_SESSION -ne '0') { $keepSession = $true }
    } catch { }
    $sanitize = 'true'
    $wipeCookies = 'true'
    $wipeSessions = 'true'
    $wipeOther = 'true'
    if ($keepSession) {
        $sanitize = 'false'
        $wipeCookies = 'false'
        $wipeSessions = 'false'
        $wipeOther = 'false'
    }

    # Скачиваемые файлы — в папку комплекта на флешке, а не в «Загрузки» на ПК.
    $dlDir = ''
    try {
        $lwRoot = Split-Path -Parent (Split-Path -Parent $ProfileDir)
        if ($lwRoot) {
            $dlDir = (Join-Path $lwRoot 'Downloads').Replace('\', '/')
            if (-not (Test-Path -LiteralPath $dlDir)) {
                [void](New-Item -ItemType Directory -Force -Path $dlDir)
            }
        }
    } catch { }

    $lines = @(
        '// Auto-generated by LW-VPN. Do not edit: file is rewritten on session start.',
        '// LibreWolf always uses the local Xray SOCKS5 proxy (VLESS+REALITY).',
        '// No direct connections, no DNS leaks, no WebRTC leaks.',
        'user_pref("network.proxy.type", 1);',
        'user_pref("network.proxy.socks", "127.0.0.1");',
        ('user_pref("network.proxy.socks_port", ' + $SocksPort + ');'),
        'user_pref("network.proxy.socks_version", 5);',
        'user_pref("network.proxy.socks_remote_dns", true);',
        'user_pref("network.proxy.no_proxies_on", "");',
        'user_pref("network.proxy.failover_direct", false);',
        'user_pref("network.proxy.allow_hijacking_localhost", false);',
        'user_pref("media.peerconnection.enabled", false);',
        'user_pref("media.peerconnection.ice.default_address_only", true);',
        'user_pref("media.peerconnection.ice.no_host", true);',
        'user_pref("network.dns.disablePrefetch", true);',
        'user_pref("network.http.http3.enable", false);',
        'user_pref("network.trr.mode", 5);',
        'user_pref("browser.cache.disk.enable", false);',
        'user_pref("browser.cache.disk.smart_size.enabled", false);',
        'user_pref("browser.cache.memory.enable", true);',
        'user_pref("browser.sessionstore.interval", 60000);',
        'user_pref("network.captive-portal-service.enabled", false);',
        '// Nothing about the session is kept after the browser closes: cookies,',
        '// site storage (localStorage/IndexedDB), HTTP cache, form data, permissions,',
        '// saved passwords and auth tokens are wiped on shutdown. History itself is',
        '// kept so the "history" tab still works, but it stays on the flash drive.',
        ('user_pref("privacy.clearOnShutdown.cookies", ' + $wipeCookies + ');'),
        ('user_pref("privacy.clearOnShutdown.sessions", ' + $wipeSessions + ');'),
        ('user_pref("privacy.clearOnShutdown.cache", ' + $wipeOther + ');'),
        ('user_pref("privacy.clearOnShutdown.formdata", ' + $wipeOther + ');'),
        ('user_pref("privacy.clearOnShutdown.offlineApps", ' + $wipeOther + ');'),
        ('user_pref("privacy.clearOnShutdown.siteSettings", ' + $wipeOther + ');'),
        'user_pref("privacy.clearOnShutdown.history", false);',
        ('user_pref("privacy.clearOnShutdown.downloads", ' + $wipeOther + ');'),
        ('user_pref("privacy.sanitize.sanitizeOnShutdown", ' + $sanitize + ');'),
        'user_pref("signon.rememberSignons", false);'
    )
    if ($dlDir) {
        $lines += 'user_pref("browser.download.folderList", 2);'
        $lines += ('user_pref("browser.download.dir", "' + $dlDir + '");')
        $lines += 'user_pref("browser.download.useDownloadDir", true);'
        $lines += 'user_pref("browser.download.always_ask_before_handling_new_types", false);'
    }
    if (-not (Test-Path -LiteralPath $ProfileDir)) {
        [void](New-Item -ItemType Directory -Force -Path $ProfileDir)
    }
    Write-Utf8NoBom -Path (Join-Path $ProfileDir 'user.js') -Text (($lines -join "`r`n") + "`r`n")
}

# --------------------------------------------------------- сеть и процессы --

function Test-TcpPortInUse {
    param([int]$Port)
    # Основной способ: список активных TCP-прослушивателей (работает в .NET Framework без прав администратора).
    try {
        $listeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
        foreach ($ep in $listeners) {
            if ($ep.Port -eq $Port) { return $true }
        }
        return $false
    } catch { }
    # Запасной способ: пробуем подключиться.
    $c = $null
    try {
        $c = New-Object System.Net.Sockets.TcpClient
        $iar = $c.BeginConnect('127.0.0.1', $Port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne(250)) {
            $c.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        if ($c) { try { $c.Close() } catch { } }
    }
}

function Get-FreeSocksPort {
    param([int]$Preferred = 10808)
    for ($p = $Preferred; $p -lt ($Preferred + 25); $p++) {
        if (-not (Test-TcpPortInUse -Port $p)) { return $p }
    }
    return 0
}

function Read-StreamExact {
    param([System.IO.Stream]$Stream, [byte[]]$Buffer, [int]$Count)
    $off = 0
    while ($off -lt $Count) {
        $n = $Stream.Read($Buffer, $off, $Count - $off)
        if ($n -le 0) { return $false }
        $off += $n
    }
    return $true
}

function Invoke-SocksHttpGet {
    param([int]$SocksPort, [string]$TargetHost, [int]$TargetPort = 80, [string]$Path = '/', [int]$TimeoutMs = 8000)
    $tcp = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $tcp.BeginConnect('127.0.0.1', $SocksPort, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne($TimeoutMs)) { return $null }
        $tcp.EndConnect($iar)
        $tcp.ReceiveTimeout = $TimeoutMs
        $tcp.SendTimeout = $TimeoutMs
        $stream = $tcp.GetStream()

        # Приветствие SOCKS5: версия 5, 1 метод, без авторизации
        $greet = [byte[]]@(5, 1, 0)
        $stream.Write($greet, 0, $greet.Length)
        $rep = New-Object byte[] 2
        if (-not (Read-StreamExact -Stream $stream -Buffer $rep -Count 2)) { return $null }
        if ($rep[0] -ne 5 -or $rep[1] -ne 0) { return $null }

        # Запрос CONNECT по доменному имени (DNS решает сам Xray/сервер)
        $hostBytes = [System.Text.Encoding]::ASCII.GetBytes($TargetHost)
        if ($hostBytes.Length -gt 255) { return $null }
        $req = New-Object System.Collections.Generic.List[byte]
        $req.Add([byte]5)
        $req.Add([byte]1)
        $req.Add([byte]0)
        $req.Add([byte]3)
        $req.Add([byte]$hostBytes.Length)
        $req.AddRange($hostBytes)
        $req.Add([byte](($TargetPort -shr 8) -band 0xFF))
        $req.Add([byte]($TargetPort -band 0xFF))
        $reqBytes = $req.ToArray()
        $stream.Write($reqBytes, 0, $reqBytes.Length)

        $hdr = New-Object byte[] 4
        if (-not (Read-StreamExact -Stream $stream -Buffer $hdr -Count 4)) { return $null }
        if ($hdr[0] -ne 5 -or $hdr[1] -ne 0) { return $null }
        $addrLen = 0
        if ($hdr[3] -eq 1) { $addrLen = 4 }
        elseif ($hdr[3] -eq 4) { $addrLen = 16 }
        elseif ($hdr[3] -eq 3) {
            $lb = New-Object byte[] 1
            if (-not (Read-StreamExact -Stream $stream -Buffer $lb -Count 1)) { return $null }
            $addrLen = [int]$lb[0]
        } else { return $null }
        $skip = New-Object byte[] ($addrLen + 2)
        if (-not (Read-StreamExact -Stream $stream -Buffer $skip -Count $skip.Length)) { return $null }

        # Простой HTTP-запрос через установленный туннель
        $reqText = "GET " + $Path + " HTTP/1.1`r`nHost: " + $TargetHost + "`r`nUser-Agent: LW-VPN-check`r`nConnection: close`r`n`r`n"
        $reqBytes = [System.Text.Encoding]::ASCII.GetBytes($reqText)
        $stream.Write($reqBytes, 0, $reqBytes.Length)

        $ms = New-Object System.IO.MemoryStream
        $buf = New-Object byte[] 4096
        while ($true) {
            $n = $stream.Read($buf, 0, $buf.Length)
            if ($n -le 0) { break }
            $ms.Write($buf, 0, $n)
            if ($ms.Length -gt 65536) { break }
        }
        $all = [System.Text.Encoding]::ASCII.GetString($ms.ToArray())
        $idx = $all.IndexOf("`r`n`r`n")
        if ($idx -lt 0) { return $null }
        $head = $all.Substring(0, $idx)
        if ($head -notmatch '^HTTP/1\.[01] 200') { return $null }
        return $all.Substring($idx + 4).Trim()
    } catch {
        return $null
    } finally {
        try { $tcp.Close() } catch { }
    }
}

function Get-IpFromText {
    param([string]$Body)
    if (-not $Body) { return $null }
    # Берём первый токен, похожий на IP-адрес (устойчиво к chunked-ответам и переводам строк)
    foreach ($tok in ($Body -split '\s+')) {
        $t = $tok.Trim()
        if (-not $t) { continue }
        if ($t -match '^(\d{1,3}\.){3}\d{1,3}$') { return $t }
        if ($t -match '^[0-9a-fA-F]{1,4}(:[0-9a-fA-F]{0,4}){2,7}$') { return $t }
    }
    return $null
}

function Get-VpnExitIp {
    # Проверяет, что через только что поднятый Xray реально ходит трафик в интернет,
    # и возвращает внешний IP (или $null). Пробует несколько сервисов и два способа:
    # curl.exe по HTTPS через SOCKS5 и свой HTTP-запрос по SOCKS5 (без TLS).
    param([int]$SocksPort, [int]$TimeoutMs = 10000)
    $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)
    $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
    $haveCurl = $false
    try { $haveCurl = Test-Path -LiteralPath $curl } catch { }

    # 1) curl.exe — HTTPS через SOCKS5 с удалённым DNS (socks5h).
    if ($haveCurl) {
        $httpsTargets = @(
            'https://api.ipify.org',
            'https://checkip.amazonaws.com',
            'https://ifconfig.me/ip',
            'https://icanhazip.com'
        )
        foreach ($u in $httpsTargets) {
            $left = [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds
            if ($left -lt 1500) { break }
            $ms = $left
            if ($ms -gt 4000) { $ms = 4000 }
            $sec = [string][int][Math]::Ceiling($ms / 1000.0)
            try {
                $psi = New-Object System.Diagnostics.ProcessStartInfo
                $psi.FileName = $curl
                $psi.Arguments = '-s --max-time ' + $sec + ' --socks5-hostname 127.0.0.1:' + $SocksPort + ' ' + $u
                $psi.UseShellExecute = $false
                $psi.RedirectStandardOutput = $true
                $psi.RedirectStandardError = $true
                $psi.CreateNoWindow = $true
                $p = [System.Diagnostics.Process]::Start($psi)
                $outTask = $p.StandardOutput.ReadToEndAsync()
                if ($p.WaitForExit($ms + 300)) {
                    $txt = $outTask.GetAwaiter().GetResult()
                    $ip = Get-IpFromText -Body $txt
                    if ($ip) { return $ip }
                } else {
                    try { $p.Kill() } catch { }
                }
            } catch { }
        }
    }

    # 2) Простой HTTP-запрос через SOCKS5 (парсим ответ сами — работает и без TLS).
    $httpTargets = @(
        @{ Host = 'api.ipify.org'; Path = '/' },
        @{ Host = 'checkip.amazonaws.com'; Path = '/' },
        @{ Host = 'icanhazip.com'; Path = '/' },
        @{ Host = 'ipinfo.io'; Path = '/ip' },
        @{ Host = 'ifconfig.me'; Path = '/ip' }
    )
    foreach ($ep in $httpTargets) {
        $left = [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds
        if ($left -lt 1200) { break }
        $tryMs = $left
        if ($tryMs -gt 3500) { $tryMs = 3500 }
        $body = Invoke-SocksHttpGet -SocksPort $SocksPort -TargetHost $ep.Host -TargetPort 80 -Path $ep.Path -TimeoutMs $tryMs
        $ip = Get-IpFromText -Body $body
        if ($ip) { return $ip }
    }
    return $null
}

function Wait-TcpListen {
    param([int]$Port, [int]$TimeoutMs = 5000, $Process = $null)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $TimeoutMs) {
        if ($Process -and $Process.HasExited) { return $false }
        $c = New-Object System.Net.Sockets.TcpClient
        try {
            $iar = $c.BeginConnect('127.0.0.1', $Port, $null, $null)
            $ok = $iar.AsyncWaitHandle.WaitOne(300)
            if ($ok) {
                $c.EndConnect($iar)
                return $true
            }
        } catch { } finally {
            try { $c.Close() } catch { }
        }
        Start-Sleep -Milliseconds 150
    }
    return $false
}

function Start-XrayProcess {
    param([string]$XrayExe, [string]$WorkDir, [string]$StdOutLog, [string]$StdErrLog)
    $logDir = Split-Path -Parent $StdErrLog
    if (-not (Test-Path -LiteralPath $logDir)) {
        [void](New-Item -ItemType Directory -Force -Path $logDir)
    }
    $argList = @('run', '-c', 'runtime\config.json')
    return Start-Process -FilePath $XrayExe -ArgumentList $argList -WorkingDirectory $WorkDir -WindowStyle Hidden -PassThru -RedirectStandardOutput $StdOutLog -RedirectStandardError $StdErrLog
}

function Stop-ProcessSafe {
    param($Process)
    if ($null -eq $Process) { return }
    try {
        if (-not $Process.HasExited) {
            Stop-Process -Id $Process.Id -Force -ErrorAction SilentlyContinue
        }
        [void]$Process.WaitForExit(2000)
    } catch { }
}

function Get-XrayFailureDetail {
    param([string]$LogDir)
    foreach ($name in @('xray-stderr.log', 'xray-error.log', 'xray-stdout.log')) {
        $p = Join-Path $LogDir $name
        if (Test-Path -LiteralPath $p) {
            try {
                $lines = @([System.IO.File]::ReadAllLines($p) | Where-Object { $_.Trim().Length -gt 0 })
                if ($lines.Count -gt 0) {
                    $last = $lines[$lines.Count - 1].Trim()
                    if ($last.Length -gt 220) { $last = $last.Substring(0, 220) + '...' }
                    return ($name + ': ' + $last)
                }
            } catch { }
        }
    }
    return $null
}

function Get-OurProcesses {
    # Процессы с указанными именами, запущенные ИЗ папки комплекта (Root).
    # Возвращает объекты с полями Id и Name (Name — как у Win32_Process, с .exe).
    param([string]$Root, [string[]]$Names = @('librewolf.exe', 'LibreWolf-Portable.exe', 'LibreWolf-WinUpdater.exe'))
    $result = @()
    $norm = $Root.TrimEnd('\') + '\'
    foreach ($n in $Names) {
        $base = $n
        if ($base.EndsWith('.exe', [System.StringComparison]::OrdinalIgnoreCase)) {
            $base = $base.Substring(0, $base.Length - 4)
        }
        try {
            $procs = @(Get-Process -Name $base -ErrorAction SilentlyContinue)
            foreach ($pr in $procs) {
                $pathOk = $false
                try {
                    if ($pr.Path) {
                        $pathOk = $pr.Path.StartsWith($norm, [System.StringComparison]::OrdinalIgnoreCase)
                    }
                } catch { }
                if ($pathOk) {
                    $result += [pscustomobject]@{ Id = $pr.Id; Name = ($base + '.exe'); Path = $pr.Path }
                }
            }
        } catch { }
    }
    return $result
}

function Stop-OurXray {
    param([string]$VpnDir)
    $xrayPath = Join-Path $VpnDir 'xray.exe'
    $stopped = 0
    try {
        $procs = @(Get-Process -Name 'xray' -ErrorAction SilentlyContinue)
        foreach ($pr in $procs) {
            $isOurs = $false
            try {
                if ($pr.Path -and $pr.Path.Equals($xrayPath, [System.StringComparison]::OrdinalIgnoreCase)) { $isOurs = $true }
            } catch { }
            if ($isOurs) {
                try {
                    Stop-Process -Id $pr.Id -Force -ErrorAction SilentlyContinue
                    [void]$pr.WaitForExit(2000)
                    $stopped++
                } catch { }
            }
        }
    } catch { }
    $pidFile = Join-Path $VpnDir 'runtime\xray.pid'
    if (Test-Path -LiteralPath $pidFile) {
        Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
    }
    return $stopped
}

function Get-XrayVersion {
    param([string]$XrayExe)
    try {
        $out = (& $XrayExe version 2>&1 | Out-String)
        $m = [regex]::Match($out, 'Xray\s+([0-9][^\s]*)')
        if ($m.Success) { return $m.Groups[1].Value }
        $first = (($out -split "`r?`n") | Where-Object { $_.Trim().Length -gt 0 } | Select-Object -First 1)
        if ($first) { return $first.Trim() }
    } catch { }
    return 'версия неизвестна'
}
