<#
.SYNOPSIS
  Sa7 Portal - run Jellyfin as a Windows service that starts with the server (task T015, gate R12).

.DESCRIPTION
  Three modes:

    (no switch)  Inspect only. Saves how Jellyfin is started today, lists the tray app's autostart
                 entries and shows the plan. Changes nothing. Run it while Jellyfin is RUNNING.

    -Apply       Installs and starts the "Sa7Jellyfin" service (WinSW), then disables the tray app's
                 autostart (shortcuts are moved, registry values are saved before removal, so
                 -Rollback can restore them). Jellyfin must be STOPPED first (tray icon > Exit).
                 WinSW asks for the Windows account that runs Jellyfin (the same account that runs it
                 today, so it keeps its data and its NAS credential). No password is stored in a file.

    -Rollback    Removes the service and restores the tray app's autostart.

  Results are written to logs\phase0\gate-jellyfin-service.txt.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\verify\gate-jellyfin-service.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\verify\gate-jellyfin-service.ps1 -Apply
#>
[CmdletBinding()]
param(
    [switch]$Apply,
    [switch]$Rollback,
    [string]$Root = ''
)

$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path }

$SvcId       = 'Sa7Jellyfin'
$SvcDir      = Join-Path $Root "services\$SvcId"
$SvcExe      = Join-Path $SvcDir "$SvcId.exe"
$OutDir      = Join-Path $Root 'logs\phase0'
$CmdFile     = Join-Path $OutDir 'jellyfin-cmdline.json'
$DisabledDir = Join-Path $OutDir 'disabled-startup'
$EntriesFile = Join-Path $DisabledDir 'entries.json'
$Winsw       = Join-Path $Root 'tools\winsw.exe'
$Template    = Join-Path $Root 'deploy\services\Sa7Jellyfin.xml.tpl'
$HealthUrl   = 'http://127.0.0.1:8096/health'

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$script:Results = New-Object System.Collections.ArrayList

function Add-Result {
    param([string]$Status, [string]$Name, [string]$Detail = '')
    [void]$script:Results.Add([pscustomobject]@{ Status = $Status; Name = $Name; Detail = $Detail })
    $color = @{ PASS = 'Green'; FAIL = 'Red'; WARN = 'Yellow'; INFO = 'Gray' }[$Status]
    $text = '[{0,-4}] {1}' -f $Status, $Name
    if ($Detail) { $text = "$text - $Detail" }
    Write-Host $text -ForegroundColor $color
}

function Save-Report {
    $failed = @($script:Results | Where-Object { $_.Status -eq 'FAIL' }).Count
    $lines = @($script:Results | ForEach-Object {
        $t = '[{0,-4}] {1}' -f $_.Status, $_.Name
        if ($_.Detail) { $t = "$t - $($_.Detail)" }
        $t
    })
    $result = 'PASSED'
    if ($failed) { $result = 'FAILED' }
    $lines += "RESULT gate-jellyfin-service: $result ($failed failed)"
    [IO.File]::WriteAllLines((Join-Path $OutDir 'gate-jellyfin-service.txt'), [string[]]$lines, (New-Object Text.UTF8Encoding $false))
    $color = 'Green'
    if ($failed) { $color = 'Red' }
    Write-Host $lines[-1] -ForegroundColor $color
    return $failed
}

function Test-IsAdmin {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Read-DotEnv {
    $h = @{}
    $f = Join-Path $Root '.env'
    if (Test-Path $f) {
        foreach ($l in [IO.File]::ReadAllLines($f)) {
            $t = $l.Trim()
            if (-not $t -or $t.StartsWith('#')) { continue }
            $i = $t.IndexOf('=')
            if ($i -gt 0) { $h[$t.Substring(0, $i).Trim()] = $t.Substring($i + 1).Trim() }
        }
    }
    return $h
}

function Get-ArgsFromCommandLine([string]$CommandLine) {
    if (-not $CommandLine) { return '' }
    $cl = $CommandLine.Trim()
    if ($cl.StartsWith('"')) {
        $end = $cl.IndexOf('"', 1)
        if ($end -lt 0) { return '' }
        return $cl.Substring($end + 1).Trim()
    }
    $i = $cl.IndexOf(' ')
    if ($i -lt 0) { return '' }
    return $cl.Substring($i + 1).Trim()
}

function Get-TrayStartupEntries {
    $items = @()
    foreach ($folder in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('CommonStartup'))) {
        if ($folder -and (Test-Path $folder)) {
            Get-ChildItem -Path $folder -Filter '*.lnk' -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match 'jellyfin' } |
                ForEach-Object { $items += [pscustomobject]@{ Kind = 'Shortcut'; Location = $folder; Name = $_.Name; Value = $_.FullName } }
        }
    }
    foreach ($key in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Run',
                       'HKLM:\Software\Microsoft\Windows\CurrentVersion\Run',
                       'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run')) {
        if (Test-Path $key) {
            $props = Get-ItemProperty -Path $key
            foreach ($prop in $props.PSObject.Properties) {
                if ($prop.Name -like 'PS*') { continue }
                if (("{0} {1}" -f $prop.Name, $prop.Value) -match 'jellyfin') {
                    $items += [pscustomobject]@{ Kind = 'Registry'; Location = $key; Name = $prop.Name; Value = [string]$prop.Value }
                }
            }
        }
    }
    return ,$items
}

