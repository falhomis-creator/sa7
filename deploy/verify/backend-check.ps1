# Backend check (T026): start the backend for a short test on 127.0.0.1:8787, wait for the
# start-up catalogue sync, call GET /api/health as the server and as a phone through nginx,
# then stop it.
#
#   powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\backend-check.ps1
#
# .env is NOT changed. The two portal secrets that install.ps1 (T030) will generate are not in
# .env yet, so this script gives the backend random ones for this run only, through environment
# variables (they take precedence over .env and disappear when the script ends).
# Output is also saved to C:\Sa7Portal\logs\backend-check.txt.
# Windows PowerShell 5.1, ASCII only.

$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$backend = Join-Path $root 'backend'
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'backend-check.txt'
$out = Join-Path $logDir 'backend-check-server.out.txt'
$err = Join-Path $logDir 'backend-check-server.err.txt'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$port = 8787
$base = "http://127.0.0.1:$port"

function New-Secret {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLower()
}

Start-Transcript -Path $log -Force | Out-Null
$proc = $null
$failed = 0
try {
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
    throw "port $port is already in use (is the Sa7Backend service running?)"
  }
  Set-Location $backend
  Write-Host '==== build'
  npm run build
  if ($LASTEXITCODE -ne 0) { throw 'build failed' }

  $env:SA7_GRANT_SECRET = New-Secret
  $env:SA7_SESSION_SECRET = New-Secret
  $env:SA7_PORT = "$port"

  Write-Host ''
  Write-Host "==== starting the backend on $base (test run)"
  $proc = Start-Process -FilePath 'node' -ArgumentList '--env-file=..\.env', 'dist\server.js' -WorkingDirectory $backend `
    -RedirectStandardOutput $out -RedirectStandardError $err -NoNewWindow -PassThru

  $health = $null
  for ($i = 0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 1
    if ($proc.HasExited) { break }
    try {
      $health = Invoke-RestMethod -Uri "$base/api/health" -TimeoutSec 5
      if (-not $health.catalog.syncRunning) { break }
    } catch { }
  }
  if ($proc.HasExited) { throw "the backend stopped by itself (exit $($proc.ExitCode)); see $err" }
  if (-not $health) { throw 'the backend did not answer within 60 s' }

  Write-Host ''
  Write-Host '==== GET /api/health from the server'
  $health | ConvertTo-Json -Depth 5 | Write-Host
  if ($health.status -ne 'ok') { Write-Host "CHECK: status is $($health.status), expected ok"; $failed++ }
  if ($health.catalog.titles -lt 1) { Write-Host 'CHECK: the catalogue is empty'; $failed++ }

  Write-Host ''
  Write-Host '==== GET /api/health as a phone through nginx (X-Real-IP: 10.9.67.3)'
  $phone = Invoke-RestMethod -Uri "$base/api/health" -Headers @{ 'X-Real-IP' = '10.9.67.3' } -TimeoutSec 5
  $phone | ConvertTo-Json -Depth 5 | Write-Host
  if ($phone.PSObject.Properties.Name -contains 'catalog') { Write-Host 'CHECK: a phone must not see the details'; $failed++ }

  Write-Host ''
  Write-Host '==== unknown path'
  try {
    Invoke-RestMethod -Uri "$base/api/nothing-here" -TimeoutSec 5 | Out-Null
    Write-Host 'CHECK: expected 404'; $failed++
  } catch {
    $code = [int]$_.Exception.Response.StatusCode
    Write-Host "HTTP $code (expected 404)"
    if ($code -ne 404) { $failed++ }
  }
} catch {
  Write-Host "ERROR: $($_.Exception.Message)"
  $failed++
} finally {
  if ($proc -and -not $proc.HasExited) {
    Stop-Process -Id $proc.Id -Force
    Start-Sleep -Seconds 1
  }
  Remove-Item Env:\SA7_GRANT_SECRET, Env:\SA7_SESSION_SECRET, Env:\SA7_PORT -ErrorAction SilentlyContinue
  Write-Host ''
  Write-Host '==== backend log (first 15 lines)'
  if (Test-Path $out) { Get-Content $out -TotalCount 15 -Encoding UTF8 | Write-Host }
  if ((Test-Path $err) -and (Get-Item $err).Length -gt 0) {
    Write-Host '---- errors:'
    Get-Content $err -TotalCount 15 -Encoding UTF8 | Where-Object { $_ -notmatch 'ExperimentalWarning|trace-warnings' } | Write-Host
  }
  Write-Host ''
  if ($failed -eq 0) { Write-Host 'RESULT backend-check: OK' } else { Write-Host "RESULT backend-check: $failed problem(s)" }
  Write-Host "Saved to $log"
  Stop-Transcript | Out-Null
}
