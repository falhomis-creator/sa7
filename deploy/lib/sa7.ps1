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

function Get-ServiceInfo([string]$Id) {
    return Get-CimInstance Win32_Service -Filter "Name='$Id'" -ErrorAction SilentlyContinue
}

# Stops a WinSW service and waits. Returns $true when it is stopped (or does not exist).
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

function Start-Sa7Service([string]$Id) {
    try {
        Start-Service -Name $Id -ErrorAction Stop
        return $true
    } catch {
        Add-Check 'FAIL' "Start $Id" $_.Exception.Message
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
