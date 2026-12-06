<#
.SYNOPSIS
  Sa7 Portal - go back to the version kept by the last deploy (task T032).

.DESCRIPTION
  deploy.ps1 keeps the version it replaces in releases\<time>\:
    backend-dist, frontend-dist   the previous build
    sa7.db                        the database just before the migration
    nginx-conf                    the nginx files in use before the deploy
    release.json                  builds and schema versions before and after
  This script puts them back together:
    1. Sa7Backend stops and is held stopped (start type Disabled until step 6)
    2. the current backend\dist and frontend\dist move to releases\<now>-replaced\ (nothing deleted)
    3. the kept builds are copied back (the release folder stays, so it can be used again)
    4. the database comes back ONLY when the deploy changed its schema (the old code cannot open a
       newer database), or with -RestoreDatabase. Otherwise the current database stays, so nothing
       written since the deploy (catalogue, settings, requests) is lost.
    5. the kept nginx files come back, nginx -t, and nginx -s reload
    6. Sa7Backend starts; wait for GET /api/health; the backend that answers must be the kept build
  Output is saved to C:\Sa7Portal\logs\rollback.txt.

.PARAMETER Release
  Name of the release folder (for example 20261201-140500). Default: the newest one.

.PARAMETER RestoreDatabase
  Also bring back the database copy even if the schema did not change (data since then is lost;
  the current database is kept in releases\<now>-replaced\).

.PARAMETER Auto
  Called by deploy.ps1 after a failed deploy: no question, no separate log.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\rollback.ps1
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [string]$Release = '',
    [switch]$RestoreDatabase,
    [switch]$Auto
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
$log = $null
$held = $false
if (-not $Auto) {
    New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
    $log = Join-Path $P.Logs 'rollback.txt'
    Start-Transcript -Path $log -Force | Out-Null
}

