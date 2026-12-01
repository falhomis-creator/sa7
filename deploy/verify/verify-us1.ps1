<#
.SYNOPSIS
  Sa7 Portal - user story 1 on the server, before the two phones (task T058).

.DESCRIPTION
  Run after git pull, deploy.ps1 and the Phase 3 steps of quickstart.md (activate a section,
  jf-configure.mjs, the two VLC files in data\apps). Reads and plays; changes nothing.
    - services Sa7Backend and Sa7Nginx running, Jellyfin answering
    - through nginx, as a phone (deploy\verify\us1.mjs): the Phase 3 steps done; browsing and
      the Arabic search; the library's own files of each kind (MP4, MKV with DTS or AC-3, AVI,
      RMVB, HEVC, text subtitles, a song) asked for as an Android phone and as an iPhone, the
      route compared with the decision table, and each one fetched: the file (route a), the list
      and first segment from Jellyfin (route b, then the session ended), the link for VLC (route c)
    - with -Long: route b goes on after a pause of more than 90 seconds (about 2 minutes more)
  Then the phone sheet: links to those titles for checklist-us1.md, in logs\verify\us1-phones.txt.
  Output is saved to C:\Sa7Portal\logs\verify-us1.txt (details in logs\verify\us1.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us1.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-us1.ps1 -Long
#>
[CmdletBinding()]
param([string]$Root = 'C:\Sa7Portal', [switch]$Long)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'verify-us1.txt'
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
    Add-Check $(if ($jfUp) { 'PASS' } else { 'FAIL' }) 'Jellyfin answers' $(if ($jfUp) { '127.0.0.1:8096' } else { 'no answer: route b and the MP3 conversion need it' })

    $Port = Get-PublicPort $P.EnvFile
    $what = if ($Long) { 'about 3 minutes (with the long pause)' } else { 'under a minute' }
    Write-Step "Story 1 through nginx, as a phone ($what)"
    $nodeArgs = @((Join-Path $PSScriptRoot 'us1.mjs'), '--port', "$Port")
    if ($Long) { $nodeArgs += '--long' }
    $r = Invoke-NativeCapture 'node' $nodeArgs $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) 'Story 1 through nginx' "$warns warning(s); details above" }
    else { Add-Check 'FAIL' 'Story 1 through nginx' "$fails failed; details above" }

    $sheet = Join-Path $P.Logs 'verify\us1-phones.txt'
    if (Test-Path $sheet) {
        Add-Check 'INFO' 'Phone sheet' "$sheet - open it, then follow deploy\verify\checklist-us1.md on both phones"
    }
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-us1' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
