<#
.SYNOPSIS
  Sa7 Portal - user story 9 on the server: "most watched today" and "suggest me an evening" (task T108).

.DESCRIPTION
  Run after git pull and deploy.ps1 (this story adds migration 005_stats: deploy.ps1 copies the
  database first, to data\backups). It reads and asks only; the one thing it writes is its own
  admin session (15 minutes), removed at the end. It plays nothing and sends no viewing.
    - services Sa7Backend and Sa7Nginx running
    - deploy\verify\us9.mjs:
        1. migration 005_stats and its copy; the viewings of the last 24 hours and 30 days; that
           they hold no address; that the subscribers' real addresses reach the server (not one
           address behind NAT); the picks, the genres, the two settings
        2. as a phone through nginx: "most watched" checked work by work against the database, the
           home page, the options of the suggestion, "anything" five times without a repeat, a
           genre and a section, the share of picks and trending, a channel's page by its link (l1)
        3. as the owner: the picks and the genres; the owner's routes refused from a phone and
           without a session
  Output is saved to C:\Sa7Portal\logs\verify-us9.txt (details in logs\verify\us9.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us9.ps1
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
$log = Join-Path $P.Logs 'verify-us9.txt'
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
    $name = 'Story 9 through nginx'
    Write-Step $name
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'us9.mjs'), '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) $name "$warns warning(s); details above" }
    else { Add-Check 'FAIL' $name "$fails failed; details above" }

    Add-Check 'INFO' 'Next' 'deploy\verify\checklist-us9.md with phones'
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-us9' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
