# Sa7 Portal - what cutover-port80.ps1 and cutover-rollback.ps1 share (task T076, FR-011).
# Windows PowerShell 5.1, ASCII only. Dot-sourced after lib\sa7.ps1.

$script:IisSite = 'media'
$script:IisNewPort = 8081
$script:Nginx80Rule = 'Sa7 Portal 80 (nginx)'

# Writes KEY=VALUE in .env: replaces the line of that key (not a comment), or adds it at the end.
# Every other line stays as it is.
function Set-DotEnvValue([string]$EnvFile, [string]$Key, [string]$Value) {
    $lines = @()
    if (Test-Path $EnvFile) { $lines = @([IO.File]::ReadAllLines($EnvFile)) }
    $done = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $t = $lines[$i].Trim()
        if ($t.StartsWith('#')) { continue }
        $eq = $t.IndexOf('=')
        if ($eq -gt 0 -and $t.Substring(0, $eq).Trim() -eq $Key) {
            $lines[$i] = "$Key=$Value"
            $done = $true
        }
    }
    if (-not $done) { $lines += "$Key=$Value" }
    Write-Utf8NoBom $EnvFile (($lines -join "`r`n") + "`r`n")
}

function Import-Iis {
    try {
        Import-Module WebAdministration -ErrorAction Stop
        return $true
    } catch {
        return $false
    }
}

# Every http/https binding of every IIS site: Site, Protocol, Info ("ip:port:host"), Port.
function Get-IisBindings {
    $out = @()
    foreach ($b in @(Get-WebBinding -ErrorAction SilentlyContinue)) {
        $site = ''
        if ([string]$b.ItemXPath -match "@name='([^']+)'") { $site = $Matches[1] }
        $info = [string]$b.bindingInformation
        $port = 0
        if ($info -match '^(.*):(\d+):([^:]*)$') { $port = [int]$Matches[2] }
        $out += [pscustomobject]@{ Site = $site; Protocol = [string]$b.protocol; Info = $info; Port = $port }
    }
    return $out
}

function Format-Bindings($Bindings) {
    if (-not @($Bindings).Count) { return '(none)' }
    return (@($Bindings) | ForEach-Object { "$($_.Site) $($_.Protocol) $($_.Info)" }) -join '; '
}

# "*:80:" -> "*:8081:", "[::]:80:host" -> "[::]:8081:host" (the address and the host name stay).
function Get-InfoWithPort([string]$Info, [int]$Port) {
    if ($Info -match '^(.*):(\d+):([^:]*)$') { return "$($Matches[1]):${Port}:$($Matches[3])" }
    return $Info
}

# Moves the http bindings of a site from one port to another. Returns the new binding texts.
function Move-SiteBindings([string]$Site, [int]$From, [int]$To) {
    $moved = @()
    foreach ($b in @(Get-IisBindings | Where-Object { $_.Site -eq $Site -and $_.Protocol -eq 'http' -and $_.Port -eq $From })) {
        Set-WebBinding -Name $Site -BindingInformation $b.Info -PropertyName Port -Value $To
        $moved += (Get-InfoWithPort $b.Info $To)
    }
    return $moved
}

# Waits until nothing listens on the port. Returns $true when it is free.
function Wait-PortFree([int]$Port, [int]$Seconds) {
    for ($i = 0; $i -lt $Seconds; $i++) {
        if (-not (Test-PortListening $Port)) { return $true }
        Start-Sleep -Seconds 1
    }
    return -not (Test-PortListening $Port)
}

# Ports that listen on the network, except those the cutover moves: to show that nothing else
# (Oracle, the IIS site media1, OSCastPro...) changed.
function Get-OtherListeners([int[]]$Except) {
    $ports = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalAddress -ne '127.0.0.1' -and $_.LocalAddress -ne '::1' -and ($Except -notcontains [int]$_.LocalPort) } |
        ForEach-Object { [int]$_.LocalPort } | Sort-Object -Unique)
    return $ports
}

# Writes the nginx files from .env and the database, and runs "nginx -t" (backend\dist\cli\nginx-config.js).
# Extra: '--reload' (then "nginx -s reload"). A failed test or reload puts the previous files back.
function Invoke-NginxConfig([object]$P, [string[]]$Extra = @()) {
    $r = Invoke-NativeCapture 'node' (@('--env-file=..\.env', 'dist\cli\nginx-config.js') + $Extra) $P.Backend
    foreach ($l in $r.Lines) { Write-Host "    $l" }
    return ($r.Code -eq 0)
}

# Restarts Sa7Backend so that it reads .env again (its nginx manager renders with the port of .env).
function Restart-Backend([object]$P, [int]$Port) {
    if (-not (Stop-Sa7Service 'Sa7Backend' 30)) { return $false }
    if (-not (Start-Sa7Service 'Sa7Backend')) { return $false }
    $s = Wait-HttpStatus "http://127.0.0.1:$Port/api/health" @(200) 40
    return ($s -eq 200)
}
