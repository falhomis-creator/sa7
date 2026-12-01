<#
.SYNOPSIS
  Sa7 Portal - first installation on the server (task T030). Safe to run again.

.DESCRIPTION
  Run once after install-prereqs.ps1 and before the first deploy.ps1:
    1. checks what it needs (Administrator, Node, nginx, WinSW, .env, the code under C:\Sa7Portal)
    2. adds the portal's own secrets to .env when missing (random, made by Node; never shown)
    3. creates the runtime folders
    4. builds the backend and checks .env the way the backend will
    5. brings the database up to date
    6. writes the nginx files from deploy\nginx\ (port 8088) and tests them with nginx -t
    7. registers the Windows services Sa7Backend and Sa7Nginx with WinSW. Both run under the
       Windows account that can read the QNAP share: WinSW asks for that account and its password
       (once per service). The password is kept by Windows only, never in a file or this log.
       The account gets the "Log on as a service" right if it does not have it (Windows LSA API,
       as secpol.msc does; no other account or right is touched).
    8. starts them and waits until they answer
    9. firewall: port 8088 open on every network type (Windows calls the hotspot network "Public");
       port 8096 (Jellyfin) is only checked, never opened
   10. Jellyfin: only reported. It stays as it runs today unless -WithJellyfin is given (T015).
   11. checks through nginx: health, the phone view, admin closed, and nginx (as the service
       account) reading an Arabic-named file from the NAS with the same bytes as a direct read

  It never deletes anything, never touches IIS, port 80, Oracle, OSCastPro or C:\sharwa-backups.
  Output is saved to C:\Sa7Portal\logs\install.txt.

.PARAMETER Root
  Install root. Default C:\Sa7Portal.

.PARAMETER Port
  Port for subscribers while testing. Default 8088. Written to .env as SA7_PUBLIC_PORT if missing.

.PARAMETER Reinstall
  Remove and register the two services again (for example to change the Windows account).

.PARAMETER WithJellyfin
  Also make Jellyfin a service (runs deploy\verify\gate-jellyfin-service.ps1 -Apply; T015).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\install.ps1
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [int]$Port = 8088,
    [switch]$Reinstall,
    [switch]$WithJellyfin
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

if (-not (Test-Path (Join-Path $Root 'backend\package.json'))) {
    Write-Host "The portal code is not in $Root (backend\package.json missing). Run: git clone ... $Root" -ForegroundColor Red
    exit 1
}
$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'install.txt'
Start-Transcript -Path $log -Force | Out-Null

$ServiceIds = @('Sa7Backend', 'Sa7Nginx')

