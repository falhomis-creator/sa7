<#
.SYNOPSIS
  Sa7 Portal - daily upkeep: backup of the database and settings, turn of nginx's logs (task T114).

.DESCRIPTION
  Run every day by the scheduled task "Sa7Maintenance" (installed with -Install), or by hand.
  The work is done by the backend tool dist\cli\upkeep.js (tested code); this script only runs it,
  keeps its output and installs or removes the scheduled task.
    1. a consistent copy of data\sa7.db (VACUUM INTO, the backend keeps running) with .env,
       live-encoders.json, data\maintenance.html and data\logos, into
       F:\Sa7Backup\<date>_<hhmm>\ (Yemen time) with manifest.json (sizes and sha256)
    2. backups older than -KeepDays days are deleted, only after today's copy succeeded
    3. nginx\logs\access.log and error.log become access.log-<date> and error.log-<date>, then
       "nginx -s reopen"; turned logs older than -KeepDays days are deleted
    4. this script's own logs (logs\maintenance\<date>.log) older than -KeepDays days are deleted
  Jellyfin's own data (decision of the owner 2026-12-04):
    - in step 1, inside the same folder of the day: jellyfin\data (each *.db as a whole copy taken
      while Jellyfin runs, checked), jellyfin\config, jellyfin\root, jellyfin\plugins.
      If this part fails the portal's copy of the day is kept and the run ends FAILED.
    5. once a week, a second run of the tool brings F:\Sa7Backup\jellyfin-metadata up to date with
       Jellyfin's metadata folder (one mirror, not one per day; files Jellyfin no longer has leave
       the mirror). It stops itself after 90 minutes and goes on the next day.
  Nothing else is ever deleted: only folders and files with exactly these names. Nothing is ever
  written or deleted in Jellyfin's own folders.

  Restoring a backup (by hand, see quickstart.md):
    Stop-Service Sa7Backend; copy <backup>\sa7.db over data\sa7.db; delete data\sa7.db-wal and
    data\sa7.db-shm if present; Start-Service Sa7Backend.

.PARAMETER Install
  Register the scheduled task Sa7Maintenance: every day at -At, as SYSTEM. Run as Administrator.

.PARAMETER Uninstall
  Remove the scheduled task Sa7Maintenance (the backups stay).

.PARAMETER Root
  The portal folder (default C:\Sa7Portal).

.PARAMETER BackupDir
  Where the backups go (default F:\Sa7Backup, decision of the owner 2026-12-04).

.PARAMETER KeepDays
  Days of backups and logs kept (default 30, decision of the owner 2026-12-04).

.PARAMETER JellyfinDir
  Jellyfin's data folder. Empty (the default): C:\ProgramData\Jellyfin\Server when it exists, or
  JELLYFIN_DATA_DIR from .env. 'none' switches Jellyfin's part off.

.PARAMETER At
  Time of the daily run for -Install (default 05:30, after the nightly sync of 04:00).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\maintenance.ps1 -Install
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\maintenance.ps1
  Get-ScheduledTaskInfo -TaskName Sa7Maintenance
#>
[CmdletBinding()]
param(
    [switch]$Install,
    [switch]$Uninstall,
    [string]$Root = 'C:\Sa7Portal',
    [string]$BackupDir = 'F:\Sa7Backup',
    [ValidateRange(1, 365)][int]$KeepDays = 30,
    [string]$JellyfinDir = '',
    [ValidatePattern('^\d{2}:\d{2}$')][string]$At = '05:30'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$TaskName = 'Sa7Maintenance'
$P = Get-Sa7Paths $Root

if ($Install -and $Uninstall) { throw 'Use -Install or -Uninstall, not both.' }

if ($Uninstall) {
    if (-not (Test-IsAdmin)) { throw 'Run PowerShell as Administrator.' }
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "Scheduled task $TaskName removed. The backups in $BackupDir are still there."
    } else {
        Write-Host "No scheduled task named $TaskName."
    }
    exit 0
}

if ($Install) {
    if (-not (Test-IsAdmin)) { throw 'Run PowerShell as Administrator.' }
    $script = Join-Path $P.Root 'deploy\maintenance.ps1'
    if (-not (Test-Path $script)) { throw "$script not found" }
    $drive = $BackupDir.Substring(0, 2)
    if (-not (Test-Path ($drive + '\'))) { Write-Host "WARNING: drive $drive is not there now; the daily run will fail until it is." -ForegroundColor Yellow }
    $argLine = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Root "{1}" -BackupDir "{2}" -KeepDays {3}' -f $script, $P.Root, $BackupDir, $KeepDays
    if ($JellyfinDir) { $argLine += ' -JellyfinDir "{0}"' -f $JellyfinDir }
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argLine -WorkingDirectory $P.Root
    $trigger = New-ScheduledTaskTrigger -Daily -At $At
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 4)
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
        -Description 'Sa7 Portal: daily backup of the database, the settings and Jellyfin''s data to the backup drive, turn of the nginx logs, weekly mirror of Jellyfin''s metadata (deploy\maintenance.ps1, T114).' -Force | Out-Null
    $next = (Get-ScheduledTaskInfo -TaskName $TaskName).NextRunTime
    Write-Host "Scheduled task $TaskName registered: every day at $At as SYSTEM, next run $next."
    Write-Host "Backups go to $BackupDir and are kept $KeepDays days. To try it now:"
    Write-Host "  Start-ScheduledTask -TaskName $TaskName   (then read $($P.Logs)\maintenance\<today>.log)"
    exit 0
}

# ------------------------------------------------------------------ the daily run
$logDir = Join-Path $P.Logs 'maintenance'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir ((Get-Date).ToString('yyyy-MM-dd') + '.log')

function Write-Log([string]$Text) {
    Write-Host $Text
    Add-Content -Path $log -Value $Text -Encoding UTF8
}

Write-Log ('==== {0} upkeep (backup to {1}, keep {2} days)' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $BackupDir, $KeepDays)
$node = 'node'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    $node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
    if (-not (Test-Path $node)) {
        Write-Log 'RESULT upkeep: FAILED - Node.js not found'
        exit 1
    }
}
$tool = Join-Path $P.Backend 'dist\cli\upkeep.js'
if (-not (Test-Path $tool)) {
    Write-Log "RESULT upkeep: FAILED - $tool not found (run deploy\deploy.ps1 first)"
    exit 1
}
$env:SA7_ROOT = $P.Root
$toolArgs = @('--env-file-if-exists=..\.env', 'dist\cli\upkeep.js', '--backup-dir', $BackupDir, '--keep-days', [string]$KeepDays)
if ($JellyfinDir) { $toolArgs += @('--jellyfin-dir', $JellyfinDir) }
$r = Invoke-NativeCapture $node $toolArgs $P.Backend
foreach ($l in $r.Lines) { Write-Log "  $l" }
$failed = ($r.Code -ne 0)

# The weekly mirror of Jellyfin's metadata: a run of its own, after the daily one is written down.
# On most days it only says that the mirror is up to date.
Write-Log ('==== {0} jellyfin metadata mirror' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'))
$m = Invoke-NativeCapture $node ($toolArgs + '--jellyfin-mirror') $P.Backend
foreach ($l in $m.Lines) { Write-Log "  $l" }
if ($m.Code -ne 0) { $failed = $true }

if ($failed) { exit 1 }
exit 0
