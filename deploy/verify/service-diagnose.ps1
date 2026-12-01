<#
.SYNOPSIS
  Sa7 Portal - why does a Windows service of the portal not start? (T034 follow-up)

.DESCRIPTION
  For Sa7Backend and Sa7Nginx: the service settings, one start attempt with the exact Windows
  error code, the Service Control Manager events of the last 6 hours, the WinSW log files, and
  who holds the "log on as a service" right. Changes nothing except trying to start each service
  once (and stopping it again if it did start, so nothing is left half-configured).
  No password is read or shown. Output: C:\Sa7Portal\logs\service-diagnose.txt

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\service-diagnose.ps1
#>
[CmdletBinding()]
param([string]$Root = 'C:\Sa7Portal')

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$P = Get-Sa7Paths $Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'service-diagnose.txt'
Start-Transcript -Path $log -Force | Out-Null

function Show-Tail([string]$File, [int]$Lines) {
    if (Test-Path $File) {
        Write-Host "  --- $(Split-Path -Leaf $File) (last $Lines lines, $((Get-Item $File).Length) bytes)"
        Get-Content -Path $File -Tail $Lines -Encoding UTF8 | ForEach-Object { Write-Host "  | $_" }
    } else {
        Write-Host "  --- $(Split-Path -Leaf $File): not there"
    }
}

try {
    Write-Step 'Windows'
    $os = Get-CimInstance Win32_OperatingSystem
    Write-Host "  $($os.Caption) build $($os.BuildNumber), up since $($os.LastBootUpTime)"
    $dotnet = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -ErrorAction SilentlyContinue).Release
    Write-Host "  .NET Framework 4 release key: $dotnet"
    $winsw = Join-Path $P.Tools 'winsw.exe'
    if (Test-Path $winsw) { Write-Host "  WinSW: $((Get-Item $winsw).VersionInfo.FileVersion), $((Get-Item $winsw).Length) bytes" }

    foreach ($id in @('Sa7Backend', 'Sa7Nginx')) {
        Write-Step $id
        $s = Get-ServiceInfo $id
        if (-not $s) { Write-Host '  not registered'; continue }
        Write-Host "  state $($s.State), start $($s.StartMode), account '$($s.StartName)', last exit code $($s.ExitCode)"
        Write-Host "  program: $($s.PathName)"
        $dir = Join-Path $P.Services $id
        foreach ($f in @("$id.exe", "$id.xml")) {
            $full = Join-Path $dir $f
            Write-Host "  $f : $(if (Test-Path $full) { "present, $((Get-Item $full).Length) bytes" } else { 'MISSING' })"
        }

        if ($s.State -ne 'Running') {
            Write-Host '  start attempt (sc.exe start):'
            $r = Invoke-NativeCapture 'sc.exe' @('start', $id)
            foreach ($l in $r.Lines) { if ($l.Trim()) { Write-Host "  | $l" } }
            Start-Sleep -Seconds 5
            $s2 = Get-ServiceInfo $id
            Write-Host "  after 5 s: state $($s2.State), exit code $($s2.ExitCode)"
            if ($s2.State -eq 'Running') {
                Write-Host '  it started now; stopping it again so install.ps1 can start it in order'
                [void](Stop-Sa7Service $id 30)
            }
        }

        Write-Host '  Service Control Manager events (last 6 hours):'
        $since = (Get-Date).AddHours(-6)
        $ev = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Service Control Manager'; StartTime = $since } -ErrorAction SilentlyContinue |
            Where-Object { $_.Message -match [regex]::Escape($id) -or $_.Message -match [regex]::Escape("Sa7 $($id.Substring(3))") } |
            Select-Object -First 8)
        if (-not $ev.Count) { Write-Host '  | none' }
        foreach ($e in $ev) { Write-Host ("  | {0:HH:mm:ss} id {1}: {2}" -f $e.TimeCreated, $e.Id, (($e.Message -replace '\s+', ' ').Trim())) }

        $logs = Join-Path $P.Logs 'services'
        foreach ($suffix in @('wrapper.log', 'err.log', 'out.log')) { Show-Tail (Join-Path $logs "$id.$suffix") 15 }
    }

    Write-Step 'Who may log on as a service'
    $tmp = Join-Path $env:TEMP 'sa7-rights.inf'
    [void](Invoke-NativeCapture 'secedit.exe' @('/export', '/areas', 'USER_RIGHTS', '/cfg', $tmp))
    if (Test-Path $tmp) {
        foreach ($l in (Get-Content $tmp)) {
            if ($l -match '^(SeServiceLogonRight|SeDenyServiceLogonRight|SeDenyInteractiveLogonRight)\s*=\s*(.*)$') {
                $names = foreach ($entry in ($Matches[2] -split ',')) {
                    $x = $entry.Trim()
                    if ($x.StartsWith('*')) {
                        try { (New-Object Security.Principal.SecurityIdentifier($x.Substring(1))).Translate([Security.Principal.NTAccount]).Value } catch { $x }
                    } else { $x }
                }
                Write-Host "  $($Matches[1]): $($names -join ', ')"
            }
        }
        Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    }
    try {
        $r = Get-AccountRights '.\Administrator'
        Write-Host "  rights given to .\Administrator itself (LSA): $(if ($r.Count) { $r -join ', ' } else { 'none' })"
    } catch { Write-Host "  rights of .\Administrator: $($_.Exception.Message)" }
    $admin = Get-LocalUser -ErrorAction SilentlyContinue | Where-Object { $_.SID.Value -match '-500$' }
    if ($admin) { Write-Host "  built-in Administrator: name '$($admin.Name)', enabled $($admin.Enabled), password expires $($admin.PasswordExpires)" }
} catch {
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
} finally {
    Write-Host ''
    Write-Host 'RESULT service-diagnose: done'
    Write-Host "Saved to $log"
    Stop-Transcript | Out-Null
}
