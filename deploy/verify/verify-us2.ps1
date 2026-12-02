<#
.SYNOPSIS
  Sa7 Portal - user story 2 on the server, before the phones and the computer (tasks T064, T065).

.DESCRIPTION
  Run after git pull and deploy.ps1. Reads and asks; changes nothing.
    - services Sa7Backend and Sa7Nginx running, Jellyfin answering on 127.0.0.1
    - the firewall on the subscribers side (Public) on, with the rules of firewall.ps1 (T063)
    - deploy\verify\us2.mjs, through nginx as a phone:
        the portal's Jellyfin account may only play (FR-201): its permissions, admin pages and the
        download link refused;
        Jellyfin and the backend out of reach, and no key or token in what a phone receives (FR-202);
        a real video link: download programs, the link from another address, a changed link and an
        expired one refused, and counted for /admin (FR-203, FR-206, FR-208)
  Then deploy\verify\checklist-us2.md: IDM on a computer, 1DM on a phone, a copied link, :8096.
  Output is saved to C:\Sa7Portal\logs\verify-us2.txt (details in logs\verify\us2.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us2.ps1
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
$log = Join-Path $P.Logs 'verify-us2.txt'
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

    Write-Step 'Firewall on the subscribers side (T063, read only)'
    $pub = Get-NetFirewallProfile -PolicyStore ActiveStore -Name Public -ErrorAction SilentlyContinue
    if ($pub -and [string]$pub.Enabled -eq 'True') { Add-Check 'PASS' 'Firewall for Public (subscribers)' "on, default inbound: $($pub.DefaultInboundAction)" }
    else { Add-Check 'FAIL' 'Firewall for Public (subscribers)' 'off: run deploy\firewall.ps1 -Apply -TurnOnPublic' }
    $rules = @(Get-NetFirewallRule -Group 'Sa7 Portal' -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Action -eq 'Block' })
    if ($rules.Count -ge 13) { Add-Check 'PASS' 'Block rules of firewall.ps1' "$($rules.Count) in group 'Sa7 Portal'" }
    else { Add-Check 'FAIL' 'Block rules of firewall.ps1' "$($rules.Count) of 13 in group 'Sa7 Portal': run deploy\firewall.ps1 (look) then -Apply" }

    $Port = Get-PublicPort $P.EnvFile
    Write-Step 'Story 2 through nginx, as a phone (under a minute)'
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'us2.mjs'), '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) 'Story 2 through nginx' "$warns warning(s); details above" }
    else { Add-Check 'FAIL' 'Story 2 through nginx' "$fails failed; details above" }

    Add-Check 'INFO' 'Next' 'deploy\verify\checklist-us2.md on a computer and a phone'
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-us2' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
