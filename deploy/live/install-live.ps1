<#
.SYNOPSIS
  Sa7 Portal - the live encoder as a Windows service (Sa7Live): the live channels start with the
  server and come back by themselves (tasks T012, T083).

.DESCRIPTION
  Before running it:
    1. C:\Sa7Portal\live-encoders.json exists (copy deploy\live\live-encoders.example.json and put
       the capture devices of each channel in it).
    2. OSCastPro is closed (Stop, then X) and no cmd window of an ffmpeg trial is left open: a
       capture device can be opened by one program only.
  What it does:
    1. checks: Administrator, Node, WinSW, the settings file, nothing holding the devices
    2. registers the service Sa7Live with WinSW (it asks once for the Windows account, as
       install.ps1 did for the other two services) and starts it
    3. waits until every channel writes its playlist, and says so
  Run it again after changing live-encoders.json: it restarts the service (the channels are cut
  for about 20 seconds). -Reinstall registers the service again (another account).
  -Uninstall stops and removes the service; the settings file and the logs stay.
  deploy.ps1 never restarts this service.
  Output is saved to C:\Sa7Portal\logs\install-live.txt; the encoder's own lines are in
  logs\services\Sa7Live.out.log and ffmpeg's in logs\live\<channel>.log.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\live\install-live.ps1
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [switch]$Reinstall,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'install-live.txt'
Start-Transcript -Path $log -Force | Out-Null

$Id = 'Sa7Live'
$Config = Join-Path $P.Root 'live-encoders.json'
$Status = Join-Path $P.Data 'live-status.json'
$Encoder = Join-Path $PSScriptRoot 'encoder.mjs'
$SvcDir = Join-Path $P.Services $Id
$SvcExe = Join-Path $SvcDir "$Id.exe"

