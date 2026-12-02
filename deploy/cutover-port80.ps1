<#
.SYNOPSIS
  Sa7 Portal - move port 80 from the old IIS site "media" to the portal (task T076, FR-011).

.DESCRIPTION
  Without -Apply it only checks and shows what it would do (nothing changes). Run it like that first.
  With -Apply, at a quiet time:
    1. checks: IIS site "media" bound to 80 and no other site on 80 or 8081; port 8081 free;
       Sa7Nginx and Sa7Backend running; the portal answering on its port now (8088)
    2. saves first, in logs\cutover-<time>\: the firewall policy (firewall.wfw), the IIS
       configuration (applicationHost.config, and Backup-WebConfiguration "sa7-cutover-<time>"),
       and cutover.json (the port before, every IIS binding before)
    3. firewall: inbound allow rule "Sa7 Portal 80 (nginx)" for nginx.exe on TCP 80, every network
       type. The rule "Sa7 Public block IIS" stays: it blocks 80 for the program System (IIS) only.
    4. IIS site "media": its http binding 80 -> 8081 (moved, not deleted), and waits until 80 is free
    5. .env SA7_PUBLIC_PORT=80, the nginx files written again and nginx reloaded (viewings in
       progress continue on the old nginx workers); waits until nginx answers on 80
    6. Sa7Backend restarted, so that its own nginx manager (the admin panel) uses port 80 too
  Then the checks below. If any step after 3 fails, it runs cutover-rollback.ps1 by itself.
  Nothing is deleted. The IIS site "media1" (81, 8080), Oracle and the live folder are not touched.

  When the move is already done it changes nothing and only runs the checks (verify-mvp.ps1 uses
  this). Checks: nginx owns port 80 and answers on 127.0.0.1 and on each network address of the
  server; the old site answers on 8081; the other IIS bindings and the other listening ports are
  as before; the allow rule is there; Sa7Backend started after .env changed.

  To go back: deploy\cutover-rollback.ps1 -Apply (about a minute).
  Output is saved to C:\Sa7Portal\logs\cutover-port80-apply.txt with -Apply, cutover-port80.txt
  without. Windows PowerShell 5.1, ASCII only.

.PARAMETER Root
  Install root. Default C:\Sa7Portal.