function Get-FirewallAllowRules([int]$LocalPort) {
    $filters = @(Get-NetFirewallPortFilter -All -ErrorAction SilentlyContinue | Where-Object { $_.Protocol -eq 'TCP' -and @($_.LocalPort) -contains "$LocalPort" })
    if (-not $filters.Count) { return @() }
    return @($filters | Get-NetFirewallRule -ErrorAction SilentlyContinue |
        Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' })
}

function Test-AllProfiles($Rule) {
    $p = [string]$Rule.Profile
    return ($p -eq 'Any') -or ($p -match 'Domain' -and $p -match 'Private' -and $p -match 'Public')
}

function Install-ServiceFiles([string]$Id, [hashtable]$Values) {
    $dir = Join-Path $P.Services $Id
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $exe = Join-Path $dir "$Id.exe"
    $winsw = Join-Path $P.Tools 'winsw.exe'
    $same = (Test-Path $exe) -and ((Get-FileHash $exe).Hash -eq (Get-FileHash $winsw).Hash)
    if (-not $same) { Copy-Item -Path $winsw -Destination $exe -Force }
    $xml = [IO.File]::ReadAllText((Join-Path $PSScriptRoot "services\$Id.xml.tpl"))
    foreach ($k in $Values.Keys) { $xml = $xml.Replace("{{$k}}", [Security.SecurityElement]::Escape([string]$Values[$k])) }
    if ($xml -match '\{\{[A-Z_]+\}\}') { throw "services\$Id.xml.tpl: a placeholder has no value ($($Matches[0]))" }
    Write-Utf8NoBom (Join-Path $dir "$Id.xml") $xml
    return $exe
}

try {
    # ------------------------------------------------------------------ 1. checks
    Write-Step '1. Checks'
    if (-not (Test-IsAdmin)) { throw 'Run PowerShell as Administrator (right-click > Run as administrator).' }
    Add-Check 'PASS' 'Running as Administrator' "$env:USERDOMAIN\$env:USERNAME"

    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) { throw 'Node.js not found: run deploy\install-prereqs.ps1' }
    $nodeVer = (Invoke-NativeCapture 'node' @('-v')).Lines[0]
    if ($nodeVer -notmatch '^v(2[2-9]|[3-9]\d)\.') { throw "Node $nodeVer is too old (22 or newer, 26 expected)" }
    Add-Check 'PASS' 'Node.js' "$nodeVer at $($node.Source)"
    foreach ($f in @($P.NginxExe, (Join-Path $P.Tools 'winsw.exe'), $P.EnvFile, (Join-Path $P.NginxConf 'mime.types'))) {
        if (-not (Test-Path $f)) { throw "Missing: $f (run deploy\install-prereqs.ps1; .env comes from Phase 0)" }
    }
    $nv = (Invoke-NativeCapture $P.NginxExe @('-v')).Lines -join ' '
    Add-Check 'PASS' 'nginx, WinSW and .env present' $nv

    # A test nginx from Phase 0 may still hold the port (phone-test window closed without Ctrl+C).
    $left = Get-LeftoverNginx $P
    if ($left.Count) {
        if (Stop-LeftoverNginx $P) { Add-Check 'PASS' 'Leftover test nginx stopped' "$($left.Count) process(es) from C:\Sa7Portal\nginx that were not the service" }
        else { throw 'a test nginx from C:\Sa7Portal\nginx is still running and would not stop' }
    }
    $svcNginx = Get-Service -Name 'Sa7Nginx' -ErrorAction SilentlyContinue
    if ((-not $svcNginx -or $svcNginx.Status -eq 'Stopped') -and (Test-PortListening $Port)) {
        throw "port $Port is already used by $(Get-PortOwner $Port); stop that program first"
    }
    Add-Check 'PASS' "Port $Port free for Sa7Nginx"

    # ------------------------------------------------------------------ 2. secrets in .env
    Write-Step '2. Portal secrets in .env (values are never shown)'
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'lib\ensure-env.mjs'), '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -ne 0) { throw 'could not prepare .env' }
    Add-Check 'PASS' '.env has the portal secrets'
    $Port = Get-PublicPort $P.EnvFile
    $BackendPort = Get-BackendPort $P.EnvFile

    # ------------------------------------------------------------------ 3. folders
    Write-Step '3. Folders'
    foreach ($d in @('data', 'data\backups', 'data\logos', 'data\apps', 'logs\services', 'cache\img', 'nginx\temp', 'nginx\logs', 'releases', 'services')) {
        New-Item -ItemType Directory -Force -Path (Join-Path $P.Root $d) | Out-Null
    }
    Add-Check 'PASS' 'Runtime folders exist' 'data, logs, cache, releases, services'

    # ------------------------------------------------------------------ 4. backend
    Write-Step '4. Backend build'
    if ((Install-NpmPackages $P.Backend) -ne 0) { throw 'npm ci failed in backend' }
    if ((Invoke-Native 'npm' @('run', 'build') $P.Backend) -ne 0) { throw 'backend build failed' }
    $hash = Get-GitShortHash $P.Root
    if ($hash) {
        Write-Utf8NoBom (Join-Path $P.Backend 'dist\build.json') ((@{ build = $hash; builtAt = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress))
    }
    $r = Invoke-NativeCapture 'node' @('--env-file=..\.env', 'dist\cli\config-check.js') $P.Backend
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -ne 0) { throw '.env is not accepted by the backend (see the problems above, by name)' }
    Add-Check 'PASS' 'Backend built and .env accepted' $(if ($hash) { $hash.Substring(0, 7) } else { 'dev' })

    # ------------------------------------------------------------------ 5. database
    Write-Step '5. Database'
    if ((Invoke-Native 'node' @('--env-file=..\.env', 'dist\cli\migrate.js') $P.Backend) -ne 0) { throw 'database migration failed' }
    Add-Check 'PASS' 'Database up to date' (Join-Path $P.Data 'sa7.db')

    # ------------------------------------------------------------------ 6. nginx files
    Write-Step "6. nginx files (port $Port)"
    if ((Invoke-Native 'node' @('--env-file=..\.env', 'dist\cli\nginx-config.js') $P.Backend) -ne 0) { throw 'nginx files were not accepted by nginx -t' }
    Add-Check 'PASS' 'nginx files written and tested' $P.NginxConf

    # ------------------------------------------------------------------ 7. services
    Write-Step '7. Windows services'
    $values = @{
        SA7_ROOT     = $P.Root
        SA7_ROOT_FWD = $P.RootFwd
        NODE_EXE     = $node.Source
    }
    $granted = @()
    foreach ($id in $ServiceIds) {
        $svc = Get-Service -Name $id -ErrorAction SilentlyContinue
        if ($svc -and $Reinstall) {
            Write-Host "  removing $id to register it again (-Reinstall)"
            [void](Stop-Sa7Service $id)
            [void](Invoke-Native (Join-Path $P.Services "$id\$id.exe") @('uninstall'))
            Start-Sleep -Seconds 2
            $svc = $null
        }
        if ($svc -and $svc.Status -ne 'Stopped') { [void](Stop-Sa7Service $id) }
        $exe = Install-ServiceFiles $id $values
        if (-not $svc) {
            if ($id -eq 'Sa7Nginx' -and (Test-PortListening $Port)) {
                throw "port $Port is already used by $(Get-PortOwner $Port); stop that program first"
            }
            Write-Host ''
            Write-Host "WinSW now registers $id and asks for the Windows account that runs it:" -ForegroundColor Yellow
            Write-Host "  account name : .\Administrator   (the account that can open \\192.168.50.233)"
            Write-Host '  password     : that account''s Windows password (typed here only, not saved in any file)'
            Write-Host '  "log on as a service" question: answer y'
            Write-Host ''
            & $exe install /p
            if (-not (Get-Service -Name $id -ErrorAction SilentlyContinue)) { throw "WinSW did not register $id" }
        }
        $info = Get-ServiceInfo $id
        if ($info.StartName -match 'LocalSystem|LocalService|NetworkService') {
            Add-Check 'WARN' "$id account" "$($info.StartName) cannot read the NAS; run again with -Reinstall and give .\Administrator"
        } else {
            Add-Check 'PASS' "$id registered" "account $($info.StartName), start $($info.StartMode)"
            if ($granted -notcontains $info.StartName) {
                $g = Grant-ServiceLogonRight $info.StartName
                $granted += $info.StartName
                Add-Check 'PASS' "'Log on as a service' for $($info.StartName)" $(if ($g -eq 'granted') { 'given now (Local Security Policy)' } else { 'already there' })
            }
        }
    }

    # ------------------------------------------------------------------ 8. start
    Write-Step '8. Start'
    if (Start-Sa7Service 'Sa7Backend') {
        $code = Wait-HttpStatus "http://127.0.0.1:$BackendPort/api/health" @(200, 503) 90
        if ($code -eq 200) { Add-Check 'PASS' 'Sa7Backend answers' "127.0.0.1:$BackendPort" }
        else { Add-Check 'FAIL' 'Sa7Backend answers' "HTTP $code; see $($P.Logs)\services\Sa7Backend.err.log" }
    }
    if (Start-Sa7Service 'Sa7Nginx') {
        $code = Wait-HttpStatus "http://127.0.0.1:$Port/api/health" @(200) 30
        if ($code -eq 200) { Add-Check 'PASS' 'Sa7Nginx answers' "port $Port" }
        else { Add-Check 'FAIL' 'Sa7Nginx answers' "HTTP $code; see $($P.Nginx)\logs\error.log" }
    }

    # ------------------------------------------------------------------ 9. firewall
    Write-Step '9. Firewall'
    $open = @(Get-FirewallAllowRules $Port)
    $full = @($open | Where-Object { Test-AllProfiles $_ })
    if ($full.Count) {
        Add-Check 'PASS' "Port $Port open on every network type" (($full | ForEach-Object { $_.DisplayName }) -join ', ')
    } else {
        $name = "Sa7 Portal $Port (all networks)"
        New-NetFirewallRule -DisplayName $name -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -Profile Any | Out-Null
        $was = if ($open.Count) { "existing rule(s) cover only some network types: $(($open | ForEach-Object { "$($_.DisplayName) [$($_.Profile)]" }) -join ', ')" } else { 'no rule before' }
        Add-Check 'PASS' "Port $Port opened on every network type" "new rule '$name'; $was"
    }
    $jf = @(Get-FirewallAllowRules 8096)
    if ($jf.Count) { Add-Check 'WARN' 'Port 8096 (Jellyfin) is open in the firewall' "rules: $(($jf | ForEach-Object { $_.DisplayName }) -join ', '); subscribers must not reach it - not changed by this script" }
    else { Add-Check 'PASS' 'Port 8096 (Jellyfin) has no allow rule' }

    # ------------------------------------------------------------------ 10. Jellyfin
    Write-Step '10. Jellyfin'
    if ($WithJellyfin) {
        & (Join-Path $PSScriptRoot 'verify\gate-jellyfin-service.ps1') -Apply
    }
    $jfs = Get-ServiceInfo 'Sa7Jellyfin'
    if ($jfs) { Add-Check $(if ($jfs.State -eq 'Running') { 'PASS' } else { 'WARN' }) 'Sa7Jellyfin service' "state $($jfs.State), account $($jfs.StartName)" }
    elseif (Get-Process -Name jellyfin -ErrorAction SilentlyContinue) { Add-Check 'INFO' 'Jellyfin runs from the tray app (as today)' 'to make it a service later: install.ps1 -WithJellyfin (T015)' }
    else { Add-Check 'WARN' 'Jellyfin is not running' 'start it from the tray; the portal needs it for posters and playback' }

    # ------------------------------------------------------------------ 11. checks through nginx
    Write-Step '11. Checks through nginx'
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'verify\foundation.mjs'), '--mode', 'install', '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -eq 0) { Add-Check 'PASS' 'Checks through nginx' 'health, phone view, admin closed, NAS file through nginx' }
    else { Add-Check 'FAIL' 'Checks through nginx' 'see the lines above' }
} catch {
    Add-Check 'FAIL' 'install stopped' $_.Exception.Message
} finally {
    Write-Host ''
    Write-Host 'Next: powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\deploy.ps1'
    Write-Result 'install' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
