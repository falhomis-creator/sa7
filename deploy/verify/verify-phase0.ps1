<#
.SYNOPSIS
  Sa7 Portal - run the Phase 0 checks on the server (task T016).

.DESCRIPTION
  Runs, in order:
    1. gate-sqlite.mjs      (T008)  SQLite and Arabic search
    2. jf-probe.mjs         (T007)  Jellyfin account, library sample, playback paths A/B/C
    3. gate-unc.mjs         (T011)  nginx reading a file from the NAS
    4. gate-nginx-load.mjs  (T009)  nginx features and a load test (5 minutes by default)
    5. summarize.mjs                writes logs\phase0\phase0-summary.txt
  The first run of jf-probe asks for the sa7-portal password and the admin API key (typed hidden,
  saved only in .env).

  Changes nothing on the system: test files go under cache\gate and are removed by the gates.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\verify\verify-phase0.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\verify\verify-phase0.ps1 -LoadSeconds 120
#>
[CmdletBinding()]
param(
    [int]$LoadSeconds = 300,
    [int]$LoadConnections = 300,
    [int]$LoadMbps = 800,
    [switch]$SkipLoad,
    [switch]$Reauth,
    [string]$Share = 'sa7-02'
)

$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }
$env:SA7_ROOT = $Root

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host 'Node.js not found. Run deploy\install-prereqs.ps1 first.' -ForegroundColor Red
    exit 1
}
if (-not (Test-Path (Join-Path $Root '.env'))) {
    Copy-Item (Join-Path $Root '.env.example') (Join-Path $Root '.env')
    Write-Host 'Created .env from .env.example' -ForegroundColor Yellow
}

$steps = New-Object System.Collections.ArrayList
function Run-Step([string]$Title, [string[]]$NodeArgs) {
    Write-Host ''
    Write-Host ('=' * 70) -ForegroundColor Cyan
    Write-Host " $Title" -ForegroundColor Cyan
    Write-Host ('=' * 70) -ForegroundColor Cyan
    $sw = [Diagnostics.Stopwatch]::StartNew()
    & node @NodeArgs
    $code = $LASTEXITCODE
    $sw.Stop()
    $state = 'PASSED'
    if ($code -ne 0) { $state = 'FAILED' }
    [void]$steps.Add([pscustomobject]@{ Step = $Title; Result = $state; Minutes = [math]::Round($sw.Elapsed.TotalMinutes, 1) })
    return ($code -eq 0)
}

[void](Run-Step 'T008  SQLite and Arabic search' @('deploy\verify\gate-sqlite.mjs'))

$probeArgs = @('deploy\verify\jf-probe.mjs')
if ($Reauth) { $probeArgs += '--reauth' }
$jfOk = Run-Step 'T007  Jellyfin probe' $probeArgs

[void](Run-Step 'T011  nginx reading the NAS' @('deploy\verify\gate-unc.mjs', "--share=$Share"))

if ($SkipLoad) {
    Write-Host ''
    Write-Host 'Load test skipped (-SkipLoad).' -ForegroundColor Yellow
} else {
    [void](Run-Step "T009  nginx load test ($LoadSeconds s, $LoadConnections streams, $LoadMbps Mbps)" @('deploy\verify\gate-nginx-load.mjs', "--seconds=$LoadSeconds", "--connections=$LoadConnections", "--mbps=$LoadMbps"))
}

Write-Host ''
& node deploy\verify\summarize.mjs | Out-Null

Write-Host ''
Write-Host ('=' * 70) -ForegroundColor Cyan
Write-Host ' Phase 0 results' -ForegroundColor Cyan
Write-Host ('=' * 70) -ForegroundColor Cyan
foreach ($s in $steps) {
    $c = 'Green'
    if ($s.Result -ne 'PASSED') { $c = 'Red' }
    Write-Host ('  {0,-7} {1}  ({2} min)' -f $s.Result, $s.Step, $s.Minutes) -ForegroundColor $c
}
Write-Host ''
Write-Host 'Please upload these two files to the chat:' -ForegroundColor Yellow
Write-Host "  $Root\logs\phase0\phase0-summary.txt"
Write-Host "  $Root\logs\phase0\jellyfin-openapi.json"
Write-Host ''
Write-Host 'Next (separately):' -ForegroundColor Cyan
if ($jfOk) {
    Write-Host '  - Phone test (T010):   node deploy\verify\phone-test.mjs'
    Write-Host '      then open http://192.168.76.66:8088 on an Android phone and an iPhone.'
}
Write-Host '  - Jellyfin service (T015), as Administrator:'
Write-Host '      powershell -ExecutionPolicy Bypass -File deploy\verify\gate-jellyfin-service.ps1'
Write-Host ''