function Wait-Healthy([int]$Seconds) {
    $deadline = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $r = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 5
            if ($r.Content -match 'Healthy') { return $true }
        } catch { }
        Start-Sleep -Seconds 2
    }
    return $false
}

function Get-RangeStatus([string]$Url, [string]$Token) {
    $auth = 'MediaBrowser Client="Sa7Portal", Device="Sa7Server", DeviceId="sa7-portal-backend", Version="0.1.0", Token="' + $Token + '"'
    $req = [Net.HttpWebRequest]::Create($Url)
    $req.Headers.Add('Authorization', $auth)
    $req.AddRange(0, 1048575)
    $req.Timeout = 90000
    try {
        $resp = $req.GetResponse()
        $code = [int]$resp.StatusCode
        $resp.Close()
        return $code
    } catch [Net.WebException] {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        return 0
    }
}

function Test-NasThroughJellyfin {
    $envh = Read-DotEnv
    $probeFile = Join-Path $OutDir 'probe.json'
    if (-not $envh['JELLYFIN_PORTAL_TOKEN'] -or -not (Test-Path $probeFile)) {
        Add-Result 'WARN' 'Jellyfin can read the NAS' 'run deploy\verify\jf-probe.mjs first (task T007)'
        return
    }
    $probe = [IO.File]::ReadAllText($probeFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
    $ref = $probe.refs.direct
    if (-not $ref) { $ref = $probe.refs.any }
    if (-not $ref) { Add-Result 'WARN' 'Jellyfin can read the NAS' 'no reference file in probe.json'; return }
    $url = "http://127.0.0.1:8096/Videos/$($ref.id)/stream?static=true&mediaSourceId=$($ref.mediaSourceId)"
    $code = Get-RangeStatus $url $envh['JELLYFIN_PORTAL_TOKEN']
    if ($code -eq 206) { Add-Result 'PASS' 'Jellyfin can read the NAS' 'first 1 MB of a library file' }
    else { Add-Result 'FAIL' 'Jellyfin can read the NAS' "HTTP $code - the service account may not have the NAS credential" }
}

Write-Host ''
Write-Host '=== Sa7 Portal: Jellyfin as a Windows service (T015) ===' -ForegroundColor Cyan

# ---------------------------------------------------------------- rollback
if ($Rollback) {
    if (-not (Test-IsAdmin)) { Write-Host 'Run PowerShell as Administrator.' -ForegroundColor Red; exit 2 }
    if (Test-Path $SvcExe) {
        & $SvcExe stopwait | Out-Host
        & $SvcExe uninstall | Out-Host
        Add-Result 'INFO' 'Service removed' $SvcId
    } else {
        Add-Result 'INFO' 'Service not installed' $SvcId
    }
    if (Test-Path $EntriesFile) {
        $entries = [IO.File]::ReadAllText($EntriesFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
        foreach ($e in $entries) {
            if ($e.Kind -eq 'Shortcut') {
                $src = Join-Path $DisabledDir $e.Name
                if (Test-Path -LiteralPath $src) { Move-Item -LiteralPath $src -Destination $e.Value -Force }
            } else {
                New-ItemProperty -Path $e.Location -Name $e.Name -Value $e.Value -PropertyType String -Force | Out-Null
            }
            Add-Result 'INFO' 'Tray autostart restored' $e.Name
        }
        Move-Item -LiteralPath $EntriesFile -Destination ($EntriesFile + '.restored') -Force
    }
    Add-Result 'INFO' 'Next' 'start "Jellyfin Tray App" from the Start menu (or reboot)'
    [void](Save-Report)
    exit 0
}

# ---------------------------------------------------------------- inspect (always)
$procs = @(Get-CimInstance Win32_Process -Filter "Name='jellyfin.exe'")
$trays = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'jellyfin' -and $_.Name -match 'tray' })
$svc   = Get-Service -Name $SvcId -ErrorAction SilentlyContinue

