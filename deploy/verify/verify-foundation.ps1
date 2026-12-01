<#
.SYNOPSIS
  Sa7 Portal - is the foundation ready for the user stories? (task T033)

.DESCRIPTION
  Read-only. Run after install.ps1 and deploy.ps1:
    - services Sa7Backend and Sa7Nginx: running, start with Windows, under an account that can
      read the NAS; Jellyfin: service or tray app, answering
    - nginx listening on the public port (8088)
    - the catalogue holds what Jellyfin shows the portal account, library by library
    - through nginx (deploy\verify\foundation.mjs --mode full): health, phone view, admin closed,
      home page, same build front and back, posters and their cache, an Arabic-named NAS file
      with the same bytes as a direct read (206), speed from X-Accel-Limit-Rate and first burst
      from X-Sa7-Burst in /_nas/ and /_jf/, 3 connections per address then 429, live channels
  The speed checks take about 15 seconds. Output is saved to C:\Sa7Portal\logs\verify-foundation.txt
  (details also in logs\verify\foundation-full.txt).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-foundation.ps1
#>
[CmdletBinding()]
param([string]$Root = 'C:\Sa7Portal')

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'verify-foundation.txt'
Start-Transcript -Path $log -Force | Out-Null

try {
    Write-Step 'Services'
    foreach ($id in @('Sa7Backend', 'Sa7Nginx')) {
        $s = Get-ServiceInfo $id
        if (-not $s) { Add-Check 'FAIL' "$id" 'not registered (run deploy\install.ps1)'; continue }
        $problems = @()
        if ($s.State -ne 'Running') { $problems += "state $($s.State)" }
        if ($s.StartMode -ne 'Auto') { $problems += "start $($s.StartMode)" }
        if ($s.StartName -match 'LocalSystem|LocalService|NetworkService') { $problems += "account $($s.StartName) cannot read the NAS" }
        if ($problems.Count) { Add-Check 'FAIL' $id ($problems -join ', ') }
        else { Add-Check 'PASS' $id "running, starts with Windows, account $($s.StartName)" }
    }
    $jfs = Get-ServiceInfo 'Sa7Jellyfin'
    $jfUp = (Get-HttpStatus 'http://127.0.0.1:8096/System/Info/Public' 5) -eq 200
    if ($jfs) { Add-Check $(if ($jfs.State -eq 'Running' -and $jfUp) { 'PASS' } else { 'FAIL' }) 'Sa7Jellyfin' "service $($jfs.State), answers: $jfUp" }
    elseif ($jfUp) { Add-Check 'PASS' 'Jellyfin answers' 'tray app (service postponed, T015)' }
    else { Add-Check 'FAIL' 'Jellyfin answers' 'no answer on 127.0.0.1:8096' }

    $Port = Get-PublicPort $P.EnvFile
    $owner = Get-PortOwner $Port
    $svcNginx = Get-Service -Name 'Sa7Nginx' -ErrorAction SilentlyContinue
    if ($owner -match '^nginx' -and (-not $svcNginx -or $svcNginx.Status -ne 'Running')) {
        Add-Check 'FAIL' "Port $Port" "an nginx that is not the Sa7Nginx service listens ($owner) - a Phase 0 test left running? install.ps1 stops it"
    }
    elseif ($owner -match '^nginx') { Add-Check 'PASS' "Port $Port" "nginx listens ($owner)" }
    else { Add-Check 'FAIL' "Port $Port" $(if ($owner) { "used by $owner" } else { 'nothing listens' }) }

    Write-Step 'Catalogue against Jellyfin'
    $r = Invoke-NativeCapture 'node' @('--env-file=..\.env', 'dist\cli\verify-catalog.js') $P.Backend
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $last = ($r.Lines | Select-Object -Last 1)
    if ($r.Code -eq 0) { Add-Check 'PASS' 'Catalogue matches Jellyfin' ($last -replace '^RESULT verify-catalog: OK\s*', '') }
    else { Add-Check 'FAIL' 'Catalogue matches Jellyfin' ($last -replace '^RESULT verify-catalog: FAILED - ', '') }

    Write-Step 'Through nginx (about 15 seconds)'
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'foundation.mjs'), '--mode', 'full', '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) 'Checks through nginx' "$warns warning(s); details above" }
    else { Add-Check 'FAIL' 'Checks through nginx' "$fails failed; details above" }
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-foundation' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
