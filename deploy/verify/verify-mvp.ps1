<#
.SYNOPSIS
  Sa7 Portal - the whole first phase on port 80, right after the move (task T078).

.DESCRIPTION
  Run after deploy\cutover-port80.ps1 -Apply. It changes nothing; it runs, one after the other:
    1. deploy\cutover-port80.ps1 (no -Apply: the move is done, so checks only): nginx owns 80 and
       answers on every address of the server, the old site on 8081, other sites and ports as
       before, the firewall rule, Sa7Backend restarted after .env changed
    2. deploy\verify\verify-us1.ps1   story 1 (browse, play) through nginx on port 80
    3. deploy\verify\verify-us2.ps1   story 2 (protection, firewall) on port 80
    4. deploy\verify\verify-us3.ps1   story 3 (admin panel), read only (no -Change)
  Each keeps its own output (logs\cutover-port80.txt, logs\verify-us1.txt...). This one prints
  their RESULT lines and saves to C:\Sa7Portal\logs\verify-mvp.txt.
  If 1 fails: deploy\cutover-rollback.ps1 -Apply. Then the phone checklists of the three stories.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-mvp.ps1
#>
[CmdletBinding()]
param([string]$Root = 'C:\Sa7Portal')

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$P = Get-Sa7Paths $Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'verify-mvp.txt'
Start-Transcript -Path $log -Force | Out-Null

try {
    $port = Get-PublicPort $P.EnvFile
    if ($port -ne 80) { Add-Check 'FAIL' 'The portal on port 80' "SA7_PUBLIC_PORT=${port}: run deploy\cutover-port80.ps1 -Apply first"; throw 'not moved' }
    Add-Check 'PASS' 'SA7_PUBLIC_PORT' '80'

    $steps = @(
        [pscustomobject]@{ Name = 'Port 80 move'; File = (Join-Path $PSScriptRoot '..\cutover-port80.ps1') },
        [pscustomobject]@{ Name = 'Story 1'; File = (Join-Path $PSScriptRoot 'verify-us1.ps1') },
        [pscustomobject]@{ Name = 'Story 2'; File = (Join-Path $PSScriptRoot 'verify-us2.ps1') },
        [pscustomobject]@{ Name = 'Story 3'; File = (Join-Path $PSScriptRoot 'verify-us3.ps1') }
    )
    foreach ($s in $steps) {
        Write-Step $s.Name
        $r = Invoke-NativeCapture 'powershell.exe' @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $s.File, '-Root', $P.Root)
        $lines = @($r.Lines)
        $code = $r.Code
        foreach ($l in $lines) { if ($l -match '^\s*(\[(FAIL|WARN)\]|RESULT )') { Write-Host "  $l" } }
        $result = @($lines | Where-Object { $_ -match '^RESULT ' }) | Select-Object -Last 1
        if (-not $result) { $result = "exit code $code" }
        if ($code -eq 0) { Add-Check 'PASS' $s.Name $result } else { Add-Check 'FAIL' $s.Name "$result (its own log has the details)" }
    }
    Add-Check 'INFO' 'Next' 'on a phone: deploy\verify\checklist-us1.md, checklist-us2.md, checklist-us3.md with http://<server>/'
} catch {
    if (-not (Get-FailCount)) { Add-Check 'FAIL' 'verify stopped' $_.Exception.Message }
} finally {
    Write-Result 'verify-mvp' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