try {
    if (-not (Test-IsAdmin)) { throw 'Run PowerShell as Administrator.' }

    # ------------------------------------------------------------------ which release
    if ($Release) {
        if ($Release -notmatch '^\d{8}-\d{6}$') { throw "-Release must look like 20261201-140500" }
        $dir = Join-Path $P.Releases $Release
        if (-not (Test-Path (Join-Path $dir 'release.json'))) { throw "no release folder $dir" }
    } else {
        $dir = Get-ChildItem -Path $P.Releases -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^\d{8}-\d{6}$' -and (Test-Path (Join-Path $_.FullName 'release.json')) } |
            Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
        if (-not $dir) { throw "no release folder in $($P.Releases): nothing to go back to" }
    }
    $meta = [IO.File]::ReadAllText((Join-Path $dir 'release.json')) | ConvertFrom-Json
    $hasBackend = Test-Path (Join-Path $dir 'backend-dist')
    $hasFrontend = Test-Path (Join-Path $dir 'frontend-dist')
    $hasDb = Test-Path (Join-Path $dir 'sa7.db')
    $schemaChanged = ($null -ne $meta.schemaAfter) -and ($null -ne $meta.schemaBefore) -and ([int]$meta.schemaAfter -ne [int]$meta.schemaBefore)
    $dbBack = $hasDb -and ($schemaChanged -or $RestoreDatabase)
    if ($schemaChanged -and -not $hasDb) { throw 'the deploy changed the database but its copy is missing in the release folder' }

    Write-Step "Rollback to build $($meta.replacedBuild) (release $(Split-Path -Leaf $dir), replaced by $($meta.newBuild))"
    Write-Host "  backend    : $(if ($hasBackend) { 'from the release' } else { 'unchanged (the deploy stopped before replacing it)' })"
    Write-Host "  front end  : $(if ($hasFrontend) { 'from the release' } else { 'unchanged' })"
    Write-Host "  database   : $(if ($dbBack) { "from the release (version $($meta.schemaBefore)); changes since $($meta.time) are lost" } else { 'kept as it is now' })"
    Write-Host "  nginx files: $(if (Test-Path (Join-Path $dir 'nginx-conf')) { 'from the release' } else { 'unchanged' })"
    if (-not $Auto) {
        $answer = Read-Host 'Type y to roll back'
        if ($answer -ne 'y') { Add-Check 'INFO' 'Cancelled' 'nothing changed'; return }
    }

    # ------------------------------------------------------------------ 1. stop
    # Held stopped until step 6 (lib\sa7.ps1, Stop-Sa7ServiceHeld): Windows must not start it while
    # the builds and the database are being put back.
    $port = Get-BackendPort $P.EnvFile
    $held = $true
    if (-not (Stop-Sa7ServiceHeld 'Sa7Backend' 30)) { throw 'Sa7Backend did not stop' }
    $up = Wait-BackendDown $port
    if ($up) { throw "Sa7Backend is not down: $up (nothing was put back)" }

    # ------------------------------------------------------------------ 2-3. builds
    $replaced = Join-Path $P.Releases ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-replaced')
    New-Item -ItemType Directory -Force -Path $replaced | Out-Null
    foreach ($pair in @(@($P.Backend, 'backend-dist', $hasBackend), @($P.Frontend, 'frontend-dist', $hasFrontend))) {
        $cur = Join-Path $pair[0] 'dist'
        $new = Join-Path $pair[0] 'dist.new'
        if ($pair[2]) {
            if (Test-Path $cur) { Move-Item -Path $cur -Destination (Join-Path $replaced $pair[1]) }
            Copy-Item -Path (Join-Path $dir $pair[1]) -Destination $cur -Recurse
            Add-Check 'PASS' "$($pair[1]) restored" $cur
        } elseif (-not (Test-Path $cur) -and (Test-Path $new)) {
            # First deploy stopped half-way: there is no older build, keep the new one.
            Move-Item -Path $new -Destination $cur
        }
    }

    # ------------------------------------------------------------------ 4. database
    if ($dbBack) {
        foreach ($ext in @('', '-wal', '-shm')) {
            $f = Join-Path $P.Data "sa7.db$ext"
            if (Test-Path $f) { Move-Item -Path $f -Destination (Join-Path $replaced "sa7.db$ext") }
        }
        Copy-Item -Path (Join-Path $dir 'sa7.db') -Destination (Join-Path $P.Data 'sa7.db')
        Add-Check 'PASS' 'Database restored' "version $($meta.schemaBefore); the replaced one is in $replaced"
    } else {
        Add-Check 'INFO' 'Database kept' $(if ($schemaChanged) { '' } else { 'the deploy did not change its schema' })
    }

    # ------------------------------------------------------------------ 5. nginx
    $kept = Join-Path $dir 'nginx-conf'
    if (Test-Path $kept) {
        $now = Join-Path $replaced 'nginx-conf'
        New-Item -ItemType Directory -Force -Path $now | Out-Null
        Get-ChildItem -Path $P.NginxConf -Filter '*.conf' | Copy-Item -Destination $now -Force
        Get-ChildItem -Path $kept -Filter '*.conf' | Copy-Item -Destination $P.NginxConf -Force
        $t = Invoke-Nginx $P @('-t')
        if ($t.Code -ne 0) {
            Get-ChildItem -Path $now -Filter '*.conf' | Copy-Item -Destination $P.NginxConf -Force
            Add-Check 'WARN' 'nginx files of the release refused by nginx -t' "kept the current ones: $($t.Lines -join ' | ')"
        } elseif ((Get-Service -Name 'Sa7Nginx' -ErrorAction SilentlyContinue).Status -ne 'Running') {
            Add-Check 'INFO' 'nginx files restored' 'Sa7Nginx is not running, so nothing to reload'
        } else {
            $rl = Invoke-Nginx $P @('-s', 'reload')
            if ($rl.Code -eq 0) { Add-Check 'PASS' 'nginx files restored and reloaded' }
            else { Add-Check 'WARN' 'nginx reload' ($rl.Lines -join ' | ') }
        }
    }

    # ------------------------------------------------------------------ 6. start
    if (Start-Sa7Service 'Sa7Backend') {
        $code = Wait-HttpStatus "http://127.0.0.1:$port/api/health" @(200) 45
        $want = "$($meta.replacedBuild)"
        $answers = Get-BackendBuild $port
        if ($code -ne 200) { Add-Check 'FAIL' 'Sa7Backend answers' "HTTP $code; see $($P.Logs)\services\Sa7Backend.err.log" }
        elseif (($want -match '^[0-9a-f]{7}$') -and ($answers -ne $want)) { Add-Check 'FAIL' 'Sa7Backend answers' "build '$answers' answers, not ${want}: another process is running (see $($P.Logs)\services\Sa7Backend.wrapper.log)" }
        else { Add-Check 'PASS' 'Sa7Backend answers' "build $answers" }
    }
    $info = [ordered]@{ rolledBackFrom = $meta.newBuild; to = $meta.replacedBuild; release = (Split-Path -Leaf $dir); time = (Get-Date).ToString('s') }
    Write-Utf8NoBom (Join-Path $replaced 'rollback.json') ($info | ConvertTo-Json)
} catch {
    Add-Check 'FAIL' 'rollback stopped' $_.Exception.Message
} finally {
    # Never leave Sa7Backend Disabled (a start already puts it back).
    if ($held) { Restore-Sa7ServiceStart 'Sa7Backend' }
    Write-Result 'rollback' $log
    if (-not $Auto) { Stop-Transcript | Out-Null }
}
if ((Get-FailCount) -gt 0) { exit 1 }
exit 0
