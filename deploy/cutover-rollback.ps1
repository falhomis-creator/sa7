<#
.SYNOPSIS
  Sa7 Portal - give port 80 back to the old IIS site "media" (task T076, FR-011). About a minute.

.DESCRIPTION
  The reverse of cutover-port80.ps1. Without -Apply it only shows what it would do.
  With -Apply (cutover-port80.ps1 also runs it by itself when the move fails):
    1. .env SA7_PUBLIC_PORT back to the port before the move (from the newest
       logs\cutover-*\cutover.json; 8088 when there is none)
    2. nginx leaves port 80: the nginx files written again for the old port and nginx reloaded,
       so the portal stays on 8088 for testing. If port 80 is still held after that, Sa7Nginx
       is stopped (and started again at step 6)
    3. IIS site "media": its http binding 8081 -> 80, and waits until IIS answers on 80
    4. the firewall rule "Sa7 Portal 80 (nginx)" removed (cutover-port80.ps1 made it)
    5. Sa7Backend restarted, so that the admin panel writes the old port too
    6. Sa7Nginx started again if step 2 stopped it
  Each step runs even if one before it failed, and says so. Nothing else is touched: the site
  "media1", Oracle, the firewall block rules, the saved copies in logs\cutover-*\.
  The whole IIS configuration as it was before the move is also kept: Backup-WebConfiguration
  "sa7-cutover-<time>" (Restore-WebConfiguration) and logs\cutover-<time>\applicationHost.config.
  Output is saved to C:\Sa7Portal\logs\cutover-rollback.txt. Windows PowerShell 5.1, ASCII only.

.PARAMETER Root
  Install root. Default C:\Sa7Portal.

.PARAMETER Apply
  Make the changes (without it, nothing changes).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\cutover-rollback.ps1 -Apply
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
$log = Join-Path $P.Logs 'cutover-rollback.txt'
Start-Transcript -Path $log -Force | Out-Null

