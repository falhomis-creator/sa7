<#
.SYNOPSIS
  Sa7 Portal - prerequisites installer for the Windows server (task T004).

.DESCRIPTION
  Checks and installs what the portal needs, from official sources only:
    - Node.js 26 LTS  (nodejs.org, SHA-256 verified against SHASUMS256.txt)
    - Git for Windows (github.com/git-for-windows, SHA-256 verified when published)
    - nginx mainline  (nginx.org) unpacked to <Root>\nginx  (not started)
    - WinSW 2.12.0    (github.com/winsw) saved as <Root>\tools\winsw.exe
  and creates the runtime folders under <Root>.

  It never deletes anything, never touches IIS, Jellyfin, Oracle or OSCastPro,
  and never starts a service. Safe to run more than once.

.PARAMETER CheckOnly
  Report what is present and what would be installed. Changes nothing.

.PARAMETER Root
  Install root. Default: C:\Sa7Portal

.PARAMETER ForceNode
  Allow replacing an existing Node.js of a different major version.

.PARAMETER SkipGit
  Do not install Git (use when code is copied manually).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\install-prereqs.ps1 -CheckOnly
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\install-prereqs.ps1
#>
[CmdletBinding()]
param(
    [switch]$CheckOnly,
    [string]$Root = 'C:\Sa7Portal',
    [switch]$ForceNode,
    [switch]$SkipGit,
    [int]$NodeMajor = 26,
    [string]$NginxVersion = '',
    [string]$WinSwTag = 'v2.12.0'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$script:Results = New-Object System.Collections.ArrayList
$TempDir = Join-Path $env:TEMP 'sa7-prereq'

function Add-Result {
    param([string]$Item, [string]$Status, [string]$Detail)
    [void]$script:Results.Add([pscustomobject]@{ Item = $Item; Status = $Status; Detail = $Detail })
    $color = 'Gray'
    if ($Status -eq 'OK' -or $Status -eq 'INSTALLED' -or $Status -eq 'CREATED') { $color = 'Green' }
    elseif ($Status -eq 'WOULD-INSTALL' -or $Status -eq 'WOULD-CREATE' -or $Status -eq 'SKIPPED' -or $Status -eq 'WARN') { $color = 'Yellow' }
    elseif ($Status -eq 'FAILED') { $color = 'Red' }
    Write-Host ('[{0,-13}] {1,-10} {2}' -f $Status, $Item, $Detail) -ForegroundColor $color
}

function Test-IsAdmin {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    $p = New-Object Security.Principal.WindowsPrincipal($id)
    return $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-Download {
    param([string]$Url, [string]$OutFile)
    if (-not (Test-Path $TempDir)) { New-Item -ItemType Directory -Path $TempDir -Force | Out-Null }
    Invoke-WebRequest -Uri $Url -OutFile $OutFile -UseBasicParsing
    if (-not (Test-Path $OutFile)) { throw "Download failed: $Url" }
    return $OutFile
}

function Get-Sha256 {
    param([string]$Path)
    return (Get-FileHash -Path $Path -Algorithm SHA256).Hash.ToLower()
}

function Get-NativeOutput {
    # Runs a native command through cmd so stderr text does not become a PowerShell error.
    param([string]$CommandLine)
    return (cmd /c "$CommandLine 2>&1" | Out-String).Trim()
}

# ---------------------------------------------------------------- header
Write-Host ''
Write-Host '=== Sa7 Portal prerequisites ===' -ForegroundColor Cyan
Write-Host ("Mode : {0}" -f $(if ($CheckOnly) { 'CHECK ONLY (no changes)' } else { 'INSTALL' }))
Write-Host ("Root : {0}" -f $Root)
Write-Host ''

if (-not $CheckOnly -and -not (Test-IsAdmin)) {
    Write-Host 'This script must run in an elevated PowerShell (Run as Administrator).' -ForegroundColor Red
    exit 2
}

# ---------------------------------------------------------------- system
try {
    $os = Get-CimInstance Win32_OperatingSystem
    $sysDrive = $env:SystemDrive
    $disk = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='{0}'" -f $sysDrive)
    $freeGb = [math]::Round($disk.FreeSpace / 1GB, 1)
    $status = 'OK'
    if ($freeGb -lt 10) { $status = 'WARN' }
    $caption = ($os.Caption -replace '[^\x20-\x7E]', '').Trim()
    Add-Result 'System' $status ("{0} | free on {1} {2} GB" -f $caption, $sysDrive, $freeGb)
} catch {
    Add-Result 'System' 'WARN' $_.Exception.Message
}

# ---------------------------------------------------------------- folders
$folders = @('', 'data', 'data\apps', 'cache', 'cache\img', 'logs', 'releases', 'tools')
foreach ($f in $folders) {
    $path = if ($f) { Join-Path $Root $f } else { $Root }
    try {
        if (Test-Path $path) {
            Add-Result 'Folder' 'OK' $path
        } elseif ($CheckOnly) {
            Add-Result 'Folder' 'WOULD-CREATE' $path
        } else {
            New-Item -ItemType Directory -Path $path -Force | Out-Null
            Add-Result 'Folder' 'CREATED' $path
        }
    } catch {
        Add-Result 'Folder' 'FAILED' ("{0} : {1}" -f $path, $_.Exception.Message)
    }
}

# ---------------------------------------------------------------- Node.js
try {
    $nodeExe = $null
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $nodeExe = $cmd.Source }
    elseif (Test-Path (Join-Path $env:ProgramFiles 'nodejs\node.exe')) { $nodeExe = Join-Path $env:ProgramFiles 'nodejs\node.exe' }

    $installedVer = $null
    if ($nodeExe) { $installedVer = (& $nodeExe -v).Trim() }   # e.g. v26.13.1

    $installedMajor = 0
    if ($installedVer -match '^v(\d+)\.') { $installedMajor = [int]$Matches[1] }

    if ($installedMajor -eq $NodeMajor) {
        Add-Result 'Node.js' 'OK' ("{0} at {1}" -f $installedVer, $nodeExe)
    } else {
        $base = "https://nodejs.org/dist/latest-v$NodeMajor.x"
        $sums = (Invoke-WebRequest -Uri "$base/SHASUMS256.txt" -UseBasicParsing).Content
        $line = ($sums -split "`n") | Where-Object { $_ -match 'node-v\d+\.\d+\.\d+-x64\.msi\s*$' } | Select-Object -First 1
        if (-not $line) { throw 'x64 MSI not found in SHASUMS256.txt' }
        $parts = ($line.Trim() -split '\s+')
        $expected = $parts[0].ToLower()
        $msiName = $parts[1]

        if ($installedVer -and -not $ForceNode) {
            Add-Result 'Node.js' 'SKIPPED' ("found {0}; need v{1}.x. Re-run with -ForceNode to replace it with {2}" -f $installedVer, $NodeMajor, $msiName)
        } elseif ($CheckOnly) {
            Add-Result 'Node.js' 'WOULD-INSTALL' ("{0} from nodejs.org" -f $msiName)
        } else {
            $msi = Get-Download "$base/$msiName" (Join-Path $TempDir $msiName)
            $actual = Get-Sha256 $msi
            if ($actual -ne $expected) { throw "SHA-256 mismatch for $msiName (expected $expected, got $actual)" }
            $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', ('"{0}"' -f $msi), '/qn', '/norestart') -Wait -PassThru
            if ($proc.ExitCode -ne 0 -and $proc.ExitCode -ne 3010) { throw "msiexec exit code $($proc.ExitCode)" }
            $nodeExe = Join-Path $env:ProgramFiles 'nodejs\node.exe'
            Add-Result 'Node.js' 'INSTALLED' ("{0} (sha256 verified) at {1}" -f $msiName, $nodeExe)
        }
    }
} catch {
    Add-Result 'Node.js' 'FAILED' $_.Exception.Message
}

# ---------------------------------------------------------------- Git
try {
    $gitCmd = Get-Command git -ErrorAction SilentlyContinue
    $gitExe = $null
    if ($gitCmd) { $gitExe = $gitCmd.Source }
    elseif (Test-Path (Join-Path $env:ProgramFiles 'Git\cmd\git.exe')) { $gitExe = Join-Path $env:ProgramFiles 'Git\cmd\git.exe' }

    if ($gitExe) {
        Add-Result 'Git' 'OK' ("{0} at {1}" -f (& $gitExe --version), $gitExe)
    } elseif ($SkipGit) {
        Add-Result 'Git' 'SKIPPED' 'not installed (-SkipGit)'
    } else {
        $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/git-for-windows/git/releases/latest' -UseBasicParsing
        $asset = $rel.assets | Where-Object { $_.name -match '^Git-[\d\.]+-64-bit\.exe$' } | Select-Object -First 1
        if (-not $asset) { throw 'Git 64-bit installer not found in the latest release' }
        if ($CheckOnly) {
            Add-Result 'Git' 'WOULD-INSTALL' ("{0} from github.com/git-for-windows" -f $asset.name)
        } else {
            $exe = Get-Download $asset.browser_download_url (Join-Path $TempDir $asset.name)
            $note = 'no published digest'
            if ($asset.digest -and ($asset.digest -match '^sha256:(.+)$')) {
                $expected = $Matches[1].ToLower()
                $actual = Get-Sha256 $exe
                if ($actual -ne $expected) { throw "SHA-256 mismatch for $($asset.name)" }
                $note = 'sha256 verified'
            }
            $proc = Start-Process -FilePath $exe -ArgumentList @('/VERYSILENT', '/NORESTART', '/NOCANCEL', '/SP-', '/SUPPRESSMSGBOXES') -Wait -PassThru
            if ($proc.ExitCode -ne 0) { throw "Git installer exit code $($proc.ExitCode)" }
            Add-Result 'Git' 'INSTALLED' ("{0} ({1})" -f $asset.name, $note)
        }
    }
} catch {
    Add-Result 'Git' 'FAILED' $_.Exception.Message
}

# ---------------------------------------------------------------- nginx
try {
    $nginxDir = Join-Path $Root 'nginx'
    $nginxExe = Join-Path $nginxDir 'nginx.exe'
    if (Test-Path $nginxExe) {
        $v = Get-NativeOutput ('"{0}" -v' -f $nginxExe)
        Add-Result 'nginx' 'OK' ("{0} at {1}" -f $v, $nginxExe)
    } elseif (Test-Path $nginxDir) {
        Add-Result 'nginx' 'FAILED' ("{0} exists but has no nginx.exe - check it by hand, nothing was changed" -f $nginxDir)
    } else {
        $ver = $NginxVersion
        if (-not $ver) {
            $page = (Invoke-WebRequest -Uri 'https://nginx.org/en/download.html' -UseBasicParsing).Content
            $found = [regex]::Matches($page, 'nginx-(\d+\.\d+\.\d+)\.zip') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
            if (-not $found) { throw 'no Windows zip found on nginx.org download page' }
            # mainline is the highest version number on the page
            $ver = ($found | Sort-Object { [version]$_ } -Descending | Select-Object -First 1)
        }
        $zipName = "nginx-$ver.zip"
        if ($CheckOnly) {
            Add-Result 'nginx' 'WOULD-INSTALL' ("{0} from nginx.org -> {1}" -f $zipName, $nginxDir)
        } else {
            $zip = Get-Download "https://nginx.org/download/$zipName" (Join-Path $TempDir $zipName)
            $hash = Get-Sha256 $zip
            $unpack = Join-Path $TempDir "nginx-unpack"
            if (Test-Path $unpack) { Remove-Item $unpack -Recurse -Force }
            Expand-Archive -Path $zip -DestinationPath $unpack -Force
            $inner = Join-Path $unpack "nginx-$ver"
            if (-not (Test-Path (Join-Path $inner 'nginx.exe'))) { throw 'nginx.exe not found inside the zip' }
            Move-Item -Path $inner -Destination $nginxDir
            Add-Result 'nginx' 'INSTALLED' ("{0} -> {1} (not started) sha256 {2}" -f $zipName, $nginxDir, $hash)
        }
    }
} catch {
    Add-Result 'nginx' 'FAILED' $_.Exception.Message
}

# ---------------------------------------------------------------- WinSW
try {
    $winswExe = Join-Path $Root 'tools\winsw.exe'
    if (Test-Path $winswExe) {
        Add-Result 'WinSW' 'OK' ("{0} sha256 {1}" -f $winswExe, (Get-Sha256 $winswExe))
    } else {
        $assetName = 'WinSW-x64.exe'
        $url = "https://github.com/winsw/winsw/releases/download/$WinSwTag/$assetName"
        $expected = $null
        $source = 'direct URL, asset list not confirmed'
        try {
            $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/winsw/winsw/releases/tags/$WinSwTag" -UseBasicParsing
            $asset = $rel.assets | Where-Object { $_.name -eq $assetName } | Select-Object -First 1
            if ($asset) {
                $url = $asset.browser_download_url
                $source = 'asset confirmed in release'
                if ($asset.digest -and ($asset.digest -match '^sha256:(.+)$')) { $expected = $Matches[1].ToLower() }
            }
        } catch { }
        if ($CheckOnly) {
            Add-Result 'WinSW' 'WOULD-INSTALL' ("{0} {1} from github.com/winsw ({2})" -f $assetName, $WinSwTag, $source)
        } else {
            $tmp = Get-Download $url (Join-Path $TempDir $assetName)
            $bytes = [IO.File]::ReadAllBytes($tmp)
            if ($bytes.Length -lt 100000 -or $bytes[0] -ne 0x4D -or $bytes[1] -ne 0x5A) { throw 'downloaded WinSW file is not a valid executable' }
            $actual = Get-Sha256 $tmp
            $note = "sha256 $actual"
            if ($expected) {
                if ($actual -ne $expected) { throw 'SHA-256 mismatch for WinSW' }
                $note = 'sha256 verified'
            }
            Copy-Item -Path $tmp -Destination $winswExe -Force
            Add-Result 'WinSW' 'INSTALLED' ("{0} {1} -> {2} ({3})" -f $assetName, $WinSwTag, $winswExe, $note)
        }
    }
} catch {
    Add-Result 'WinSW' 'FAILED' $_.Exception.Message
}

# ---------------------------------------------------------------- ports (information only)
try {
    foreach ($port in 80, 8088, 8096, 8787) {
        $c = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($c) {
            $pname = (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).ProcessName
            Add-Result 'Port' 'INFO' ("{0} in use by {1}" -f $port, $pname)
        } else {
            Add-Result 'Port' 'INFO' ("{0} free" -f $port)
        }
    }
} catch {
    Add-Result 'Port' 'WARN' $_.Exception.Message
}

# ---------------------------------------------------------------- summary
Write-Host ''
Write-Host '=== Summary ===' -ForegroundColor Cyan
$failed = @($script:Results | Where-Object { $_.Status -eq 'FAILED' })
$pending = @($script:Results | Where-Object { $_.Status -like 'WOULD-*' -or $_.Status -eq 'SKIPPED' })
Write-Host ("Failed : {0}" -f $failed.Count)
Write-Host ("Pending: {0}" -f $pending.Count)

if (-not $CheckOnly) {
    try {
        $logDir = Join-Path $Root 'logs'
        if (Test-Path $logDir) {
            $log = Join-Path $logDir ("install-prereqs-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
            $script:Results | Format-Table -AutoSize | Out-String -Width 250 | Set-Content -Path $log -Encoding UTF8
            Write-Host ("Log    : {0}" -f $log)
        }
    } catch { }
}

if ($failed.Count -gt 0) {
    Write-Host 'RESULT: FAILED - send the output above.' -ForegroundColor Red
    exit 1
}
if ($CheckOnly) {
    Write-Host 'RESULT: CHECK COMPLETE - nothing was changed.' -ForegroundColor Green
} elseif ($pending.Count -gt 0) {
    Write-Host 'RESULT: DONE WITH SKIPPED ITEMS - see above.' -ForegroundColor Yellow
} else {
    Write-Host 'RESULT: ALL PREREQUISITES READY.' -ForegroundColor Green
}
exit 0
