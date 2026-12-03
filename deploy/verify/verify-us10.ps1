<#
.SYNOPSIS
  Sa7 Portal - user story 10 on the server: the download button of the videos (tasks T111, T112).

.DESCRIPTION
  Run after git pull and deploy.ps1 (this story adds migration 006_downloads: deploy.ps1 copies the
  database first, to data\backups). It reads and asks only: it changes no permission and no
  setting. The one thing it writes is its own admin session (15 minutes), removed at the end.

  Unlike the scripts of the other stories it DOWNLOADS FOR REAL, because a speed can only be
  measured by downloading: one short piece of one allowed video (about 8 seconds at the allowed
  speed, 48 MB at most), read and thrown away. Two of its tries are refused on purpose (a damaged
  link, and a link from another address): they show on the page "refused attempts" of the panel
  under the server's own address.

    - services Sa7Backend and Sa7Nginx running
    - deploy\verify\us10.mjs:
        1. migration 006_downloads and its copy; the permission and the speed at each level (tab,
           section, title, episode); the general speed settings
        2. as the owner: the speed settings in use; which sections download now; the nginx file of
           the download path and its connections per subscriber; the owner's routes refused from a
           phone and without a session
        3. as a phone through nginx: the button title by title and episode by episode against the
           panel; a video that is not allowed answers like one that does not exist; the link, its
           name and size; the first byte; a piece from the middle (resuming); a download program
           accepted on this path; a damaged link and another address refused; the measured speed
           against the allowed one; a second download at the same time; the page's build

  With the download off everywhere (the state after deploy) it warns and tells what to turn on:
  turn the download on for one section in /admin/sections, then run it again.
  Output is saved to C:\Sa7Portal\logs\verify-us10.txt (details in logs\verify\us10.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us10.ps1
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
$log = Join-Path $P.Logs 'verify-us10.txt'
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
    $name = 'Story 10 through nginx'
    Write-Step $name
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'us10.mjs'), '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) $name "$warns warning(s); details above" }
    else { Add-Check 'FAIL' $name "$fails failed; details above" }

    Add-Check 'INFO' 'Next' 'deploy\verify\checklist-us10.md with phones'
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-us10' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