function Read-LiveStatus {
    if (-not (Test-Path $Status)) { return $null }
    try { return (Get-Content -Path $Status -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
}

try {
    Write-Step '1. Checks'
    if (-not (Test-IsAdmin)) { throw 'Run PowerShell as Administrator (right-click > Run as administrator).' }
    Add-Check 'PASS' 'Running as Administrator' "$env:USERDOMAIN\$env:USERNAME"

    if ($Uninstall) {
        Write-Step '2. Remove the service'
        if (Get-Service -Name $Id -ErrorAction SilentlyContinue) {
            if (-not (Stop-Sa7Service $Id 30)) { throw "$Id did not stop" }
            [void](Invoke-Native $SvcExe @('uninstall'))
            Start-Sleep -Seconds 2
            if (Get-Service -Name $Id -ErrorAction SilentlyContinue) { Add-Check 'FAIL' "$Id removed" 'still registered' }
            else { Add-Check 'PASS' "$Id removed" 'the channels are stopped; live-encoders.json and the logs stay' }
        } else {
            Add-Check 'INFO' $Id 'not registered: nothing to remove'
        }
        throw 'done'
    }

    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) { throw 'Node.js not found: run deploy\install-prereqs.ps1' }
    $winsw = Join-Path $P.Tools 'winsw.exe'
    if (-not (Test-Path $winsw)) { throw "$winsw not found: run deploy\install-prereqs.ps1" }
    if (-not (Test-Path $Config)) {
        throw "$Config not found: copy deploy\live\live-encoders.example.json there and put the capture devices of each channel in it"
    }
    Add-Check 'PASS' 'Node, WinSW and the settings file present' $Config

    # the other way of running the channels (deploy\live\install-live-tasks.ps1): never both
    $tasks = @(Get-ScheduledTask -TaskName 'Sa7Live-*' -ErrorAction SilentlyContinue)
    if ($tasks.Count -gt 0) {
        $names = ($tasks | ForEach-Object { $_.TaskName }) -join ', '
        throw "scheduled tasks for the channels are registered ($names): at the next start of the server they would take the capture devices too. Remove them first: deploy\live\install-live-tasks.ps1 -Remove"
    }

    # checked while the service still runs: with a mistake in the file the channels stay on the old settings
    $r = Invoke-NativeCapture 'node' @($Encoder, '--check', '--config', $Config) $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -ne 0) { throw 'the settings file or the devices are not ready; details above' }
    Add-Check 'PASS' 'Settings read, nothing holds the devices' 'details above'

    Write-Step '2. The service'
    $svc = Get-Service -Name $Id -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -ne 'Stopped') {
        Write-Host "  stopping $Id (the channels are cut until it starts again)"
        if (-not (Stop-Sa7Service $Id 30)) { throw "$Id did not stop" }
    }
    if ($svc -and $Reinstall) {
        Write-Host "  removing $Id to register it again (-Reinstall)"
        [void](Invoke-Native $SvcExe @('uninstall'))
        Start-Sleep -Seconds 2
        $svc = $null
    }
    New-Item -ItemType Directory -Force -Path $SvcDir | Out-Null
    $same = (Test-Path $SvcExe) -and ((Get-FileHash $SvcExe).Hash -eq (Get-FileHash $winsw).Hash)
    if (-not $same) { Copy-Item -Path $winsw -Destination $SvcExe -Force }
    $xml = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\services\Sa7Live.xml.tpl'))
    $values = @{ NODE_EXE = $node.Source; SA7_ROOT = $P.Root }
    foreach ($k in $values.Keys) { $xml = $xml.Replace("{{$k}}", [Security.SecurityElement]::Escape([string]$values[$k])) }
    if ($xml -match '\{\{[A-Z_]+\}\}') { throw "services\Sa7Live.xml.tpl: a placeholder has no value ($($Matches[0]))" }
    Write-Utf8NoBom (Join-Path $SvcDir "$Id.xml") $xml

    if (-not $svc) {
        Write-Host ''
        Write-Host "WinSW now registers $Id and asks for the Windows account that runs it:" -ForegroundColor Yellow
        Write-Host '  account name : .\Administrator   (the account the capture devices are used with)'
        Write-Host '  password     : that account''s Windows password (typed here only, not saved in any file)'
        Write-Host '  "log on as a service" question: answer y'
        Write-Host ''
        & $SvcExe install /p
        if (-not (Get-Service -Name $Id -ErrorAction SilentlyContinue)) { throw "WinSW did not register $Id" }
    }
    $info = Get-ServiceInfo $Id
    Add-Check 'PASS' "$Id registered" "account $($info.StartName), start $($info.StartMode)"
    if ($info.StartName -notmatch 'LocalSystem|LocalService|NetworkService') {
        $g = Grant-ServiceLogonRight $info.StartName
        Add-Check 'PASS' "'Log on as a service' for $($info.StartName)" $(if ($g -eq 'granted') { 'given now (Local Security Policy)' } else { 'already there' })
    }

    Write-Step '3. Start, and wait for every channel to write its playlist (up to 90 seconds)'
    if (Test-Path $Status) { Remove-Item -Path $Status -Force }
    if (-not (Start-Sa7Service $Id)) { throw "$Id did not start; see $($P.Logs)\services\$Id.out.log" }
    $st = $null
    $ready = $false
    for ($i = 0; $i -lt 45; $i++) {
        Start-Sleep -Seconds 2
        $st = Read-LiveStatus
        if (-not $st) { continue }
        $on = @($st.channels | Where-Object { $_.state -ne 'disabled' })
        $moving = @($on | Where-Object { $_.state -eq 'running' -and $null -ne $_.listAgeS -and $_.listAgeS -le 30 })
        if ($on.Count -gt 0 -and $moving.Count -eq $on.Count) { $ready = $true; break }
    }
    if (-not $st) {
        Add-Check 'FAIL' 'The encoder' "no status file after 90 s; see $($P.Logs)\services\$Id.out.log"
    } else {
        foreach ($c in $st.channels) {
            if ($c.state -eq 'disabled') { Add-Check 'INFO' "Channel $($c.name)" 'not enabled in the settings file'; continue }
            $age = if ($null -ne $c.listAgeS) { "$($c.listAgeS) s" } else { 'none yet' }
            if ($c.state -eq 'running' -and $null -ne $c.listAgeS -and $c.listAgeS -le 30 -and $c.restarts -eq 0) {
                Add-Check 'PASS' "Channel $($c.name)" "running (pid $($c.pid)); its playlist was written $age ago"
            } elseif ($c.state -eq 'running' -and $null -ne $c.listAgeS -and $c.listAgeS -le 30) {
                Add-Check 'WARN' "Channel $($c.name)" "running now (pid $($c.pid)), after $($c.restarts) restart(s): $($c.lastExit.reason); see $($P.Logs)\live\$($c.name).log"
            } else {
                $why = if ($c.lastExit) { "last end: $($c.lastExit.reason) after $($c.lastExit.ranS) s" } else { 'no playlist yet' }
                Add-Check 'FAIL' "Channel $($c.name)" "state $($c.state), playlist written: $age; $why; see $($P.Logs)\live\$($c.name).log"
                $chLog = Join-Path $P.Logs "live\$($c.name).log"
                if (Test-Path $chLog) { Get-Content -Path $chLog -Tail 12 | ForEach-Object { Write-Host "      $_" } }
            }
        }
    }
    if ($ready) { Add-Check 'INFO' 'Next' 'deploy\verify\verify-us4.ps1, then restart the server once and run it again: the channels must be back by themselves' }
} catch {
    if ($_.Exception.Message -ne 'done') { Add-Check 'FAIL' 'install-live stopped' $_.Exception.Message }
} finally {
    Write-Result 'install-live' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
