<#
.SYNOPSIS
  Sa7 Portal - what fills drive C: of the server? A read-only survey (sizes only).

.DESCRIPTION
  Walks the whole drive once and writes a text report: the disks, the heavy folders as a tree, the
  largest files, the usual Windows leftovers (Temp, update downloads, Windows.old, crash dumps, the
  recycle bin, WinSxS, pagefile/hiberfil), log folders, cache/temp/transcode folders, installers and
  archives left on the drive, backups and dumps, the folders of every user, and the folders of the
  portal, Jellyfin, the live TV output, IIS and Oracle.

  READ-ONLY. It deletes nothing, moves nothing, cleans nothing, stops or restarts no service and
  changes no setting. The only thing it writes is its own report:
      C:\Sa7Portal\logs\disk-audit.txt
  It opens no file for reading except two settings files of Jellyfin (system.xml, encoding.xml), from
  which only the lines with the cache, metadata and transcoding paths are shown.

  Sizes are the lengths of the files. Windows stores some files once under several names (WinSxS),
  so the total of the lengths can be higher than what the disk reports as used. Folders that even
  an administrator may not open (System Volume Information) are listed under "could not be read".

  Run it in a PowerShell window opened as Administrator; without that, many system folders cannot
  be read and their sizes are missing. On a busy drive it takes a few minutes.

.PARAMETER Root
  The portal folder (default C:\Sa7Portal). The report goes to its logs folder.

.PARAMETER Path
  What to walk (default C:\). Another drive or a single folder can be given.

.PARAMETER OutFile
  Where the report is written. Empty (the default): <Root>\logs\disk-audit.txt, or next to this
  script when that folder does not exist.

.PARAMETER UsersDir
  The folder that holds the users' folders. Empty (the default): \Users on the drive being walked.

.PARAMETER JellyfinData
  Jellyfin's data folder. Empty (the default): \ProgramData\Jellyfin\Server on the drive being walked.

.PARAMETER TreeMinGB
  A folder is shown in the tree when it holds at least this much (default 0.25 GB).

.PARAMETER TreeDepth
  How deep the tree goes (default 8 levels).

.PARAMETER BigFileMB
  Files of at least this size are remembered one by one (default 10 MB).

.PARAMETER FolderMinMB
  Folders named like logs, temp, cache or backups are listed from this size (default 20 MB).

.PARAMETER SkipSystem
  Leaves out the questions asked to Windows itself (disks, shadow copies, services, scheduled
  tasks). For a second drive or a single folder.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\disk-audit.ps1
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [string]$Path = 'C:\',
    [string]$OutFile = '',
    [string]$UsersDir = '',
    [string]$JellyfinData = '',
    [ValidateRange(0.000001, 100)][double]$TreeMinGB = 0.25,
    [ValidateRange(1, 20)][int]$TreeDepth = 8,
    [ValidateRange(0.001, 10000)][double]$BigFileMB = 10,
    [ValidateRange(0.001, 10000)][double]$FolderMinMB = 20,
    [switch]$SkipSystem
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

# Dates and numbers are written the same way whatever the language of Windows is.
$inv = [Globalization.CultureInfo]::InvariantCulture
$out = New-Object 'System.Collections.Generic.List[string]'

function Say([string]$Text = '') {
    $out.Add($Text)
    Write-Host $Text
}

function Section([string]$Title, [scriptblock]$Body) {
    Say ''
    Say ('==== ' + $Title)
    try { & $Body } catch { Say ('  (this part failed: ' + $_.Exception.Message + ')') }
}

function Fmt-GB([long]$Bytes) { return ($Bytes / 1GB).ToString('N2', $inv).PadLeft(9) }
function Fmt-MB([long]$Bytes) { return ($Bytes / 1MB).ToString('N0', $inv).PadLeft(9) }
function Fmt-Num([long]$Value) { return $Value.ToString('N0', $inv).PadLeft(10) }
function Fmt-Day([long]$Ticks) {
    if ($Ticks -le 0) { return '----------' }
    return (New-Object System.DateTime -ArgumentList $Ticks).ToString('yyyy-MM-dd', $inv)
}

