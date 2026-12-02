<#
.SYNOPSIS
  Sa7 Portal - the live channels as Task Scheduler tasks: one .bat per channel, started with the
  server, no window (the owner's choice of 2026-12-02; tasks T012, T083).

.DESCRIPTION
  Each C:\Sa7Live\<name>.bat runs the channel's ffmpeg in a loop (deploy\live\live-channel.example.bat).
  This script registers one task per .bat, named "Sa7Live-<name>":
    - trigger: at startup (20 seconds after), whether a user is logged on or not, so no window
    - no time limit (a task made by hand is stopped after 3 days by default)
    - one instance only
  It asks once for the Windows account and its password (typed in the Windows box only; kept by
  Task Scheduler, not written in any file), starts the tasks, and waits until every channel writes
  its playlist.
  Before running it: close OSCastPro and any cmd window running ffmpeg (a capture device can be
  opened by one program only). It refuses to run while the service Sa7Live is registered.
  Run it again after adding a .bat. To stop a channel: Task Scheduler > Sa7Live-<name> > End.
  -Remove ends and removes the tasks; the .bat files and logs stay.
  Output is saved to C:\Sa7Portal\logs\install-live-tasks.txt.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\live\install-live-tasks.ps1
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [string]$Folder = 'C:\Sa7Live',
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$P = Get-Sa7Paths $Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'install-live-tasks.txt'
Start-Transcript -Path $log -Force | Out-Null

# The value of: set "KEY=value" in a .bat, or $null.
function Get-BatValue([string]$File, [string]$Key) {
    foreach ($line in [IO.File]::ReadAllLines($File)) {
        if ($line -match ('^\s*set\s+"' + [regex]::Escape($Key) + '=(.*)"\s*$')) { return $Matches[1] }
    }
    return $null
}

try {
    Write-Step '1. Checks'
    if (-not (Test-IsAdmin)) { throw 'Run PowerShell as Administrator (right-click > Run as administrator).' }
    Add-Check 'PASS' 'Running as Administrator' "$env:USERDOMAIN\$env:USERNAME"

    $old = @(Get-ScheduledTask -TaskName 'Sa7Live-*' -ErrorAction SilentlyContinue)
    if ($Remove) {
        Write-Step '2. Remove the tasks'
        if ($old.Count -eq 0) { Add-Check 'INFO' 'Tasks' 'none registered: nothing to remove' }
        foreach ($t in $old) {
            Stop-ScheduledTask -TaskName $t.TaskName -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $t.TaskName -Confirm:$false
            Add-Check 'PASS' "$($t.TaskName) removed" 'its channel is stopped; the .bat and the logs stay'
        }
        throw 'done'
    }

    if (Get-Service -Name 'Sa7Live' -ErrorAction SilentlyContinue) {
        throw 'the service Sa7Live is registered: two programs cannot write the same channels. Remove it first: deploy\live\install-live.ps1 -Uninstall'
    }
    if (-not (Test-Path $Folder)) { throw "$Folder not found: put the channels' .bat files there" }
    $bats = @(Get-ChildItem -Path $Folder -Filter '*.bat' | Sort-Object Name)
    if ($bats.Count -eq 0) { throw "no .bat file in $Folder" }

    $channels = @()
    foreach ($b in $bats) {
        $name = Get-BatValue $b.FullName 'NAME'
        $out = Get-BatValue $b.FullName 'OUT'
        $ffmpeg = Get-BatValue $b.FullName 'FFMPEG'
        if (-not $name -or -not $out -or -not $ffmpeg) { Add-Check 'FAIL' $b.Name 'no NAME, OUT or FFMPEG line: not a channel file'; continue }
        if ($name -notmatch '^[A-Za-z0-9_-]{1,60}$') { Add-Check 'FAIL' $b.Name "NAME ""$name"": letters, digits, _ and - only"; continue }
        if ($b.BaseName -ne $name) { Add-Check 'FAIL' $b.Name "the file is named $($b.BaseName) but its NAME is ${name}: make them the same"; continue }
        if (-not (Test-Path $ffmpeg)) { Add-Check 'FAIL' $b.Name "$ffmpeg not found"; continue }
        if (-not (Test-Path $out)) { Add-Check 'FAIL' $b.Name "the live folder $out not found"; continue }
        if ([IO.File]::ReadAllText($b.FullName) -match 'PUT THE (VIDEO|AUDIO) DEVICE HERE') { Add-Check 'FAIL' $b.Name 'still holds the example text instead of the capture devices'; continue }
        $channels += [pscustomobject]@{ Name = $name; Bat = $b.FullName; Playlist = (Join-Path $out "$name.m3u8"); Task = "Sa7Live-$name" }
        Add-Check 'PASS' $b.Name "channel $name, written to $out\$name.m3u8"
    }
    for ($i = 0; $i -lt $channels.Count; $i++) {
        for ($j = 0; $j -lt $channels.Count; $j++) {
            if ($i -ne $j -and $channels[$j].Name.StartsWith($channels[$i].Name)) {
                Add-Check 'FAIL' 'Channel names' "$($channels[$j].Name) begins with $($channels[$i].Name): they would write over each other's segments"
            }
        }
    }
    if ((Get-FailCount) -gt 0) { throw 'the channel files are not ready; details above' }

    # what holds the capture devices now (the tasks themselves are ended before they start again)
    foreach ($t in $old) { Stop-ScheduledTask -TaskName $t.TaskName -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 3
    # ffmpeg2.exe is the capture ffmpeg; Jellyfin's own ffmpeg.exe (films) is not looked at
    $busy = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^(OSCastPro|ffmpeg2)$' })
    if ($busy.Count -gt 0) {
        $names = ($busy | ForEach-Object { "$($_.ProcessName) (pid $($_.Id))" }) -join ', '
        throw "close these first, they hold the capture devices: $names (OSCastPro: Stop then X; a cmd window running ffmpeg: close it)"
    }
    Add-Check 'PASS' 'Nothing holds the capture devices' 'no OSCastPro and no ffmpeg2 running'

    Write-Step '2. The tasks'
    Write-Host ''
    Write-Host 'Windows now asks for the account that runs the channels:' -ForegroundColor Yellow
    Write-Host '  the account the capture devices are used with (Administrator) and its Windows password.'
    Write-Host '  The password goes to Task Scheduler only; it is not written in any file.'
    Write-Host ''
    $cred = Get-Credential -UserName "$env:COMPUTERNAME\Administrator" -Message 'The Windows account that runs the live channels'
    if (-not $cred) { throw 'no account given' }

    foreach ($c in $channels) {
        $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c ""$($c.Bat)""" -WorkingDirectory $Folder
        $trigger = New-ScheduledTaskTrigger -AtStartup
        $trigger.Delay = 'PT20S'
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
        [void](Register-ScheduledTask -TaskName $c.Task -Action $action -Trigger $trigger -Settings $settings -User $cred.UserName -Password $cred.GetNetworkCredential().Password -RunLevel Highest -Description "Sa7 portal: live channel $($c.Name) (ffmpeg in a loop)" -Force)
        Add-Check 'PASS' "$($c.Task) registered" "at startup, as $($cred.UserName), no time limit"
    }
    $cred = $null

    Write-Step '3. Start, and wait for every channel to write its playlist (up to 90 seconds)'
    $since = Get-Date
    foreach ($c in $channels) { Start-ScheduledTask -TaskName $c.Task }
    $pending = @($channels)
    for ($i = 0; $i -lt 45 -and $pending.Count -gt 0; $i++) {
        Start-Sleep -Seconds 2
        $pending = @($pending | Where-Object { -not ((Test-Path $_.Playlist) -and ((Get-Item $_.Playlist).LastWriteTime -gt $since)) })
    }
    foreach ($c in $channels) {
        $state = (Get-ScheduledTask -TaskName $c.Task).State
        if ($pending -contains $c) {
            Add-Check 'FAIL' "Channel $($c.Name)" "no playlist written in 90 s (task state $state). Put LOGLEVEL=error in $($c.Bat), run it by hand, and read $Folder\logs\$($c.Name)-ffmpeg.log"
            $chLog = Join-Path $Folder "logs\$($c.Name).log"
            if (Test-Path $chLog) { Get-Content -Path $chLog -Tail 6 | ForEach-Object { Write-Host "      $_" } }
        } else {
            Add-Check 'PASS' "Channel $($c.Name)" "its playlist is being written (task state $state)"
        }
    }
    if ($pending.Count -eq 0) { Add-Check 'INFO' 'Next' 'deploy\verify\verify-us4.ps1, then restart the server once and run it again: the channels must be back by themselves' }
} catch {
    if ($_.Exception.Message -ne 'done') { Add-Check 'FAIL' 'install-live-tasks stopped' $_.Exception.Message }
} finally {
    Write-Result 'install-live-tasks' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
