# Shared helpers for install.ps1, deploy.ps1, rollback.ps1 and verify\verify-foundation.ps1.
# Dot-source it:   . (Join-Path $PSScriptRoot 'lib\sa7.ps1')
# Windows PowerShell 5.1, ASCII only. Never prints a secret: values from .env are read by Node.

$script:Sa7Checks = New-Object System.Collections.ArrayList

function Write-Step([string]$Text) {
    Write-Host ''
    Write-Host "==== $Text" -ForegroundColor Cyan
}

# PASS / FAIL / WARN / INFO lines, counted for the RESULT line at the end.
function Add-Check([string]$Status, [string]$Name, [string]$Detail = '') {
    [void]$script:Sa7Checks.Add([pscustomobject]@{ Status = $Status; Name = $Name; Detail = $Detail })
    $color = 'Gray'
    if ($Status -eq 'PASS') { $color = 'Green' }
    elseif ($Status -eq 'WARN') { $color = 'Yellow' }
    elseif ($Status -eq 'FAIL') { $color = 'Red' }
    $line = '[{0,-4}] {1}' -f $Status, $Name
    if ($Detail) { $line = "$line - $Detail" }
    Write-Host $line -ForegroundColor $color
}

function Get-FailCount { return @($script:Sa7Checks | Where-Object { $_.Status -eq 'FAIL' }).Count }
function Get-WarnCount { return @($script:Sa7Checks | Where-Object { $_.Status -eq 'WARN' }).Count }

function Test-IsAdmin {
    $p = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-Sa7Paths([string]$Root) {
    $r = (Resolve-Path $Root).Path.TrimEnd('\')
    return [pscustomobject]@{
        Root      = $r
        RootFwd   = $r.Replace('\', '/')
        Backend   = Join-Path $r 'backend'
        Frontend  = Join-Path $r 'frontend'
        Data      = Join-Path $r 'data'
        Logs      = Join-Path $r 'logs'
        Nginx     = Join-Path $r 'nginx'
        NginxExe  = Join-Path $r 'nginx\nginx.exe'
        NginxConf = Join-Path $r 'nginx\conf'
        Services  = Join-Path $r 'services'
        Releases  = Join-Path $r 'releases'
        Tools     = Join-Path $r 'tools'
        EnvFile   = Join-Path $r '.env'
    }
}

# Runs a program, shows its output (also in the transcript), returns the exit code.
# stderr lines are shown as text: in PowerShell 5.1 they would otherwise stop the script.
function Invoke-Native([string]$Exe, [string[]]$Arguments, [string]$WorkDir = '') {
    $r = Invoke-NativeCapture $Exe $Arguments $WorkDir
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    return $r.Code
}

# Same, but returns @{ Code; Lines } without showing anything.
function Invoke-NativeCapture([string]$Exe, [string[]]$Arguments, [string]$WorkDir = '') {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $here = Get-Location
    try {
        if ($WorkDir) { Set-Location $WorkDir }
        $lines = @(& $Exe @Arguments 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) { $_.Exception.Message } else { "$_" }
        } | Where-Object { $_ -notmatch 'ExperimentalWarning|trace-warnings' })
        return [pscustomobject]@{ Code = $LASTEXITCODE; Lines = $lines }
    } finally {
        Set-Location $here
        $ErrorActionPreference = $old
    }
}

# The value after "key:" in a line of a Node tool's output (backup.js prints "version:  1").
function Get-OutputValue($Lines, [string]$Key) {
    foreach ($l in $Lines) {
        if ($l -match ('^' + [regex]::Escape($Key) + ':\s*(.+)$')) { return $Matches[1].Trim() }
    }
    return $null
}

# Reads one key of .env without printing anything. For non-secret values only (ports, paths).
function Get-DotEnvValue([string]$EnvFile, [string]$Key) {
    if (-not (Test-Path $EnvFile)) { return $null }
    foreach ($raw in [IO.File]::ReadAllLines($EnvFile)) {
        $line = $raw.Trim()
        if ($line.StartsWith('#')) { continue }
        $i = $line.IndexOf('=')
        if ($i -gt 0 -and $line.Substring(0, $i).Trim() -eq $Key) { return $line.Substring($i + 1).Trim() }
    }
    return $null
}

function Get-PublicPort([string]$EnvFile) {
    $v = Get-DotEnvValue $EnvFile 'SA7_PUBLIC_PORT'
    if ($v -match '^\d+$') { return [int]$v }
    return 8088
}

function Get-BackendPort([string]$EnvFile) {
    $v = Get-DotEnvValue $EnvFile 'SA7_PORT'
    if ($v -match '^\d+$') { return [int]$v }
    return 8787
}

# HTTP status of a GET, 0 when nothing answers. Never throws.
function Get-HttpStatus([string]$Url, [int]$TimeoutSec = 5) {
    try {
        $req = [Net.HttpWebRequest]::Create($Url)
        $req.Timeout = $TimeoutSec * 1000
        $req.AllowAutoRedirect = $false
        $res = $req.GetResponse()
        $code = [int]$res.StatusCode
        $res.Close()
        return $code
    } catch [Net.WebException] {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        return 0
    } catch {
        return 0
    }
}

# Waits until GET <Url> answers with one of the codes. Returns the last status seen.
function Wait-HttpStatus([string]$Url, [int[]]$Codes, [int]$Seconds) {
    $last = 0
    for ($i = 0; $i -lt $Seconds; $i++) {
        $last = Get-HttpStatus $Url 3
        if ($Codes -contains $last) { return $last }
        Start-Sleep -Seconds 1
    }
    return $last
}

function Test-PortListening([int]$Port) {
    return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}

function Get-PortOwner([int]$Port) {
    $c = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $c) { return '' }
    $p = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
    if ($p) { return "$($p.ProcessName) (pid $($p.Id))" }
    return "pid $($c.OwningProcess)"
}

