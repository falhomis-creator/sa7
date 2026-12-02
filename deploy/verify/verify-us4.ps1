<#
.SYNOPSIS
  Sa7 Portal - user story 4 on the server: the live channels (task T083).

.DESCRIPTION
  Run after git pull and deploy.ps1 (the first deploy that upgrades the database: migration
  002_live), and after entering the channels and their logos on /admin/channels.
  It reads and asks only: it writes its own admin session (15 minutes, removed at the end; no
  password is asked). Nothing is written in the live folder and no channel is changed or stopped.
    - services Sa7Backend and Sa7Nginx running
    - deploy\verify\us4.mjs through nginx:
        1. the database of this build (migration 002_live)
        2. the live folder and the channels entered; the checker's verdict on each (T079, T080)
        3. what a phone gets: the list in the owner's order and the logos (T081)
        4. every channel as a phone: the playlist, its newest segment, and the playlist moving
           for -Watch seconds (FR-1401)
        5. no connection limit and no permit on the channels, VLC is let in, and only playlists
           and segments are served (FR-1406)
  -Viewers N (for example 200):
        6. N viewers on the first channel for -Seconds: each takes the playlist again and again
           and every new segment, as a player does (FR-1405, SC-004)
  Then deploy\verify\checklist-us4.md in the panel and on phones.
  Output is saved to C:\Sa7Portal\logs\verify-us4.txt (details in logs\verify\us4.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us4.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us4.ps1 -Viewers 200 -Seconds 120
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [ValidateRange(10, 300)][int]$Watch = 30,
    [ValidateRange(0, 500)][int]$Expect = 2,
    [ValidateRange(0, 2000)][int]$Viewers = 0,
    [ValidateRange(10, 1800)][int]$Seconds = 60
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'verify-us4.txt'
Start-Transcript -Path $log -Force | Out-Null

try {
    Write-Step 'Services'
    foreach ($id in @('Sa7Backend', 'Sa7Nginx')) {
        $s = Get-ServiceInfo $id
        if (-not $s) { Add-Check 'FAIL' $id 'not registered (run deploy\install.ps1)'; continue }
        if ($s.State -eq 'Running') { Add-Check 'PASS' $id 'running' }
        else { Add-Check 'FAIL' $id "state $($s.State)" }
    }

    $live = Get-ServiceInfo 'Sa7Live'
    if (-not $live) { Add-Check 'INFO' 'Sa7Live' 'not registered: the channels are written by another program (deploy\live\install-live.ps1)' }
    elseif ($live.State -eq 'Running') { Add-Check 'PASS' 'Sa7Live' "running, start $($live.StartMode)" }
    else { Add-Check 'FAIL' 'Sa7Live' "state $($live.State): the channels are not being written" }

    $Port = Get-PublicPort $P.EnvFile
    $args4 = @((Join-Path $PSScriptRoot 'us4.mjs'), '--port', "$Port", '--watch', "$Watch", '--expect', "$Expect")
    if ($Viewers -gt 0) {
        $args4 += @('--viewers', "$Viewers", '--seconds', "$Seconds")
        Write-Step "Story 4 through nginx, then $Viewers viewers for $Seconds s (nothing is printed until it ends)"
    } else {
        Write-Step 'Story 4 through nginx (about a minute; up to three for a channel just added; add -Viewers 200 for step 6)'
    }
    $r = Invoke-NativeCapture 'node' $args4 $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) 'Story 4 through nginx' "$warns warning(s); details above" }
    else { Add-Check 'FAIL' 'Story 4 through nginx' "$fails failed; details above" }

    Add-Check 'INFO' 'Next' "deploy\verify\checklist-us4.md: the panel at http://127.0.0.1:$Port/admin/channels on the server, and phones"
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-us4' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
