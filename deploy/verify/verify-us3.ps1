<#
.SYNOPSIS
  Sa7 Portal - user story 3 on the server: the admin panel (task T075).

.DESCRIPTION
  Run after git pull and deploy.ps1, and after setting the admin password once:
    cd C:\Sa7Portal\backend
    node --env-file-if-exists=..\.env dist\admin\set-password.js fares
  Without -Change it reads and asks. It writes only its own admin session (15 minutes, removed at
  the end; no password is asked), two "rejected" lines in the settings log (wrong values sent on
  purpose) and one refused link in the refused-attempts log.
    - services Sa7Backend and Sa7Nginx running, Jellyfin answering on 127.0.0.1
    - deploy\verify\us3.mjs through nginx:
        1. the panel only from the server (127.0.0.1), a session, X-Sa7-Admin (FR-010)
        2. the pages' data: sections, settings and log, library update, refused attempts
        3. wrong values refused, nothing changed, the nginx file untouched (FR-303)
        4. the maintenance files in data\ agree with the setting (T072)
        5. a refused link of a second ago on the refused-attempts screen at once (T074)
  -Change (at a quiet time; each change lasts seconds and is undone):
        6. connections per subscriber +1 and back: nginx reloaded twice BY THE BACKEND SERVICE
           while a real video is read through nginx; it must not be cut (T071, FR-302)
        7. maintenance on and off: the page and the 503 with the message (T072, FR-304)
        8. the smallest active section hidden and shown again (T069)
  Then deploy\verify\checklist-us3.md in the panel and on a phone.
  Output is saved to C:\Sa7Portal\logs\verify-us3.txt (details in logs\verify\us3.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us3.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us3.ps1 -Change
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [switch]$Change
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'verify-us3.txt'
Start-Transcript -Path $log -Force | Out-Null

try {
    Write-Step 'Services'
    foreach ($id in @('Sa7Backend', 'Sa7Nginx')) {
        $s = Get-ServiceInfo $id
        if (-not $s) { Add-Check 'FAIL' $id 'not registered (run deploy\install.ps1)'; continue }
        if ($s.State -eq 'Running') { Add-Check 'PASS' $id 'running' }
        else { Add-Check 'FAIL' $id "state $($s.State)" }
    }
    $jfUp = (Get-HttpStatus 'http://127.0.0.1:8096/System/Info/Public' 5) -eq 200
    Add-Check $(if ($jfUp) { 'PASS' } else { 'FAIL' }) 'Jellyfin answers' $(if ($jfUp) { '127.0.0.1:8096' } else { 'no answer on 127.0.0.1:8096' })

    $Port = Get-PublicPort $P.EnvFile
    $args3 = @((Join-Path $PSScriptRoot 'us3.mjs'), '--port', "$Port")
    if ($Change) {
        $args3 += '--change'
        Write-Step 'Story 3 through nginx, with short changes undone at once (under a minute)'
    } else {
        Write-Step 'Story 3 through nginx (under a minute; add -Change at a quiet time for steps 6-8)'
    }
    $r = Invoke-NativeCapture 'node' $args3 $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) 'Story 3 through nginx' "$warns warning(s); details above" }
    else { Add-Check 'FAIL' 'Story 3 through nginx' "$fails failed; details above" }

    Add-Check 'INFO' 'Next' "deploy\verify\checklist-us3.md: the panel at http://127.0.0.1:$Port/admin on the server, and a phone"
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-us3' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