# nginx processes started from C:\Sa7Portal\nginx that do not belong to the Sa7Nginx service, for
# example the Phase 0 phone test (deploy\verify\phone-test.mjs) when its window was closed instead
# of Ctrl+C: its nginx keeps running in the background and holds port 8088.
function Get-LeftoverNginx([object]$P) {
    $svc = Get-Service -Name 'Sa7Nginx' -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -ne 'Stopped') { return @() }
    return @(Get-CimInstance Win32_Process -Filter "Name='nginx.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -and ($_.ExecutablePath -eq $P.NginxExe) })
}

# Stops them the way nginx asks (-s stop with their own conf file), then by force if needed.
# Returns $true when none is left.
function Stop-LeftoverNginx([object]$P) {
    $procs = Get-LeftoverNginx $P
    if (-not $procs.Count) { return $true }
    $confs = @()
    foreach ($pr in $procs) {
        Write-Host "  leftover: pid $($pr.ProcessId)  $($pr.CommandLine)"
        if ($pr.CommandLine -match '-c\s+"?([^"\s]+)"?') { $confs += $Matches[1] }
    }
    foreach ($c in ($confs | Select-Object -Unique)) {
        [void](Invoke-NativeCapture $P.NginxExe @('-p', ($P.RootFwd + '/nginx/'), '-c', $c, '-s', 'stop') $P.Nginx)
    }
    for ($i = 0; $i -lt 10 -and (Get-LeftoverNginx $P).Count; $i++) { Start-Sleep -Seconds 1 }
    foreach ($pr in (Get-LeftoverNginx $P)) { Stop-Process -Id $pr.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 1
    return ((Get-LeftoverNginx $P).Count -eq 0)
}

# ".\Administrator" -> its SID (S-1-5-21-...-500).
function Get-AccountSid([string]$Account) {
    $name = $Account
    if ($name.StartsWith('.\')) { $name = "$env:COMPUTERNAME\" + $name.Substring(2) }
    return (New-Object Security.Principal.NTAccount($name)).Translate([Security.Principal.SecurityIdentifier]).Value
}

# User rights through the Windows LSA API (what secpol.msc uses). Adding a right to one account
# leaves every other account and right as it is. secedit was tried first (T034 run 3) and the
# right did not show afterwards; the LSA calls work on the account directly and report errors.
# C# 5 only: Windows PowerShell 5.1 compiles Add-Type with the .NET Framework compiler.
$Sa7LsaSource = @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Sa7Lsa {
    [StructLayout(LayoutKind.Sequential)]
    struct LSA_UNICODE_STRING { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
    [StructLayout(LayoutKind.Sequential)]
    struct LSA_OBJECT_ATTRIBUTES { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public int Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }
    [DllImport("advapi32.dll")] static extern uint LsaOpenPolicy(IntPtr systemName, ref LSA_OBJECT_ATTRIBUTES attributes, uint access, out IntPtr policy);
    [DllImport("advapi32.dll")] static extern uint LsaAddAccountRights(IntPtr policy, byte[] sid, LSA_UNICODE_STRING[] rights, uint count);
    [DllImport("advapi32.dll")] static extern uint LsaEnumerateAccountRights(IntPtr policy, byte[] sid, out IntPtr rights, out uint count);
    [DllImport("advapi32.dll")] static extern uint LsaFreeMemory(IntPtr buffer);
    [DllImport("advapi32.dll")] static extern uint LsaClose(IntPtr policy);
    [DllImport("advapi32.dll")] static extern int LsaNtStatusToWinError(uint status);
    const uint POLICY_ALL_ACCESS = 0x000F0FFF;
    const uint STATUS_OBJECT_NAME_NOT_FOUND = 0xC0000034;

    static IntPtr Open() {
        LSA_OBJECT_ATTRIBUTES oa = new LSA_OBJECT_ATTRIBUTES();
        oa.Length = Marshal.SizeOf(typeof(LSA_OBJECT_ATTRIBUTES));
        IntPtr h;
        uint st = LsaOpenPolicy(IntPtr.Zero, ref oa, POLICY_ALL_ACCESS, out h);
        if (st != 0) throw new System.ComponentModel.Win32Exception(LsaNtStatusToWinError(st));
        return h;
    }

    public static string[] List(byte[] sid) {
        IntPtr h = Open();
        try {
            IntPtr buf; uint n;
            uint st = LsaEnumerateAccountRights(h, sid, out buf, out n);
            if (st == STATUS_OBJECT_NAME_NOT_FOUND) return new string[0];
            if (st != 0) throw new System.ComponentModel.Win32Exception(LsaNtStatusToWinError(st));
            try {
                List<string> list = new List<string>();
                int size = Marshal.SizeOf(typeof(LSA_UNICODE_STRING));
                for (int i = 0; i < n; i++) {
                    LSA_UNICODE_STRING u = (LSA_UNICODE_STRING)Marshal.PtrToStructure(new IntPtr(buf.ToInt64() + i * size), typeof(LSA_UNICODE_STRING));
                    list.Add(Marshal.PtrToStringUni(u.Buffer, u.Length / 2));
                }
                return list.ToArray();
            } finally { LsaFreeMemory(buf); }
        } finally { LsaClose(h); }
    }

    public static void Add(byte[] sid, string right) {
        IntPtr h = Open();
        try {
            LSA_UNICODE_STRING u = new LSA_UNICODE_STRING();
            u.Buffer = Marshal.StringToHGlobalUni(right);
            u.Length = (ushort)(right.Length * 2);
            u.MaximumLength = (ushort)((right.Length + 1) * 2);
            try {
                uint st = LsaAddAccountRights(h, sid, new LSA_UNICODE_STRING[] { u }, 1);
                if (st != 0) throw new System.ComponentModel.Win32Exception(LsaNtStatusToWinError(st));
            } finally { Marshal.FreeHGlobal(u.Buffer); }
        } finally { LsaClose(h); }
    }
}
"@

function Get-SidBytes([string]$Sid) {
    $o = New-Object Security.Principal.SecurityIdentifier($Sid)
    $b = New-Object byte[] $o.BinaryLength
    $o.GetBinaryForm($b, 0)
    return ,$b
}

# Rights given to the account itself (not through a group), e.g. SeServiceLogonRight.
function Get-AccountRights([string]$Account) {
    if (-not ('Sa7Lsa' -as [type])) { Add-Type -TypeDefinition $Sa7LsaSource -Language CSharp }
    return @([Sa7Lsa]::List((Get-SidBytes (Get-AccountSid $Account))))
}

# Gives the Windows account the "Log on as a service" right (WinSW's own "y" answer did not do it
# on SAH-D: T034, error 1069 / event 7041). Returns 'present' or 'granted'; throws when it cannot.
function Grant-ServiceLogonRight([string]$Account) {
    if (-not ('Sa7Lsa' -as [type])) { Add-Type -TypeDefinition $Sa7LsaSource -Language CSharp }
    $sid = Get-AccountSid $Account
    $rights = @([Sa7Lsa]::List((Get-SidBytes $sid)))
    if ($rights -contains 'SeDenyServiceLogonRight') { throw "$Account is in 'Deny log on as a service' (secpol.msc); remove it there first" }
    if ($rights -contains 'SeServiceLogonRight') { return 'present' }
    [Sa7Lsa]::Add((Get-SidBytes $sid), 'SeServiceLogonRight')
    if (@([Sa7Lsa]::List((Get-SidBytes $sid))) -notcontains 'SeServiceLogonRight') { throw 'the right did not stay after LsaAddAccountRights' }
    return 'granted'
}

function Get-ServiceInfo([string]$Id) {
    return Get-CimInstance Win32_Service -Filter "Name='$Id'" -ErrorAction SilentlyContinue
}

# Stops a WinSW service and waits. Returns $true when it is stopped (or does not exist).
# Windows may start it again by itself afterwards (see Stop-Sa7ServiceHeld): use that one when
# files or the database change while the service is down.
function Stop-Sa7Service([string]$Id, [int]$Seconds = 60) {
    $s = Get-Service -Name $Id -ErrorAction SilentlyContinue
    if (-not $s) { return $true }
    if ($s.Status -ne 'Stopped') {
        Stop-Service -Name $Id -ErrorAction SilentlyContinue
        for ($i = 0; $i -lt $Seconds; $i++) {
            $s.Refresh()
            if ($s.Status -eq 'Stopped') { break }
            Start-Sleep -Seconds 1
        }
    }
    $s.Refresh()
    return ($s.Status -eq 'Stopped')
}

# Stops a WinSW service, waits, and KEEPS it stopped until Start-Sa7Service: its start type is
# Disabled meanwhile. Returns $true when it is stopped (or does not exist).
# Why (SAH-D 2026-12-06, research.md): WinSW 2.12.0 can fail inside its own stop, when the program
# it wraps exits at once ("Failed to stop service ... The handle is invalid" in <Id>.wrapper.log).
# Its process then ends without reporting a stop; Windows takes that for a crash and applies
# <onfailure action="restart">: the service comes back by itself 5 to 60 seconds later, in the
# middle of a deploy or a rollback. A disabled service cannot be started, by Windows either.
function Stop-Sa7ServiceHeld([string]$Id, [int]$Seconds = 60) {
    $s = Get-Service -Name $Id -ErrorAction SilentlyContinue
    if (-not $s) { return $true }
    if (-not (Stop-Sa7Service $Id $Seconds)) { return $false }
    Set-Service -Name $Id -StartupType Disabled
    # A restart that slipped in before the line above: stop it again, it cannot come back now.
    Start-Sleep -Milliseconds 500
    $s.Refresh()
    if ($s.Status -ne 'Stopped') { return (Stop-Sa7Service $Id $Seconds) }
    return $true
}

# Start type back to Automatic when Stop-Sa7ServiceHeld left it Disabled. Never throws.
function Restore-Sa7ServiceStart([string]$Id) {
    $c = Get-ServiceInfo $Id
    if (-not $c -or $c.StartMode -ne 'Disabled') { return }
    try {
        Set-Service -Name $Id -StartupType Automatic -ErrorAction Stop
    } catch {
        Add-Check 'WARN' "$Id start type" "still Disabled ($($_.Exception.Message)): set it to Automatic in services.msc"
    }
}

# $true when WinSW wrote "Failed to stop service" for this service since $Since (see Stop-Sa7ServiceHeld).
function Test-WinSwStopFault([object]$P, [string]$Id, [datetime]$Since) {
    $f = Join-Path $P.Logs "services\$Id.wrapper.log"
    if (-not (Test-Path $f)) { return $false }
    try {
        foreach ($l in @(Get-Content -Path $f -Tail 40 -ErrorAction Stop)) {
            if ($l -match '^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d),\d+ ERROR - Failed to stop service') {
                $t = [datetime]::ParseExact($Matches[1], 'yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
                if ($t -ge $Since.AddSeconds(-2)) { return $true }
            }
        }
    } catch {
        return $false
    }
    return $false
}

# After Stop-Sa7ServiceHeld 'Sa7Backend': '' when the backend is really down, otherwise what is
# still up (the service again, or a process that holds its port). Waits a few seconds for the port.
function Wait-BackendDown([int]$Port, [int]$Seconds = 5) {
    $why = ''
    for ($i = 0; $i -le $Seconds; $i++) {
        $why = ''
        $s = Get-Service -Name 'Sa7Backend' -ErrorAction SilentlyContinue
        if ($s -and $s.Status -ne 'Stopped') { $why = "the service is $($s.Status) again" }
        elseif (Test-PortListening $Port) { $why = "port $Port is still held by $(Get-PortOwner $Port)" }
        if (-not $why) { return '' }
        if ($i -lt $Seconds) { Start-Sleep -Seconds 1 }
    }
    return $why
}

# The build id that the backend on 127.0.0.1:<Port> gives in X-Sa7-Build (GET /api/health):
# 7 hex digits, or 'dev'. '' when nothing answers with 200 or the header is missing. Never throws.
function Get-BackendBuild([int]$Port) {
    try {
        $req = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/api/health")
        $req.Timeout = 5000
        $req.AllowAutoRedirect = $false
        $req.KeepAlive = $false
        $res = $req.GetResponse()
        $b = $res.Headers['X-Sa7-Build']
        $res.Close()
        if ($b) { return "$b" }
        return ''
    } catch {
        return ''
    }
}

function Start-Sa7Service([string]$Id) {
    Restore-Sa7ServiceStart $Id
    try {
        Start-Service -Name $Id -ErrorAction Stop
        return $true
    } catch {
        # The outer message only says "Cannot start service"; the reason is in the inner ones.
        $msgs = @()
        $e = $_.Exception
        while ($e) { $msgs += $e.Message; $e = $e.InnerException }
        $why = ($msgs | Select-Object -Skip 1 | Where-Object { $_ }) -join ' / '
        if (-not $why) { $why = $msgs[0] }
        Add-Check 'FAIL' "Start $Id" "$why (details: deploy\verify\service-diagnose.ps1)"
        return $false
    }
}

# nginx -s reload / -t with the same prefix and file as the Sa7Nginx service.
function Invoke-Nginx([object]$P, [string[]]$Extra) {
    $args2 = @('-p', ($P.RootFwd + '/nginx/'), '-c', 'conf/nginx.conf') + $Extra
    return Invoke-NativeCapture $P.NginxExe $args2 $P.Nginx
}

function Get-GitShortHash([string]$Root) {
    $r = Invoke-NativeCapture 'git' @('-C', $Root, 'rev-parse', 'HEAD')
    if ($r.Code -eq 0 -and $r.Lines.Count -gt 0 -and $r.Lines[0] -match '^[0-9a-f]{40}$') { return $r.Lines[0] }
    return $null
}

# sha256 of package-lock.json, to skip "npm ci" when the packages did not change.
function Get-LockHash([string]$Dir) {
    $f = Join-Path $Dir 'package-lock.json'
    if (-not (Test-Path $f)) { return '' }
    return (Get-FileHash -Path $f -Algorithm SHA256).Hash.ToLower()
}

# npm ci only when node_modules is missing or package-lock.json changed since the last good one.
function Install-NpmPackages([string]$Dir) {
    $stamp = Join-Path $Dir 'node_modules\.sa7-lock-hash'
    $want = Get-LockHash $Dir
    if ((Test-Path $stamp) -and ([IO.File]::ReadAllText($stamp).Trim() -eq $want)) {
        Write-Host "  packages unchanged ($(Split-Path -Leaf $Dir)), npm ci skipped"
        return 0
    }
    $code = Invoke-Native 'npm' @('ci', '--no-audit', '--no-fund') $Dir
    if ($code -eq 0) { [IO.File]::WriteAllText($stamp, $want) }
    return $code
}

function Write-Utf8NoBom([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding $false))
}

function Write-Result([string]$Name, [string]$Log) {
    $f = Get-FailCount
    $w = Get-WarnCount
    Write-Host ''
    if ($f -eq 0) { Write-Host "RESULT ${Name}: OK ($w warnings)" -ForegroundColor Green }
    else { Write-Host "RESULT ${Name}: FAILED ($f failed, $w warnings)" -ForegroundColor Red }
    if ($Log) { Write-Host "Saved to $Log" }
}
