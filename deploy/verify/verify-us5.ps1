<#
.SYNOPSIS
  Sa7 Portal - user story 5 on the server: continue watching, favourites, the next episode, the
  season list for VLC (task T090).

.DESCRIPTION
  Run after git pull and deploy.ps1. It reads and asks only.
    - services Sa7Backend and Sa7Nginx running
    - deploy\verify\us5.mjs:
        1. the portal's Jellyfin account (sa7-portal) holds no watching state: nothing played,
           nothing half-watched, no favourite (FR-503)
        2. the cards the phones ask for by ids, from the real catalogue (contract 3.6)
        3. an episode of a real series: the next episode, the season list for VLC, and its first
           line as VLC asks for it (T087, T088)
        4. the pages /favorites and /help
  Then deploy\verify\checklist-us5.md on two phones.
  Output is saved to C:\Sa7Portal\logs\verify-us5.txt (details in logs\verify\us5.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us5.ps1
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'verify-us5.txt'
Start-Transcript -Path $log -Force | Out-Null

try {
    Write-Step 'Services'
    foreach ($id in @('Sa7Backend', 'Sa7Nginx')) {
        $s = Get-ServiceInfo $id
        if (-not $s) { Add-Check 'FAIL' $id 'not registered (run deploy\install.ps1)'; continue }
        if ($s.State -eq 'Running') { Add-Check 'PASS' $id 'running' }
        else { Add-Check 'FAIL' $id "state $($s.State)" }
    }

    $Port = Get-PublicPort $P.EnvFile
    Write-Step 'Story 5 through nginx (a minute or two: Jellyfin is asked about every item of the account)'
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'us5.mjs'), '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) 'Story 5 through nginx' "$warns warning(s); details above" }
    else { Add-Check 'FAIL' 'Story 5 through nginx' "$fails failed; details above" }

    Add-Check 'INFO' 'Next' 'deploy\verify\checklist-us5.md on two phones'
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-us5' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
