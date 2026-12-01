# Catalogue check (T025): build the backend, sync the catalogue from Jellyfin, list the
# language badges, and check the Jellyfin connection. Changes nothing in Jellyfin or on the NAS;
# only C:\Sa7Portal\data\sa7.db is updated.
#
#   powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\catalog-check.ps1
#
# Everything shown is also saved to C:\Sa7Portal\logs\catalog-check.txt.
# Windows PowerShell 5.1, ASCII only.

$ErrorActionPreference = 'Stop'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$backend = Join-Path $root 'backend'
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'catalog-check.txt'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Start-Transcript -Path $log -Force | Out-Null
$failed = 0
function Invoke-Step([string]$title, [scriptblock]$cmd) {
  Write-Host ''
  Write-Host "==== $title"
  & $cmd
  if ($LASTEXITCODE -ne 0) {
    Write-Host "STEP FAILED: $title (exit $LASTEXITCODE)"
    $script:failed++
  }
}

try {
  Set-Location $backend
  Invoke-Step 'build' { npm run build }
  Invoke-Step 'catalogue sync (full)' { node --env-file=..\.env dist\cli\sync.js }
  Invoke-Step 'titles marked dubbed' { node dist\cli\catalog.js --lang dubbed }
  Invoke-Step 'titles marked subbed' { node dist\cli\catalog.js --lang subbed }
  Invoke-Step 'Jellyfin check' { node --env-file=..\.env dist\cli\jf-check.js }
} finally {
  Write-Host ''
  if ($failed -eq 0) { Write-Host 'RESULT catalog-check: OK' } else { Write-Host "RESULT catalog-check: $failed step(s) failed" }
  Write-Host "Saved to $log"
  Stop-Transcript | Out-Null
}