# ---------------------------------------------------------------------------------------------
# Where and what
# ---------------------------------------------------------------------------------------------
$scanRoot = $Path.Trim()
if ($scanRoot.Length -eq 2 -and $scanRoot.EndsWith(':')) { $scanRoot = $scanRoot + '\' }
if ($scanRoot.Length -gt 3) { $scanRoot = $scanRoot.TrimEnd('\') }
if (-not [IO.Directory]::Exists($scanRoot)) {
    Write-Host "Not found: $scanRoot" -ForegroundColor Red
    exit 2
}
$wholeDrive = ($scanRoot.Length -le 3)
$dr = $scanRoot.Substring(0, 2)
$win = $dr + '\Windows'
if (-not $UsersDir) { $UsersDir = $dr + '\Users' }
if (-not $JellyfinData) { $JellyfinData = $dr + '\ProgramData\Jellyfin\Server' }
$UsersDir = $UsersDir.TrimEnd('\')
$JellyfinData = $JellyfinData.TrimEnd('\')

if (-not $OutFile) {
    $logs = Join-Path $Root 'logs'
    if ([IO.Directory]::Exists($logs)) { $OutFile = Join-Path $logs 'disk-audit.txt' }
    else { $OutFile = Join-Path $PSScriptRoot 'disk-audit.txt' }
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$isAdmin = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$started = [DateTime]::Now

Say 'Sa7 Portal - disk survey (read-only: nothing is deleted, moved, cleaned, stopped or changed)'
Say ('Computer : ' + [Environment]::MachineName)
Say ('Started  : ' + $started.ToString('yyyy-MM-dd HH:mm', $inv))
Say ('Walking  : ' + $scanRoot)
Say ('Admin    : ' + $isAdmin)
if (-not $isAdmin) {
    Say 'WARNING  : not running as Administrator. System folders will be missing from the sizes.'
    Say '           Close this, open PowerShell with "Run as administrator" and run it again.'
}

$usedOnDrive = [long]-1
if (-not $SkipSystem) {
    Section 'Windows and addresses' {
        $os = Get-CimInstance Win32_OperatingSystem
        Say ('  ' + $os.Caption + ' build ' + $os.BuildNumber + ', up since ' + $os.LastBootUpTime.ToString('yyyy-MM-dd HH:mm', $inv))
        $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
            ForEach-Object { $_.IPAddress })
        Say ('  IPv4: ' + ($ips -join ', '))
    }
    Section 'Disks (GB)' {
        Say '  Drive  Label                    Total       Used       Free   Free %'
        foreach ($d in @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Sort-Object DeviceID)) {
            $size = [long]$d.Size
            $free = [long]$d.FreeSpace
            $pct = 0
            if ($size -gt 0) { $pct = [math]::Round(100.0 * $free / $size, 1) }
            Say ('  {0,-6} {1,-20} {2}  {3}  {4}  {5,6}' -f $d.DeviceID, $d.VolumeName, (Fmt-GB $size), (Fmt-GB ($size - $free)), (Fmt-GB $free), $pct.ToString($inv))
        }
    }
    try {
        $own = Get-CimInstance Win32_LogicalDisk -Filter ("DeviceID='" + $dr + "'")
        if ($own) { $usedOnDrive = [long]$own.Size - [long]$own.FreeSpace }
    } catch { }
}

# ---------------------------------------------------------------------------------------------
# One walk over the drive. Links and junctions are not followed (they point at folders that are
# counted where they really are). Nothing is opened: names, sizes and dates only.
# ---------------------------------------------------------------------------------------------
$dirPath   = New-Object 'System.Collections.Generic.List[string]'
$dirParent = New-Object 'System.Collections.Generic.List[int]'
$dirOwn    = New-Object 'System.Collections.Generic.List[long]'
$dirCount  = New-Object 'System.Collections.Generic.List[long]'
$dirNewest = New-Object 'System.Collections.Generic.List[long]'
$bigPath   = New-Object 'System.Collections.Generic.List[string]'
$bigSize   = New-Object 'System.Collections.Generic.List[long]'
$bigTicks  = New-Object 'System.Collections.Generic.List[long]'
$unread    = New-Object 'System.Collections.Generic.List[string]'
$stack     = New-Object 'System.Collections.Generic.Stack[int]'
$extSize = @{}
$extCount = @{}
$links = 0
$files = [long]0
$bigMin = [long]($BigFileMB * 1MB)
$folderMin = [long]($FolderMinMB * 1MB)
$bigText = $BigFileMB.ToString($inv)
$folderText = $FolderMinMB.ToString($inv)

$dirPath.Add($scanRoot); $dirParent.Add(-1); $dirOwn.Add(0); $dirCount.Add(0); $dirNewest.Add(0)
$stack.Push(0)
$watch = [Diagnostics.Stopwatch]::StartNew()
Write-Host ''
Write-Host 'Walking the drive. This takes a few minutes; nothing is being changed.' -ForegroundColor Cyan

while ($stack.Count -gt 0) {
    $i = $stack.Pop()
    $own = [long]0
    $cnt = [long]0
    $new = [long]0
    try {
        $di = New-Object System.IO.DirectoryInfo -ArgumentList $dirPath[$i]
        foreach ($e in $di.EnumerateFileSystemInfos()) {
            $a = [int]$e.Attributes
            if (($a -band 1024) -ne 0) { $links++; continue }
            if (($a -band 16) -ne 0) {
                $dirPath.Add($e.FullName); $dirParent.Add($i); $dirOwn.Add(0); $dirCount.Add(0); $dirNewest.Add(0)
                $stack.Push($dirPath.Count - 1)
                continue
            }
            $len = [long]$e.Length
            $t = $e.LastWriteTime.Ticks
            $own += $len
            $cnt++
            if ($t -gt $new) { $new = $t }
            $x = $e.Extension
            if ($x.Length -eq 0) { $x = '(none)' } elseif ($x.Length -gt 12) { $x = '(long)' } else { $x = $x.ToLowerInvariant() }
            $extSize[$x] = [long]$extSize[$x] + $len
            $extCount[$x] = [long]$extCount[$x] + 1
            if ($len -ge $bigMin) { $bigPath.Add($e.FullName); $bigSize.Add($len); $bigTicks.Add($t) }
            $files++
            if (($files % 100000) -eq 0) {
                Write-Host ('  {0} files, {1} folders, {2} s' -f $files.ToString('N0', $inv), $dirPath.Count.ToString('N0', $inv), [int]$watch.Elapsed.TotalSeconds)
            }
        }
    } catch {
        $unread.Add($dirPath[$i] + '   [' + $_.Exception.GetType().Name + ']')
    }
    $dirOwn[$i] = $own
    $dirCount[$i] = $cnt
    $dirNewest[$i] = $new
}
$watch.Stop()

# Totals: a folder is always listed after its parent, so going backwards adds each one to its parent.
$n = $dirPath.Count
$tot = New-Object 'long[]' $n
$totCount = New-Object 'long[]' $n
$totNew = New-Object 'long[]' $n
for ($i = 0; $i -lt $n; $i++) { $tot[$i] = $dirOwn[$i]; $totCount[$i] = $dirCount[$i]; $totNew[$i] = $dirNewest[$i] }
for ($i = $n - 1; $i -gt 0; $i--) {
    $q = $dirParent[$i]
    $tot[$q] = $tot[$q] + $tot[$i]
    $totCount[$q] = $totCount[$q] + $totCount[$i]
    if ($totNew[$i] -gt $totNew[$q]) { $totNew[$q] = $totNew[$i] }
}

$idx = New-Object System.Collections.Hashtable -ArgumentList ([StringComparer]::OrdinalIgnoreCase)
$kids = @{}
for ($i = 0; $i -lt $n; $i++) {
    $idx[$dirPath[$i]] = $i
    if ($i -gt 0) {
        $q = $dirParent[$i]
        if (-not $kids.ContainsKey($q)) { $kids[$q] = New-Object 'System.Collections.Generic.List[int]' }
        $kids[$q].Add($i)
    }
}

$bigRows = New-Object System.Collections.ArrayList
for ($i = 0; $i -lt $bigPath.Count; $i++) {
    [void]$bigRows.Add([pscustomobject]@{ Size = $bigSize[$i]; Ticks = $bigTicks[$i]; Path = $bigPath[$i] })
}
$bigRows = @($bigRows | Sort-Object -Property Size -Descending)

$dirHead = ' Total GB  Direct GB       Files  Newest      Folder'
function Row-Dir([int]$Index, [string]$Indent = '') {
    return ('{0}  {1}  {2}  {3}  {4}{5}' -f (Fmt-GB $tot[$Index]), (Fmt-GB $dirOwn[$Index]), (Fmt-Num $totCount[$Index]), (Fmt-Day $totNew[$Index]), $Indent, $dirPath[$Index])
}
function Row-File($Item) {
    return ('{0}  {1}  {2}' -f (Fmt-MB $Item.Size), (Fmt-Day $Item.Ticks), $Item.Path)
}
function Sort-BySize($Indices) {
    return @($Indices | Sort-Object -Property @{ Expression = { $tot[$_] }; Descending = $true })
}
function Find-Dir([string]$Full) {
    if ($idx.ContainsKey($Full)) { return [int]$idx[$Full] }
    return -1
}

# One line for a folder that may or may not be there.
function Show-Known([string]$Full) {
    $k = Find-Dir $Full
    if ($k -lt 0) { Say ('        -          -           -  ----------  ' + $Full + '   (not there, or not readable)') }
    else { Say (Row-Dir $k) }
}

# The folders inside a folder, largest first.
function Show-Children([string]$Full, [long]$MinBytes = 1MB, [int]$Max = 40) {
    $k = Find-Dir $Full
    if ($k -lt 0) { Say ('  ' + $Full + ': not there'); return }
    Say ''
    Say (Row-Dir $k)
    if (-not $kids.ContainsKey($k)) { return }
    $shown = 0
    $rest = 0
    foreach ($c in (Sort-BySize $kids[$k])) {
        if ($tot[$c] -lt $MinBytes -or $shown -ge $Max) { $rest++; continue }
        Say (Row-Dir $c '  ')
        $shown++
    }
    if ($rest -gt 0) { Say ('                                                  (and {0} smaller folders)' -f $rest) }
}

function Show-Tree([int]$Index, [int]$Depth, [long]$MinBytes) {
    Say (Row-Dir $Index ('  ' * $Depth))
    if ($Depth -ge $TreeDepth) { return }
    if (-not $kids.ContainsKey($Index)) { return }
    foreach ($c in (Sort-BySize $kids[$Index])) {
        if ($tot[$c] -lt $MinBytes) { break }
        Show-Tree $c ($Depth + 1) $MinBytes
    }
}

function Show-Files([string]$Title, $Items, [int]$Max) {
    $list = @($Items)
    $sum = [long]0
    foreach ($r in $list) { $sum += [long]$r.Size }
    Say ''
    Say ('  -- {0}: {1} files of {2} MB or more, {3} GB together' -f $Title, $list.Count, $bigText, (Fmt-GB $sum).Trim())
    $k = 0
    foreach ($r in $list) {
        if ($k -ge $Max) { break }
        Say (Row-File $r)
        $k++
    }
    if ($list.Count -gt $Max) { Say ('            (and {0} more, smaller)' -f ($list.Count - $Max)) }
}

# ---------------------------------------------------------------------------------------------
# The report
# ---------------------------------------------------------------------------------------------
Section 'The walk' {
    Say ('  Files   : ' + $files.ToString('N0', $inv))
    Say ('  Folders : ' + $n.ToString('N0', $inv))
    Say ('  Lengths of all files together : ' + (Fmt-GB $tot[0]).Trim() + ' GB')
    if ($usedOnDrive -ge 0 -and $wholeDrive) {
        Say ('  Windows says used on ' + $dr + '       : ' + (Fmt-GB $usedOnDrive).Trim() + ' GB')
        Say ('  Difference (used minus lengths): ' + (Fmt-GB ($usedOnDrive - $tot[0])).Trim() + ' GB')
        Say '    above zero: folders that could not be read, shadow copies, file system overhead'
        Say '    below zero: files stored once under several names (WinSxS), compressed or sparse files'
    }
    Say ('  Links and junctions not followed: ' + $links)
    Say ('  Folders that could not be read  : ' + $unread.Count)
    Say ('  Time: ' + [int]$watch.Elapsed.TotalSeconds + ' s')
}

Section ('Folders directly in ' + $scanRoot) {
    Say $dirHead
    Show-Children $scanRoot 0 200
}

Section ('Files directly in ' + $scanRoot + ' (MB)') {
    $rootFiles = @((New-Object System.IO.DirectoryInfo -ArgumentList $scanRoot).GetFiles() | Sort-Object -Property Length -Descending)
    foreach ($f in $rootFiles) {
        if ($f.Length -lt 1MB) { continue }
        Say ('{0}  {1}  {2}   [{3}]' -f (Fmt-MB $f.Length), $f.LastWriteTime.ToString('yyyy-MM-dd', $inv), $f.FullName, $f.Attributes)
    }
}

Section ('Heavy folders as a tree (' + $TreeMinGB.ToString($inv) + ' GB or more, ' + $TreeDepth + ' levels)') {
    Say '  "Direct GB" is what the files lying directly in the folder take, without its sub-folders.'
    Say '  "Newest" is the date of the most recently written file anywhere below.'
    Say $dirHead
    Show-Tree 0 0 ([long]($TreeMinGB * 1GB))
}

Section 'The 40 folders with the most data lying directly in them' {
    $cand = New-Object 'System.Collections.Generic.List[int]'
    for ($i = 0; $i -lt $n; $i++) { if ($dirOwn[$i] -ge $folderMin) { $cand.Add($i) } }
    $top = @($cand | Sort-Object -Property @{ Expression = { $dirOwn[$_] }; Descending = $true } | Select-Object -First 40)
    Say $dirHead
    foreach ($c in $top) { Say (Row-Dir $c) }
}

Section 'The 40 largest files (MB)' {
    Say '       MB  Written     File'
    foreach ($r in @($bigRows | Select-Object -First 40)) { Say (Row-File $r) }
}

Section 'File types that take the most room' {
    Say '       GB       Files  Type'
    foreach ($p in @($extSize.GetEnumerator() | Sort-Object -Property Value -Descending | Select-Object -First 30)) {
        Say ('{0}  {1}  {2}' -f (Fmt-GB ([long]$p.Value)), (Fmt-Num ([long]$extCount[$p.Key])), $p.Key)
    }
}

if ((Find-Dir $win) -ge 0) {
    Section 'Windows leftovers (sizes only)' {
        $known = @(
            ($win + '\Temp'),
            ($win + '\SystemTemp'),
            ($win + '\SoftwareDistribution'),
            ($win + '\SoftwareDistribution\Download'),
            ($win + '\SoftwareDistribution\DeliveryOptimization'),
            ($win + '\ServiceProfiles\NetworkService\AppData\Local\Microsoft\Windows\DeliveryOptimization'),
            ($win + '\ServiceProfiles\LocalService\AppData\Local\Temp'),
            ($win + '\ServiceProfiles\NetworkService\AppData\Local\Temp'),
            ($win + '\System32\config\systemprofile'),
            ($win + '\SysWOW64\config\systemprofile'),
            ($win + '\Logs'),
            ($win + '\Logs\CBS'),
            ($win + '\System32\LogFiles'),
            ($win + '\System32\winevt\Logs'),
            ($win + '\Minidump'),
            ($win + '\LiveKernelReports'),
            ($win + '\Prefetch'),
            ($win + '\Downloaded Program Files'),
            ($win + '\Installer'),
            ($win + '\Installer\$PatchCache$'),
            ($win + '\WinSxS'),
            ($win + '\WinSxS\Temp'),
            ($win + '\WinSxS\Backup'),
            ($dr + '\Windows.old'),
            ($dr + '\$Windows.~BT'),
            ($dr + '\$Windows.~WS'),
            ($dr + '\$WinREAgent'),
            ($dr + '\$GetCurrent'),
            ($dr + '\$SysReset'),
            ($dr + '\ESD'),
            ($dr + '\MSOCache'),
            ($dr + '\PerfLogs'),
            ($dr + '\Config.Msi'),
            ($dr + '\Recovery'),
            ($dr + '\$Recycle.Bin'),
            ($dr + '\System Volume Information'),
            ($dr + '\ProgramData\Microsoft\Windows\WER'),
            ($dr + '\ProgramData\Microsoft\Windows Defender\Scans'),
            ($dr + '\ProgramData\Microsoft\Search\Data'),
            ($dr + '\ProgramData\Microsoft\Diagnosis'),
            ($dr + '\ProgramData\USOShared\Logs'),
            ($dr + '\ProgramData\Package Cache'),
            ($dr + '\inetpub\logs'),
            ($dr + '\inetpub\temp')
        )
        Say $dirHead
        foreach ($p in $known) { Show-Known $p }
        Say ''
        Say '  WinSxS: Windows stores many of these files once under several names, so the real size'
        Say '  on disk is smaller than the number above.'
    }
}

if ((Find-Dir $UsersDir) -ge 0) {
    Section 'The folders of every user (downloads, desktop, temp, caches)' {
        $users = Find-Dir $UsersDir
        if (-not $kids.ContainsKey($users)) { Say '  it is empty'; return }
        $parts = @(
            'Downloads', 'Desktop', 'Documents', 'Videos', 'Music', 'Pictures', 'OneDrive',
            'AppData\Local', 'AppData\Local\Temp', 'AppData\Local\CrashDumps', 'AppData\Local\npm-cache',
            'AppData\Local\jellyfin', 'AppData\Local\Microsoft\Windows\INetCache', 'AppData\Local\Microsoft\Windows\WER',
            'AppData\Local\Google', 'AppData\Local\Microsoft\Edge', 'AppData\Local\Packages',
            'AppData\Roaming', 'AppData\Roaming\npm', 'AppData\Roaming\npm-cache', 'AppData\Roaming\AnyDesk',
            'AppData\LocalLow', '.pm2', '.pm2\logs', '.npm', '.cache', '.node-gyp'
        )
        Say $dirHead
        foreach ($u in (Sort-BySize $kids[$users])) {
            Say ''
            Say (Row-Dir $u)
            foreach ($part in $parts) {
                $k = Find-Dir ($dirPath[$u] + '\' + $part)
                if ($k -ge 0 -and $tot[$k] -ge 1MB) { Say (Row-Dir $k '  ') }
            }
        }
    }
}

Section ('Folders named like logs, ' + $folderText + ' MB or more') {
    $rx = '^(logs?|logfiles|log_files|trace|traces|diag|audit)$'
    $hit = New-Object 'System.Collections.Generic.List[int]'
    for ($i = 1; $i -lt $n; $i++) {
        if ($tot[$i] -lt $folderMin) { continue }
        if ([IO.Path]::GetFileName($dirPath[$i]) -match $rx) { $hit.Add($i) }
    }
    Say $dirHead
    foreach ($c in (Sort-BySize $hit)) { Say (Row-Dir $c) }
}

Section ('Folders named like temp, cache or transcodes, ' + $folderText + ' MB or more') {
    $rx = '^(temp|tmp|\.tmp|cache|caches|\.cache|cached|transcodes?|transcoding-temp|transcoding|npm-cache|_cacache|package cache|crashdumps|dumps?|proxy_temp|client_body_temp|fastcgi_temp|scgi_temp|uwsgi_temp|hls|segments)$'
    $hit = New-Object 'System.Collections.Generic.List[int]'
    for ($i = 1; $i -lt $n; $i++) {
        if ($tot[$i] -lt $folderMin) { continue }
        if ([IO.Path]::GetFileName($dirPath[$i]) -match $rx) { $hit.Add($i) }
    }
    Say $dirHead
    foreach ($c in (Sort-BySize $hit)) { Say (Row-Dir $c) }
}

Section ('Folders named like backups or old copies, ' + $folderText + ' MB or more') {
    $rx = '(backup|backups|\bbak\b|\bbkp\b|\bold\b|[-_ .]old$|^old[-_ .]|copy|archive|previous|\.prev$|\.orig$|releases)'
    $hit = New-Object 'System.Collections.Generic.List[int]'
    for ($i = 1; $i -lt $n; $i++) {
        if ($tot[$i] -lt $folderMin) { continue }
        if ($dirPath[$i].StartsWith($win + '\', [StringComparison]::OrdinalIgnoreCase)) { continue }
        if ([IO.Path]::GetFileName($dirPath[$i]) -match $rx) { $hit.Add($i) }
    }
    Say '  (folders under Windows are left out here)'
    Say $dirHead
    foreach ($c in (Sort-BySize $hit)) { Say (Row-Dir $c) }
}

Section ('Large files by kind (MB) - only files of ' + $bigText + ' MB or more are listed') {
    $rxSystem = '^[A-Za-z]:\\(Windows|Program Files|Program Files \(x86\))\\'
    $rxInst = '\.(exe|msi|msu|msp|zip|rar|7z|iso|img|cab|gz|tar|tgz|bz2|xz|wim|esd|vhd|vhdx|apk|nupkg)$'
    $rxDump = '\.(dmp|mdmp|hdmp|bak|bkp|old|sql|dump|trc|wfw|backup|orig|prev)$|backup'
    $rxLog = '\.(log|etl|evtx|out|err)$|\.log\.[0-9a-z_-]+$|\\(logs?|logfiles)\\'
    $rxMedia = '\.(mp4|mkv|avi|ts|mov|wmv|flv|mpg|mpeg|m4v|rmvb|webm|vob|mp3|m4a|flac|wav)$'
    $rxData = '\.(db|db-wal|sqlite|sqlite3|mdf|ldf|ndf|dbf|ora|ctl|ibd|edb|accdb|mdb)$'
    Say '       MB  Written     File'
    Show-Files 'Installers and archives outside Windows and Program Files' @($bigRows | Where-Object { $_.Path -match $rxInst -and $_.Path -notmatch $rxSystem }) 80
    Show-Files 'Backups, dumps and old copies' @($bigRows | Where-Object { $_.Path -match $rxDump -and $_.Path -notmatch '^[A-Za-z]:\\Windows\\WinSxS\\' }) 60
    Show-Files 'Log files' @($bigRows | Where-Object { $_.Path -match $rxLog }) 60
    Show-Files 'Video and audio files' @($bigRows | Where-Object { $_.Path -match $rxMedia }) 60
    Show-Files 'Database files (for information: these belong to running programs)' @($bigRows | Where-Object { $_.Path -match $rxData }) 40
}

Section 'The portal, Jellyfin, live TV, IIS and Oracle (for information: these are not to be deleted)' {
    $portal = $Root.TrimEnd('\')
    $jf = $JellyfinData
    Say $dirHead
    foreach ($p in @(
            $portal, ($portal + '\logs'), ($portal + '\data'), ($portal + '\data\backups'), ($portal + '\nginx'),
            ($portal + '\nginx\logs'), ($portal + '\nginx\temp'), ($portal + '\releases'), ($portal + '\cache'),
            $jf, ($jf + '\data'), ($jf + '\metadata'), ($jf + '\cache'),
            ($jf + '\log'), ($jf + '\transcodes'), ($jf + '\plugins'),
            ($dr + '\Program Files\Jellyfin'), ($dr + '\inetpub'), ($dr + '\inetpub\logs\LogFiles'),
            ($dr + '\app'), ($dr + '\oracle'), ($dr + '\oraclexe'))) {
        if ((Find-Dir $p) -ge 0) { Show-Children $p 1MB 30 }
    }
    $media = Find-Dir ($dr + '\media')
    if ($media -ge 0) {
        Show-Children $dirPath[$media] 1MB 30
        if ($kids.ContainsKey($media)) {
            foreach ($c in (Sort-BySize $kids[$media])) {
                if ($tot[$c] -ge 1MB) { Show-Children $dirPath[$c] 1MB 30 }
            }
        }
    }
}

Section 'Where Jellyfin is told to keep its cache, metadata and transcodes' {
    $found = $false
    foreach ($f in @('system.xml', 'encoding.xml')) {
        $full = $JellyfinData + '\config\' + $f
        if (-not [IO.File]::Exists($full)) { continue }
        $found = $true
        $lines = @(Select-String -LiteralPath $full -Pattern '<(CachePath|MetadataPath|TranscodingTempPath)>' -ErrorAction SilentlyContinue)
        if ($lines.Count -eq 0) { Say ('  ' + $f + ': no path set (the default folders are used)') }
        foreach ($l in $lines) { Say ('  ' + $f + ': ' + $l.Line.Trim()) }
    }
    if (-not $found) { Say ('  the settings files were not found under ' + $JellyfinData + '\config') }
}

if (-not $SkipSystem) {
    Section 'Shadow copies (restore points) kept on the disks' {
        $letters = @{}
        foreach ($v in @(Get-CimInstance Win32_Volume)) { if ($v.DeviceID) { $letters[$v.DeviceID] = $v.DriveLetter } }
        $stores = @(Get-CimInstance Win32_ShadowStorage)
        if ($stores.Count -eq 0) { Say '  none' }
        foreach ($s in $stores) {
            $of = '?'
            $on = '?'
            if ($s.Volume -and $s.Volume.DeviceID -and $letters.ContainsKey($s.Volume.DeviceID)) { $of = $letters[$s.Volume.DeviceID] }
            if ($s.DiffVolume -and $s.DiffVolume.DeviceID -and $letters.ContainsKey($s.DiffVolume.DeviceID)) { $on = $letters[$s.DiffVolume.DeviceID] }
            Say ('  copies of {0} kept on {1}: used {2} GB, set aside {3} GB, limit {4} GB' -f $of, $on, (Fmt-GB ([long]$s.UsedSpace)).Trim(), (Fmt-GB ([long]$s.AllocatedSpace)).Trim(), (Fmt-GB ([long]$s.MaxSpace)).Trim())
        }
        $copies = @(Get-CimInstance Win32_ShadowCopy)
        Say ('  number of shadow copies: ' + $copies.Count)
    }

    Section 'Paging file' {
        $pf = @(Get-CimInstance Win32_PageFileUsage)
        if ($pf.Count -eq 0) { Say '  none reported' }
        foreach ($p in $pf) {
            Say ('  {0}: {1} MB set aside, {2} MB in use now, peak {3} MB' -f $p.Name, $p.AllocatedBaseSize, $p.CurrentUsage, $p.PeakUsage)
        }
    }

    Section 'Services whose program is outside the Windows folder (for information)' {
        Say '  Name                              State     Start     Program'
        $svc = @(Get-CimInstance Win32_Service | Where-Object { $_.PathName -and ($_.PathName -notmatch '^"?[A-Za-z]:\\Windows\\') } | Sort-Object -Property Name)
        foreach ($s in $svc) {
            Say ('  {0,-33} {1,-9} {2,-9} {3}' -f $s.Name, $s.State, $s.StartMode, $s.PathName)
        }
    }

    Section 'Scheduled tasks that are not from Microsoft (for information)' {
        $tasks = @(Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\Microsoft\*' } | Sort-Object -Property TaskName)
        foreach ($t in $tasks) {
            $what = ''
            foreach ($a in @($t.Actions)) {
                $line = ('' + $a.Execute + ' ' + $a.Arguments).Trim()
                if ($line.Length -gt 200) { $line = $line.Substring(0, 200) + '...' }
                if ($what) { $what = $what + ' ; ' }
                $what = $what + $line
            }
            Say ('  {0,-40} {1,-9} {2}' -f $t.TaskName, $t.State, $what)
        }
    }
}

Section 'Folders that could not be read (their sizes are missing above)' {
    if ($unread.Count -eq 0) { Say '  none' }
    $k = 0
    foreach ($u in $unread) {
        if ($k -ge 80) { break }
        Say ('  ' + $u)
        $k++
    }
    if ($unread.Count -gt 80) { Say ('  (and {0} more)' -f ($unread.Count - 80)) }
}

Say ''
Say ('Finished : ' + [DateTime]::Now.ToString('yyyy-MM-dd HH:mm', $inv) + ' (' + [int]([DateTime]::Now - $started).TotalSeconds + ' s)')
Say 'RESULT disk-audit: done. Nothing was deleted, moved or changed.'

try {
    [IO.File]::WriteAllLines($OutFile, $out.ToArray(), (New-Object Text.UTF8Encoding -ArgumentList $true))
    Write-Host ''
    Write-Host "The report is in: $OutFile" -ForegroundColor Green
    Write-Host 'Send that file. Do not paste its text into PowerShell.' -ForegroundColor Green
} catch {
    Write-Host ''
    Write-Host "The report could not be written to ${OutFile}: $($_.Exception.Message)" -ForegroundColor Red
    Write-Host 'Run it again with -OutFile and a path on another drive, for example:' -ForegroundColor Yellow
    Write-Host '  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\disk-audit.ps1 -OutFile F:\disk-audit.txt' -ForegroundColor Yellow
    exit 1
}
