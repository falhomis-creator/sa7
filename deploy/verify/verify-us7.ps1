<#
.SYNOPSIS
  Sa7 Portal - user story 7 on the server: announcements, requests, reports, the owner's alerts
  (task T098).

.DESCRIPTION
  Run after git pull and deploy.ps1 (this story adds migration 003_community: deploy.ps1 copies
  the database first, to data\backups). It reads and asks only; the one thing it writes is its own
  admin session (15 minutes), removed at the end.
    - services Sa7Backend and Sa7Nginx running
    - deploy\verify\us7.mjs:
        1. migration 003_community and its copy; no subscriber address stored, only the hash
        2. as a phone through nginx: the announcements, the state of requests, a request and a
           report refused before anything is written, the pages /request and /help
        3. as the owner: announcements, requests, reports, the header's counts, the daily limits;
           the owner's routes refused from a phone and without a session
  Then deploy\verify\checklist-us7.md with two phones.
  Output is saved to C:\Sa7Portal\logs\verify-us7.txt (details in logs\verify\us7.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us7.ps1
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
$log = Join-Path $P.Logs 'verify-us7.txt'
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
    Write-Step 'Story 7 through nginx'
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'us7.mjs'), '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) 'Story 7 through nginx' "$warns warning(s); details above" }
    else { Add-Check 'FAIL' 'Story 7 through nginx' "$fails failed; details above" }

    Add-Check 'INFO' 'Next' 'deploy\verify\checklist-us7.md with two phones'
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-us7' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
