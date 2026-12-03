<#
.SYNOPSIS
  Sa7 Portal - user story 8 on the server: today's matches (task T103).

.DESCRIPTION
  Run after git pull and deploy.ps1 (this story adds migration 004_matches: deploy.ps1 copies the
  database first, to data\backups). Without a switch it reads and asks only; the one thing it
  writes is its own admin session (15 minutes), removed at the end, and logs\verify\us8-card.json
  (what the card shows, for the -Offline run to compare).
    - services Sa7Backend and Sa7Nginx running
    - deploy\verify\us8.mjs:
        1. migration 004_matches and its copy, the competitions, the source's last good fetch
        2. as a phone through nginx: the card's answer checked match by match, the home page
        3. as the owner: the matches page, the competition -> channel rules, the names still in
           English; the owner's routes refused from a phone and without a session
        4. football-data.org reachable from the server

  The internet-cut test (checklist-us8.md, part C), without cutting the server's internet (AnyDesk,
  the NAS and the rest go on working):
    -BlockSource    adds a Windows Firewall rule that blocks only football-data.org's addresses
                    (as administrator). The portal then cannot reach the source, as without internet.
    -Offline        checks that the source cannot be reached, that the card still shows the same
                    matches, that the failure is recorded, and "may be old" after 45 minutes.
    -UnblockSource  removes that rule (as administrator). Always run it at the end.
  Output is saved to C:\Sa7Portal\logs\verify-us8.txt (details in logs\verify\us8.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us8.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us8.ps1 -BlockSource
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us8.ps1 -Offline
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us8.ps1 -UnblockSource
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [switch]$Offline,
    [switch]$BlockSource,
    [switch]$UnblockSource
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$RuleName = 'Sa7 test - block football-data.org'
$SourceHost = 'api.football-data.org'

$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'verify-us8.txt'
Start-Transcript -Path $log -Force | Out-Null

function Get-BlockRule {
    return Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
}

try {
    $modes = @($Offline, $BlockSource, $UnblockSource | Where-Object { $_ }).Count
    if ($modes -gt 1) { throw 'use one of -Offline, -BlockSource, -UnblockSource at a time' }

    if ($BlockSource -or $UnblockSource) {
        Write-Step $(if ($BlockSource) { 'Blocking football-data.org (test)' } else { 'Removing the test block' })
        if (-not (Test-IsAdmin)) { throw 'run PowerShell as administrator for this' }
        $old = Get-BlockRule
        if ($UnblockSource) {
            if ($old) {
                $old | Remove-NetFirewallRule
                Add-Check 'PASS' 'Block removed' "rule '$RuleName'"
            } else {
                Add-Check 'PASS' 'Block removed' 'there was none'
            }
            Add-Check 'INFO' 'Next' 'within 15 minutes the server fetches again; then run verify-us8.ps1 without a switch'
        } else {
            $ips = @(Resolve-DnsName $SourceHost -ErrorAction Stop | Where-Object { $_.IPAddress } | ForEach-Object { [string]$_.IPAddress })
            # the addresses may rotate: keep those of an earlier block too
            if ($old) { $ips += @(($old | Get-NetFirewallAddressFilter).RemoteAddress | ForEach-Object { [string]$_ }) }
            $ips = @($ips | Where-Object { $_ -and $_ -ne 'Any' } | Sort-Object -Unique)
            if ($ips.Count -eq 0) { throw "no address found for $SourceHost (is the internet already down?)" }
            if ($old) { $old | Remove-NetFirewallRule }
            New-NetFirewallRule -DisplayName $RuleName -Direction Outbound -Action Block -RemoteAddress $ips -Profile Any | Out-Null
            Add-Check 'PASS' 'Block added' ('{0} address(es) of {1}: {2}' -f $ips.Count, $SourceHost, ($ips -join ', '))
            Add-Check 'INFO' 'Only these' 'AnyDesk, the NAS, Jellyfin and the rest of the internet are not touched'
            Add-Check 'INFO' 'Next' 'run verify-us8.ps1 -Offline now, again 50 minutes later; at the end: verify-us8.ps1 -UnblockSource'
        }
    } else {
        Write-Step 'Services'
        foreach ($id in @('Sa7Backend', 'Sa7Nginx')) {
            $s = Get-ServiceInfo $id
            if (-not $s) { Add-Check 'FAIL' $id 'not registered (run deploy\install.ps1)'; continue }
            if ($s.State -eq 'Running') { Add-Check 'PASS' $id 'running' }
            else { Add-Check 'FAIL' $id "state $($s.State)" }
        }

        $rule = Get-BlockRule
        if ($Offline) {
            if ($rule) { Add-Check 'INFO' 'Test block' "rule '$RuleName' is on" }
            else { Add-Check 'INFO' 'Test block' 'no rule: the internet itself must be cut for this test' }
        } elseif ($rule) {
            Add-Check 'WARN' 'Test block' "rule '$RuleName' is still on: verify-us8.ps1 -UnblockSource"
        }

        $Port = Get-PublicPort $P.EnvFile
        $name = $(if ($Offline) { 'Story 8 without the internet' } else { 'Story 8 through nginx' })
        Write-Step $name
        $nodeArgs = @((Join-Path $PSScriptRoot 'us8.mjs'), '--port', "$Port")
        if ($Offline) { $nodeArgs += '--offline' }
        $r = Invoke-NativeCapture 'node' $nodeArgs $P.Root
        foreach ($l in $r.Lines) { Write-Host "  $l" }
        $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
        $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
        if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) $name "$warns warning(s); details above" }
        else { Add-Check 'FAIL' $name "$fails failed; details above" }

        if ($Offline) { Add-Check 'INFO' 'Next' 'look at the card on a phone (checklist-us8.md, part C), then verify-us8.ps1 -UnblockSource' }
        else { Add-Check 'INFO' 'Next' 'deploy\verify\checklist-us8.md with a phone' }
    }
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-us8' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