try {
    Write-Step '1. Where things are'
    if (-not (Test-IsAdmin)) { Add-Check 'FAIL' 'Run as Administrator' 'right-click PowerShell, Run as administrator'; throw 'not administrator' }
    if (-not (Import-Iis)) { Add-Check 'FAIL' 'IIS module WebAdministration' 'not found on this server'; throw 'no IIS module' }
    if (-not @(Get-Website | Where-Object { $_.Name -eq $IisSite }).Count) { Add-Check 'FAIL' "IIS site '$IisSite'" 'not found'; throw 'no site' }

    $prevPort = 8088
    $stateFile = $null
    $latest = Get-ChildItem -Path $P.Logs -Directory -Filter 'cutover-*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending |
        Where-Object { Test-Path (Join-Path $_.FullName 'cutover.json') } | Select-Object -First 1
    $saved = $null
    if ($latest) {
        $stateFile = Join-Path $latest.FullName 'cutover.json'
        $saved = Get-Content -Raw -Path $stateFile | ConvertFrom-Json
        if ([int]$saved.previousPort -gt 0 -and [int]$saved.previousPort -ne 80) { $prevPort = [int]$saved.previousPort }
        Add-Check 'INFO' 'Saved before the move' "$stateFile (port before: $prevPort)"
    } else {
        Add-Check 'INFO' 'Saved before the move' "no logs\cutover-*\cutover.json; the portal goes back to $prevPort"
    }
    $curPort = Get-PublicPort $P.EnvFile
    $backendPort = Get-BackendPort $P.EnvFile
    $bindings = @(Get-IisBindings)
    Add-Check 'INFO' 'IIS bindings now' (Format-Bindings $bindings)
    $media80 = @($bindings | Where-Object { $_.Site -eq $IisSite -and $_.Protocol -eq 'http' -and $_.Port -eq 80 })
    $mediaNew = @($bindings | Where-Object { $_.Site -eq $IisSite -and $_.Protocol -eq 'http' -and $_.Port -eq $IisNewPort })
    $rule = Get-NetFirewallRule -DisplayName $Nginx80Rule -ErrorAction SilentlyContinue
    Add-Check 'INFO' 'Now' "SA7_PUBLIC_PORT=$curPort; port 80: $(Get-PortOwner 80); '$IisSite' on 80: $($media80.Count), on ${IisNewPort}: $($mediaNew.Count); rule '$Nginx80Rule': $(if ($rule) { 'there' } else { 'none' })"
    if (-not $media80.Count -and -not $mediaNew.Count) { Add-Check 'FAIL' "IIS site '$IisSite'" "no http binding on 80 or $IisNewPort - tell Claude"; throw 'media binding' }

    if ($curPort -ne 80 -and $media80.Count -and -not $mediaNew.Count -and -not $rule) {
        Add-Check 'PASS' 'Nothing to undo' "IIS '$IisSite' on 80, the portal on $curPort"
    } elseif (-not $Apply) {
        Add-Check 'INFO' 'Would set' ".env SA7_PUBLIC_PORT=$prevPort, write the nginx files and reload nginx (Sa7Nginx stopped if 80 stays held)"
        if ($mediaNew.Count) { Add-Check 'INFO' 'Would move' "IIS '$IisSite': $(Format-Bindings $mediaNew) -> port 80" }
        if ($rule) { Add-Check 'INFO' 'Would remove' "firewall rule '$Nginx80Rule'" }
        Add-Check 'INFO' 'Would restart' 'Sa7Backend'
        Add-Check 'INFO' 'Nothing changed' 'run again with -Apply'
    } else {
        $nginxStopped = $false

        Write-Step "2. nginx leaves port 80 (the portal goes back to $prevPort)"
        try {
            Set-DotEnvValue $P.EnvFile 'SA7_PUBLIC_PORT' "$prevPort"
            Add-Check 'PASS' '.env' "SA7_PUBLIC_PORT=$prevPort (was $curPort)"
        } catch { Add-Check 'FAIL' '.env' $_.Exception.Message }
        try {
            $running = (Get-Service -Name 'Sa7Nginx' -ErrorAction SilentlyContinue).Status -eq 'Running'
            $extra = if ($running) { @('--reload') } else { @() }
            if (Invoke-NginxConfig $P $extra) { Add-Check 'PASS' 'nginx files' "port $prevPort$(if ($running) { ', reloaded' } else { ' (Sa7Nginx not running)' })" }
            else { Add-Check 'FAIL' 'nginx files' 'see the lines above' }
        } catch { Add-Check 'FAIL' 'nginx files' $_.Exception.Message }
        $free = $true
        if ((Get-PortOwner 80) -match '^nginx ') { $free = Wait-PortFree 80 15 }
        if (-not $free -or (Get-PortOwner 80) -match '^nginx ') {
            Add-Check 'INFO' 'nginx still holds port 80' 'stopping Sa7Nginx'
            $nginxStopped = Stop-Sa7Service 'Sa7Nginx' 30
            if ((Get-PortOwner 80) -match '^nginx ') { [void](Stop-LeftoverNginx $P) }
        }
        $owner = Get-PortOwner 80
        if ($owner -match '^nginx ') { Add-Check 'FAIL' 'nginx left port 80' "still $owner" }
        else { Add-Check 'PASS' 'nginx left port 80' $(if ($owner) { "now $owner" } else { 'free' }) }

        Write-Step "3. IIS site '$IisSite': port $IisNewPort -> 80"
        try {
            if ($mediaNew.Count -and -not $media80.Count) {
                $moved = @(Move-SiteBindings $IisSite $IisNewPort 80)
                Add-Check 'PASS' 'Binding moved back' ($moved -join '; ')
            } elseif ($mediaNew.Count) {
                Add-Check 'WARN' 'Binding' "'$IisSite' is on 80 and $IisNewPort both; left as it is - tell Claude"
            } else {
                Add-Check 'PASS' 'Binding' "'$IisSite' already on 80"
            }
            $code = 0
            for ($i = 0; $i -lt 30 -and $code -eq 0; $i++) { $code = Get-HttpStatus 'http://127.0.0.1/' 3; if ($code -eq 0) { Start-Sleep -Seconds 1 } }
            $owner = Get-PortOwner 80
            if ($code -ne 0 -and $owner -match '^System ') { Add-Check 'PASS' 'IIS answers on 80' "status $code ($owner)" }
            else { Add-Check 'FAIL' 'IIS answers on 80' "status $code, port 80: $owner (is the site '$IisSite' started in IIS Manager?)" }
        } catch { Add-Check 'FAIL' 'IIS binding' $_.Exception.Message }

        Write-Step '4. Firewall'
        try {
            if ($rule) { Remove-NetFirewallRule -DisplayName $Nginx80Rule; Add-Check 'PASS' 'Rule removed' "'$Nginx80Rule'" }
            else { Add-Check 'PASS' 'Rule' "'$Nginx80Rule' not there" }
        } catch { Add-Check 'FAIL' 'Rule removed' $_.Exception.Message }

        Write-Step '5. Sa7Backend reads .env again'
        if (Restart-Backend $P $backendPort) { Add-Check 'PASS' 'Sa7Backend restarted' "its nginx manager writes port $prevPort again" }
        else { Add-Check 'FAIL' 'Sa7Backend restarted' 'no answer on /api/health within 40 s' }

        if ($nginxStopped) {
            Write-Step '6. Sa7Nginx again'
            if (Start-Sa7Service 'Sa7Nginx') { Add-Check 'PASS' 'Sa7Nginx started' "port $prevPort" }
        }

        Write-Step '7. Checks'
        $c = Wait-HttpStatus "http://127.0.0.1:$prevPort/api/health" @(200) 20
        Add-Check $(if ($c -eq 200) { 'PASS' } else { 'WARN' }) "The portal on $prevPort" "GET /api/health gave $c"
        if ($saved) {
            $keep = { param($l) (@($l | Where-Object { $_.Site -ne $IisSite } | ForEach-Object { "$($_.Site) $($_.Protocol) $($_.Info)" } | Sort-Object) -join '; ') }
            $now = & $keep @(Get-IisBindings)
            $was = & $keep @($saved.bindings)
            Add-Check $(if ($now -eq $was) { 'PASS' } else { 'WARN' }) 'Other IIS sites as before the move' $now
        }
        Add-Check 'INFO' 'Next' "a phone: http://<server>/ is the old site again; the portal is on :$prevPort"
    }
} catch {
    if (-not (Get-FailCount)) { Add-Check 'FAIL' 'Unexpected error' $_.Exception.Message }
} finally {
    Write-Result 'cutover-rollback' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
