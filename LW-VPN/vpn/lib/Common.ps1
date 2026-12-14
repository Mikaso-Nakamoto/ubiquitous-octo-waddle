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

function Invoke-HttpGetText {
    param([string]$Url, [string]$UserAgent = 'v2rayN/7.10.0', [int]$TimeoutMs = 10000)
    Enable-Tls12
    [System.Net.HttpWebRequest]$req = [System.Net.WebRequest]::Create($Url)
    $req.Method = 'GET'
    $req.Timeout = $TimeoutMs
    $req.ReadWriteTimeout = $TimeoutMs
    $req.UserAgent = $UserAgent
    $req.Accept = '*/*'
    $req.AllowAutoRedirect = $true
    $resp = $req.GetResponse()
    try {
        $stream = $resp.GetResponseStream()
        $ms = New-Object System.IO.MemoryStream
        $stream.CopyTo($ms)
        $bytes = $ms.ToArray()
        return [System.Text.Encoding]::UTF8.GetString($bytes)
    } finally {
        $resp.Close()
    }
}

function ConvertFrom-SubscriptionText {
    param([string]$Text)
    if (-not $Text) { return @() }
    $links = @()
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
    $found = [regex]::Matches($decoded, 'vless://[^\s"''<>]+', 'IgnoreCase')
    foreach ($m in $found) { $links += $m.Value }
    return $links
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

function Update-SubscriptionCache {
    param([string]$VpnDir, [string]$Url)
    $text = Invoke-HttpGetText -Url $Url -TimeoutMs 10000
    $subDir = Join-Path $VpnDir 'sub'
    Write-Utf8NoBom -Path (Join-Path $subDir 'last_response.txt') -Text $text
    $links = @(ConvertFrom-SubscriptionText -Text $text)
    if ($links.Count -eq 0) {
        throw 'Ответ подписки не содержит ссылок vless:// (сырой ответ сохранён в vpn\sub\last_response.txt). Возможно, ссылка отдаёт формат Clash/sing-box вместо списка vless-ссылок.'
    }
    Write-Utf8NoBom -Path (Join-Path $subDir 'links.txt') -Text (($links -join "`r`n") + "`r`n")
    Write-Utf8NoBom -Path (Join-Path $subDir 'links.src') -Text (Get-UrlHash -Url $Url)
    return $links
}

function Get-SubscriptionLinks {
    param([string]$VpnDir, [switch]$ForceRefresh)
    $subDir = Join-Path $VpnDir 'sub'
    $cache = Join-Path $subDir 'links.txt'
    $srcFile = Join-Path $subDir 'links.src'
    $url = Get-SubscriptionUrl -VpnDir $VpnDir
    $hasCache = Test-Path -LiteralPath $cache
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
                if ($oldHash -and $oldHash -ne (Get-UrlHash -Url $url)) { $needRefresh = $true }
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
                settings = [ordered]@{ auth = 'noauth'; udp = $true; ip = '127.0.0.1' }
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
        'user_pref("network.captive-portal-service.enabled", false);'
    )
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
    param([int]$SocksPort, [int]$TimeoutMs = 8000)
    $deadline = [DateTime]::UtcNow.AddMilliseconds($TimeoutMs)

    # 1) curl.exe (есть в Windows 10 1803+ и Windows 11) — HTTPS через SOCKS5 с удалённым DNS.
    try {
        $curl = Join-Path $env:SystemRoot 'System32\curl.exe'
        if (Test-Path -LiteralPath $curl) {
            $left = [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds
            if ($left -gt 1500) {
                $psi = New-Object System.Diagnostics.ProcessStartInfo
                $psi.FileName = $curl
                $psi.Arguments = '-s --max-time ' + [string][int]($left / 1000) + ' --socks5-hostname 127.0.0.1:' + $SocksPort + ' https://api.ipify.org'
                $psi.UseShellExecute = $false
                $psi.RedirectStandardOutput = $true
                $psi.RedirectStandardError = $true
                $psi.CreateNoWindow = $true
                $p = [System.Diagnostics.Process]::Start($psi)
                $outTask = $p.StandardOutput.ReadToEndAsync()
                if ($p.WaitForExit($left + 500)) {
                    $txt = $outTask.GetAwaiter().GetResult()
                    $ip = Get-IpFromText -Body $txt
                    if ($ip) { return $ip }
                } else {
                    try { $p.Kill() } catch { }
                }
            }
        }
    } catch { }

    # 2) Простой HTTP-запрос через SOCKS5 (парсим ответ сами).
    $endpoints = @(
        @{ Host = 'api.ipify.org'; Path = '/' },
        @{ Host = 'checkip.amazonaws.com'; Path = '/' },
        @{ Host = 'ifconfig.me'; Path = '/ip' }
    )
    foreach ($ep in $endpoints) {
        $left = [int]($deadline - [DateTime]::UtcNow).TotalMilliseconds
        if ($left -lt 1200) { break }
        $body = Invoke-SocksHttpGet -SocksPort $SocksPort -TargetHost $ep.Host -TargetPort 80 -Path $ep.Path -TimeoutMs $left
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