if ($svc) {
    $ws = Get-CimInstance Win32_Service -Filter "Name='$SvcId'"
    Add-Result 'INFO' 'Service exists' "state $($ws.State), start $($ws.StartMode), account $($ws.StartName)"
    if (Wait-Healthy 20) { Add-Result 'PASS' 'Jellyfin answers' $HealthUrl } else { Add-Result 'FAIL' 'Jellyfin answers' "no answer from $HealthUrl" }
    if ($ws.StartMode -eq 'Auto') { Add-Result 'PASS' 'Service starts with Windows' } else { Add-Result 'FAIL' 'Service starts with Windows' "start mode is $($ws.StartMode)" }
    Test-NasThroughJellyfin
    if ($trays.Count) { Add-Result 'WARN' 'Tray app is also running' 'exit it; the service replaces it' }
    $uptime = (Get-Date) - (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
    if ($uptime.TotalMinutes -lt 30) { Add-Result 'PASS' 'Came back by itself after a restart' ("server up {0:N0} minutes" -f $uptime.TotalMinutes) }
    else { Add-Result 'INFO' 'Restart test' 'restart the server once at a quiet time, then run this script again (no switches)' }
    [void](Save-Report)
    exit 0
}

if ($procs.Count -ge 1) {
    $p = $procs[0]
    $owner = ''
    try { $o = Invoke-CimMethod -InputObject $p -MethodName GetOwner; $owner = "$($o.Domain)\$($o.User)" } catch { }
    $saved = [pscustomobject]@{
        Exe         = $p.ExecutablePath
        CommandLine = $p.CommandLine
        Args        = (Get-ArgsFromCommandLine $p.CommandLine)
        Owner       = $owner
        DataDir     = (Join-Path $env:LOCALAPPDATA 'jellyfin')
        Saved       = (Get-Date).ToString('s')
    }
    [IO.File]::WriteAllText($CmdFile, ($saved | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
    Add-Result 'INFO' 'Jellyfin running now' "$($saved.Exe) $($saved.Args)"
    Add-Result 'INFO' 'Running as' $owner
    Add-Result 'INFO' 'Start command saved' $CmdFile
} elseif (Test-Path $CmdFile) {
    Add-Result 'INFO' 'Jellyfin is stopped' 'using the start command saved earlier'
} else {
    Add-Result 'FAIL' 'Jellyfin is not running and no start command was saved' 'start Jellyfin from the tray, then run this script without switches'
    [void](Save-Report)
    exit 1
}
if ($trays.Count) { Add-Result 'INFO' 'Tray app running' $trays[0].ExecutablePath }

$entries = Get-TrayStartupEntries
if ($entries.Count) {
    foreach ($e in $entries) { Add-Result 'INFO' 'Tray autostart entry' "$($e.Kind): $($e.Name) in $($e.Location)" }
} else {
    Add-Result 'INFO' 'Tray autostart entry' 'none found'
}

if (-not $Apply) {
    Write-Host ''
    Write-Host 'Plan for -Apply:' -ForegroundColor Cyan
    Write-Host "  1. Create $SvcDir with WinSW and Sa7Jellyfin.xml (same program, same data folder)."
    Write-Host '  2. Install the service; WinSW asks for the Windows account and its password.'
    Write-Host '  3. Start it, wait until Jellyfin answers, and check it can still read the NAS.'
    Write-Host "  4. Disable the tray app autostart (moved to $DisabledDir, restorable with -Rollback)."
    Write-Host ''
    Write-Host 'To apply: right-click the Jellyfin tray icon > Exit, then run this script with -Apply.' -ForegroundColor Yellow
    [void](Save-Report)
    exit 0
}

# ---------------------------------------------------------------- apply
if (-not (Test-IsAdmin)) { Write-Host 'Run PowerShell as Administrator.' -ForegroundColor Red; exit 2 }
if (@(Get-Process -Name jellyfin -ErrorAction SilentlyContinue).Count) {
    Add-Result 'FAIL' 'Jellyfin is still running' 'right-click the Jellyfin tray icon > Exit, then run again with -Apply'
    [void](Save-Report)
    exit 1
}
if (-not (Test-Path $Winsw))    { Add-Result 'FAIL' 'WinSW missing' "$Winsw - run deploy\install-prereqs.ps1"; [void](Save-Report); exit 1 }
if (-not (Test-Path $Template)) { Add-Result 'FAIL' 'Service template missing' $Template; [void](Save-Report); exit 1 }

$saved = [IO.File]::ReadAllText($CmdFile, [Text.Encoding]::UTF8) | ConvertFrom-Json
$exe = $saved.Exe
if (-not $exe -or -not (Test-Path $exe)) { Add-Result 'FAIL' 'Jellyfin program not found' "$exe"; [void](Save-Report); exit 1 }
$jfArgs = [string]$saved.Args
if ($jfArgs -notmatch '--datadir|-d\s') {
    if (-not (Test-Path $saved.DataDir)) { Add-Result 'FAIL' 'Jellyfin data folder not found' $saved.DataDir; [void](Save-Report); exit 1 }
    $jfArgs = ('--datadir "{0}" {1}' -f $saved.DataDir, $jfArgs).Trim()
}
if ($jfArgs -notmatch '--service') { $jfArgs = "--service $jfArgs".Trim() }
Add-Result 'INFO' 'Service will run' "$exe $jfArgs"

$esc = { param($s) [Security.SecurityElement]::Escape([string]$s) }
$xml = [IO.File]::ReadAllText($Template)
$xml = $xml.Replace('{{JELLYFIN_EXE}}', (& $esc $exe)).Replace('{{JELLYFIN_ARGS}}', (& $esc $jfArgs))
$xml = $xml.Replace('{{JELLYFIN_DIR}}', (& $esc (Split-Path -Parent $exe))).Replace('{{LOG_DIR}}', (& $esc (Join-Path $Root 'logs\services')))
New-Item -ItemType Directory -Force -Path $SvcDir, (Join-Path $Root 'logs\services') | Out-Null
Copy-Item -Path $Winsw -Destination $SvcExe -Force
[IO.File]::WriteAllText((Join-Path $SvcDir "$SvcId.xml"), $xml, (New-Object Text.UTF8Encoding $false))
Add-Result 'INFO' 'Service files written' $SvcDir

Write-Host ''
Write-Host 'WinSW will now ask for the Windows account that runs Jellyfin:' -ForegroundColor Cyan
$suggest = $saved.Owner
if (-not $suggest) { $suggest = "$env:COMPUTERNAME\$env:USERNAME" }
Write-Host "  account name : $suggest   (you can also type .\$($suggest.Split('\')[-1]))"
Write-Host '  password     : that account''s Windows password'
Write-Host '  If asked about "log on as a service", answer y.'
Write-Host ''
& $SvcExe install /p | Out-Host
if (-not (Get-Service -Name $SvcId -ErrorAction SilentlyContinue)) {
    Add-Result 'FAIL' 'Service installed' 'WinSW did not create the service'
    [void](Save-Report)
    exit 1
}
Add-Result 'PASS' 'Service installed' $SvcId

& $SvcExe start | Out-Host
if (Wait-Healthy 120) {
    Add-Result 'PASS' 'Jellyfin started as a service and answers' $HealthUrl
} else {
    $ws = Get-CimInstance Win32_Service -Filter "Name='$SvcId'"
    Add-Result 'FAIL' 'Jellyfin started as a service and answers' "state $($ws.State). If Windows reports error 1069, open services.msc > Sa7 Jellyfin > Log On, type the password again, OK, then Start."
    Add-Result 'INFO' 'Rollback' 'deploy\verify\gate-jellyfin-service.ps1 -Rollback restores the tray app'
    [void](Save-Report)
    exit 1
}
$ws = Get-CimInstance Win32_Service -Filter "Name='$SvcId'"
Add-Result 'INFO' 'Service' "state $($ws.State), start $($ws.StartMode), account $($ws.StartName)"
Test-NasThroughJellyfin

# Disable the tray autostart only after the service is confirmed working.
New-Item -ItemType Directory -Force -Path $DisabledDir | Out-Null
$moved = @()
foreach ($e in $entries) {
    if ($e.Kind -eq 'Shortcut') {
        Move-Item -LiteralPath $e.Value -Destination (Join-Path $DisabledDir $e.Name) -Force
        Add-Result 'INFO' 'Tray autostart disabled' "moved $($e.Name) to $DisabledDir"
    } else {
        Remove-ItemProperty -Path $e.Location -Name $e.Name
        Add-Result 'INFO' 'Tray autostart disabled' "removed Run value '$($e.Name)' (saved for -Rollback)"
    }
    $moved += $e
}
[IO.File]::WriteAllText($EntriesFile, (ConvertTo-Json -InputObject @($moved)), (New-Object Text.UTF8Encoding $false))

Add-Result 'INFO' 'Next' 'restart the server once at a quiet time, then run this script again with no switches to confirm Jellyfin came back by itself'
[void](Save-Report)
exit 0