.PARAMETER Apply
  Make the move (without it, nothing changes).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\cutover-port80.ps1
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\cutover-port80.ps1 -Apply
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [switch]$Apply
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'lib\sa7.ps1')
. (Join-Path $PSScriptRoot 'lib\cutover.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
# -Apply keeps its own log: verify-mvp.ps1 runs this script again (checks only) right after.
$log = Join-Path $P.Logs $(if ($Apply) { 'cutover-port80-apply.txt' } else { 'cutover-port80.txt' })
Start-Transcript -Path $log -Force | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$touched = $false
$checksOnly = $false

try {
    # ------------------------------------------------------------------ 1. checks
    Write-Step '1. Checks before any change'
    if (-not (Test-IsAdmin)) { Add-Check 'FAIL' 'Run as Administrator' 'right-click PowerShell, Run as administrator'; throw 'not administrator' }
    if (-not (Import-Iis)) { Add-Check 'FAIL' 'IIS module WebAdministration' 'not found on this server'; throw 'no IIS module' }
    if (-not @(Get-Website | Where-Object { $_.Name -eq $IisSite }).Count) { Add-Check 'FAIL' "IIS site '$IisSite'" 'not found'; throw 'no site' }

    $before = @(Get-IisBindings)
    Add-Check 'INFO' 'IIS bindings now' (Format-Bindings $before)
    $oldPort = Get-PublicPort $P.EnvFile
    $backendPort = Get-BackendPort $P.EnvFile
    $media80 = @($before | Where-Object { $_.Site -eq $IisSite -and $_.Protocol -eq 'http' -and $_.Port -eq 80 })
    $media8081 = @($before | Where-Object { $_.Site -eq $IisSite -and $_.Protocol -eq 'http' -and $_.Port -eq $IisNewPort })
    $others80 = @($before | Where-Object { $_.Site -ne $IisSite -and $_.Port -eq 80 })
    $othersNew = @($before | Where-Object { $_.Site -ne $IisSite -and $_.Port -eq $IisNewPort })
    $done = ($oldPort -eq 80 -and -not $media80.Count -and $media8081.Count)

    if ($others80.Count) { Add-Check 'FAIL' 'Port 80 used by another IIS site' "$(Format-Bindings $others80) - not touched; tell Claude"; throw 'another site on 80' }
    if ($othersNew.Count) { Add-Check 'FAIL' "Port $IisNewPort used by another IIS site" "$(Format-Bindings $othersNew) - tell Claude"; throw "another site on $IisNewPort" }
    if (-not $done) {
        if ($oldPort -eq 80) { Add-Check 'FAIL' 'SA7_PUBLIC_PORT is already 80' "but '$IisSite' is not on ${IisNewPort}: a half-done move; run cutover-rollback.ps1 -Apply first"; throw 'half done' }
        if (-not $media80.Count) { Add-Check 'FAIL' "IIS site '$IisSite' on port 80" 'it has no http binding on 80 - nothing to move; tell Claude'; throw 'media not on 80' }
        if ($media8081.Count) { Add-Check 'FAIL' "IIS site '$IisSite'" "already has a binding on $IisNewPort as well - tell Claude"; throw 'media on both' }
        Add-Check 'PASS' "IIS site '$IisSite' on port 80" (Format-Bindings $media80)
        if (Test-PortListening $IisNewPort) { Add-Check 'FAIL' "Port $IisNewPort is free" "used by $(Get-PortOwner $IisNewPort)"; throw "$IisNewPort in use" }
        Add-Check 'PASS' "Port $IisNewPort is free"
        $owner80 = Get-PortOwner 80
        if ($owner80 -and $owner80 -notmatch '^System ') { Add-Check 'FAIL' 'Port 80 belongs to IIS' "used by $owner80 - tell Claude"; throw 'port 80 owner' }
        Add-Check 'PASS' 'Port 80 belongs to IIS now' $(if ($owner80) { $owner80 } else { 'nothing listens (the site is stopped)' })
    }
    foreach ($id in @('Sa7Backend', 'Sa7Nginx')) {
        $s = Get-ServiceInfo $id
        if (-not $s -or $s.State -ne 'Running') { Add-Check 'FAIL' $id $(if ($s) { "state $($s.State)" } else { 'not registered' }); throw "$id not running" }
        Add-Check 'PASS' $id 'running'
    }
    $code = Get-HttpStatus "http://127.0.0.1:$oldPort/api/health" 5
    if ($code -ne 200) { Add-Check 'FAIL' "The portal answers on $oldPort" "GET /api/health gave $code"; throw 'portal not healthy' }
    Add-Check 'PASS' "The portal answers on $oldPort" 'GET /api/health 200'
    $listenBefore = @(Get-OtherListeners @(80, 8088, $oldPort, $IisNewPort))
    Add-Check 'INFO' 'Other ports listening (must stay as they are)' ($listenBefore -join ', ')

    if ($done) {
        Add-Check 'PASS' 'Already moved' "SA7_PUBLIC_PORT=80 and '$IisSite' on $IisNewPort; checks only"
        $checksOnly = $true
    } elseif (-not $Apply) {
        Add-Check 'INFO' 'Would save' 'firewall policy, IIS configuration and cutover.json in logs\cutover-<time>\'
        Add-Check 'INFO' 'Would add' "firewall rule '$Nginx80Rule' (allow nginx.exe TCP 80, every network type)"
        Add-Check 'INFO' 'Would move' "IIS site '$IisSite': $(Format-Bindings $media80) -> port $IisNewPort"
        Add-Check 'INFO' 'Would set' ".env SA7_PUBLIC_PORT=80 (now $oldPort), write the nginx files, reload nginx, restart Sa7Backend"
        Add-Check 'INFO' 'Nothing changed' 'run again with -Apply at a quiet time'
    } else {
        # -------------------------------------------------------------- 2. save first
        Write-Step '2. Save first'
        $dir = Join-Path $P.Logs "cutover-$stamp"
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        $wfw = Join-Path $dir 'firewall.wfw'
        $out = & netsh advfirewall export "$wfw" 2>&1
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path $wfw)) { Add-Check 'FAIL' 'Firewall policy saved' ($out -join ' '); throw 'could not save the firewall policy; nothing changed' }
        Add-Check 'PASS' 'Firewall policy saved' $wfw
        Backup-WebConfiguration -Name "sa7-cutover-$stamp" | Out-Null
        $ahc = Join-Path $env:windir 'System32\inetsrv\config\applicationHost.config'
        if (Test-Path $ahc) { Copy-Item -Path $ahc -Destination (Join-Path $dir 'applicationHost.config') }
        Add-Check 'PASS' 'IIS configuration saved' "Backup-WebConfiguration 'sa7-cutover-$stamp' and $dir\applicationHost.config"
        $state = [pscustomobject]@{
            time = (Get-Date).ToString('s'); previousPort = $oldPort; site = $IisSite; newPort = $IisNewPort
            bindings = @($before | ForEach-Object { [pscustomobject]@{ Site = $_.Site; Protocol = $_.Protocol; Info = $_.Info } })
            listeners = $listenBefore
        }
        Write-Utf8NoBom (Join-Path $dir 'cutover.json') (ConvertTo-Json -InputObject $state -Depth 4)
        Add-Check 'PASS' 'State saved' (Join-Path $dir 'cutover.json')

        # -------------------------------------------------------------- 3. firewall
        Write-Step '3. Firewall: nginx on TCP 80'
        $touched = $true
        $rule = Get-NetFirewallRule -DisplayName $Nginx80Rule -ErrorAction SilentlyContinue
        if ($rule) {
            Enable-NetFirewallRule -DisplayName $Nginx80Rule
            Add-Check 'PASS' 'Allow rule' "'$Nginx80Rule' was there; enabled"
        } else {
            New-NetFirewallRule -DisplayName $Nginx80Rule -Direction Inbound -Action Allow -Protocol TCP -LocalPort 80 -Program $P.NginxExe -Profile Any `
                -Description 'Sa7 Portal (T076): the portal on port 80, for nginx only. IIS stays closed to the subscribers by the rule Sa7 Public block IIS.' | Out-Null
            Add-Check 'PASS' 'Allow rule added' "'$Nginx80Rule' (nginx.exe, TCP 80, every network type)"
        }

        # -------------------------------------------------------------- 4. IIS
        Write-Step "4. IIS site '$IisSite': port 80 -> $IisNewPort"
        $moved = @(Move-SiteBindings $IisSite 80 $IisNewPort)
        Add-Check 'PASS' 'Binding moved' ($moved -join '; ')
        if (-not (Wait-PortFree 80 30)) {
            $diag = @(& netsh http show servicestate view=requestq 2>&1 | Where-Object { "$_" -match ':80/' } | ForEach-Object { "$_".Trim() })
            Add-Check 'FAIL' 'Port 80 freed by IIS' "still used by $(Get-PortOwner 80); http.sys: $($diag -join ' | ')"
            throw 'port 80 not freed'
        }
        Add-Check 'PASS' 'Port 80 freed by IIS'

        # -------------------------------------------------------------- 5. nginx
        Write-Step '5. nginx on port 80'
        Set-DotEnvValue $P.EnvFile 'SA7_PUBLIC_PORT' '80'
        Add-Check 'PASS' '.env' "SA7_PUBLIC_PORT=80 (was $oldPort)"
        if (-not (Invoke-NginxConfig $P @('--reload'))) { Add-Check 'FAIL' 'nginx files and reload' 'see the lines above'; throw 'nginx-config failed' }
        $code = Wait-HttpStatus 'http://127.0.0.1:80/api/health' @(200) 20
        if ($code -ne 200) {
            # The reload did not open port 80: a full restart of Sa7Nginx (cuts the few viewings running now).
            Add-Check 'INFO' 'nginx reload did not open port 80' "GET /api/health gave $code; restarting Sa7Nginx"
            if (-not (Stop-Sa7Service 'Sa7Nginx' 30)) { Add-Check 'FAIL' 'Sa7Nginx stopped' 'did not stop'; throw 'nginx stop' }
            if (-not (Start-Sa7Service 'Sa7Nginx')) { throw 'nginx start' }
            $code = Wait-HttpStatus 'http://127.0.0.1:80/api/health' @(200) 30
        }
        if ($code -ne 200) { Add-Check 'FAIL' 'nginx answers on 80' "GET /api/health gave $code (nginx error log: nginx\logs\error.log)"; throw 'nginx not on 80' }
        Add-Check 'PASS' 'nginx answers on 80' 'GET /api/health 200'

        # -------------------------------------------------------------- 6. backend
        Write-Step '6. Sa7Backend reads .env again'
        if (-not (Restart-Backend $P $backendPort)) { Add-Check 'FAIL' 'Sa7Backend restarted' 'no answer on /api/health within 40 s'; throw 'backend' }
        Add-Check 'PASS' 'Sa7Backend restarted' 'its nginx manager now writes port 80'
        $checksOnly = $true
    }

    # ------------------------------------------------------------------ 7. checks
    if ($checksOnly) {
        Write-Step '7. Checks'
        $owner = Get-PortOwner 80
        if ($owner -match '^nginx ') { Add-Check 'PASS' 'Port 80 belongs to nginx' $owner } else { Add-Check 'FAIL' 'Port 80 belongs to nginx' "owner: $owner" }
        $homeCode = Get-HttpStatus 'http://127.0.0.1/' 5
        Add-Check $(if ($homeCode -eq 200) { 'PASS' } else { 'FAIL' }) 'The portal home page on 80' "http://127.0.0.1/ gave $homeCode"
        $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } | ForEach-Object { $_.IPAddress })
        foreach ($ip in $ips) {
            $c = Get-HttpStatus "http://${ip}/api/health" 5
            Add-Check $(if ($c -eq 200) { 'PASS' } else { 'FAIL' }) "The portal on $ip port 80" "GET /api/health gave $c"
        }
        $old = Get-HttpStatus "http://127.0.0.1:$IisNewPort/" 10
        Add-Check $(if ($old -ne 0) { 'PASS' } else { 'FAIL' }) "Old site '$IisSite' on $IisNewPort" $(if ($old -ne 0) { "answers ($old), from the server only" } else { 'no answer' })
        $after = @(Get-IisBindings)
        $keep = { param($l) (@($l | Where-Object { $_.Site -ne $IisSite } | ForEach-Object { "$($_.Site) $($_.Protocol) $($_.Info)" } | Sort-Object) -join '; ') }
        if (-not $done) {
            $same = (& $keep $before) -eq (& $keep $after)
            Add-Check $(if ($same) { 'PASS' } else { 'FAIL' }) 'Other IIS sites unchanged' (& $keep $after)
            $listenAfter = @(Get-OtherListeners @(80, 8088, $oldPort, $IisNewPort))
            $gone = @($listenBefore | Where-Object { $listenAfter -notcontains $_ })
            if ($gone.Count) { Add-Check 'WARN' 'Other ports listening' "no longer listening: $($gone -join ', ') - may be unrelated; tell Claude" }
            else { Add-Check 'PASS' 'Other ports listening' 'all still there (Oracle, media1, OSCastPro...)' }
        } else {
            Add-Check 'INFO' 'Other IIS sites' (& $keep $after)
        }
        $r = Get-NetFirewallRule -DisplayName $Nginx80Rule -ErrorAction SilentlyContinue
        Add-Check $(if ($r -and $r.Enabled -eq 'True') { 'PASS' } else { 'FAIL' }) "Firewall rule '$Nginx80Rule'" $(if ($r) { "enabled: $($r.Enabled)" } else { 'missing (run this script with -Apply again, or firewall.ps1)' })
        $svc = Get-ServiceInfo 'Sa7Backend'
        $proc = if ($svc -and $svc.ProcessId) { Get-Process -Id $svc.ProcessId -ErrorAction SilentlyContinue } else { $null }
        $envTime = (Get-Item $P.EnvFile).LastWriteTime
        if ($proc -and $proc.StartTime -ge $envTime) { Add-Check 'PASS' 'Sa7Backend started after .env changed' $proc.StartTime.ToString('s') }
        else { Add-Check 'FAIL' 'Sa7Backend started after .env changed' 'restart Sa7Backend (or the admin panel writes the old port)' }
        if ((Get-FailCount) -and $Apply -and -not $done) { Add-Check 'INFO' 'To go back' 'deploy\cutover-rollback.ps1 -Apply (about a minute)' }
        Add-Check 'INFO' 'Next' 'deploy\verify\verify-mvp.ps1, then a phone: http://<server>/ opens the portal; http://<server>:8081 does not open'
    }
} catch {
    if (-not (Get-FailCount)) { Add-Check 'FAIL' 'Unexpected error' $_.Exception.Message }
    if ($touched) {
        Write-Step 'Rolling back by itself (cutover-rollback.ps1 -Apply)'
        $rb = Join-Path $PSScriptRoot 'cutover-rollback.ps1'
        $r = Invoke-NativeCapture 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $rb, '-Root', $Root, '-Apply')
        foreach ($l in $r.Lines) { Write-Host "  $l" }
        if ($r.Code -eq 0) { Add-Check 'PASS' 'Rolled back' 'IIS on 80 and the portal on its old port again (details: logs\cutover-rollback.txt)' }
        else { Add-Check 'FAIL' 'Rollback' 'did not finish - see logs\cutover-rollback.txt and tell Claude' }
    }
} finally {
    Write-Result 'cutover-port80' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
