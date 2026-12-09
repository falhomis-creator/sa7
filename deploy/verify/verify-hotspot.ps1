<#
.SYNOPSIS
  Sa7 Portal - the hotspot window's public file on the server (decision q-12, task T135.1).

.DESCRIPTION
  Run after git pull and deploy.ps1 (T135.1 adds the public path /api/public/hotspot-promo to
  nginx.conf and the backend that writes data\public\hotspot-promo.json). It reads and asks only:
  no admin session, no setting changed; one POST to the public path, refused by nginx.

    - services Sa7Backend and Sa7Nginx running
    - deploy\verify\hotspot.mjs:
        1. the settings hotspot.promo.* and what decides the answer (free cards, predictions,
           maintenance, the matches open for predictions now)
        2. the file: there, JSON of version 1, no item past its kickoff (the backend rewrites it)
        3. through nginx as the hotspot page asks it: the same text, JSON, CORS, cached 15
           seconds, no cookie; a POST refused; nothing internal in it (cards, pools, winners)
        4. no line for the path in nginx's access log
        5. the line for the MikroTik's walled garden (printed only: it is applied in T135.3)

  Output is saved to C:\Sa7Portal\logs\verify-hotspot.txt (details in logs\verify\hotspot.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-hotspot.ps1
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
$log = Join-Path $P.Logs 'verify-hotspot.txt'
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
    $name = 'The hotspot window through nginx'
    Write-Step $name
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'hotspot.mjs'), '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) $name "$warns warning(s); details above" }
    else { Add-Check 'FAIL' $name "$fails failed; details above" }

    Add-Check 'INFO' 'Next' 'T135.2: the hotspot pages; T135.3: the walled-garden line above, on the MikroTik'
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-hotspot' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
