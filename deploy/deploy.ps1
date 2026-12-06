<#
.SYNOPSIS
  Sa7 Portal - deploy the current code on the server (task T031).

.DESCRIPTION
  Run after every change. Stops at the first failure. Up to step 6 the running version is not
  touched; from step 7 on, any failure runs rollback.ps1 and the previous version comes back.
    1. checks: Administrator, Node, nginx, .env, the two services, free disk space
    2. git pull (skipped with -SkipPull)
    3. backend built BESIDE the running one (backend\dist.new), its tests, .env checked by the new code
    4. front end built into frontend\dist.new with the same build id, its tests
    5. a release folder releases\<time> for the version being replaced
    6. nginx files from the new code, tested with nginx -t (not loaded yet; the old ones are kept)
    7. Sa7Backend stops and is held stopped (start type Disabled until step 9, so that Windows
       cannot restart it meanwhile); the database is copied into the release folder, then
       migrated by the new code
    8. switch: the current dist folders move into the release folder, the new ones take their place
    9. Sa7Backend starts; wait for GET /api/health (up to 45 s); the backend that answers must
       be the new build
   10. nginx -s reload (downloads in progress continue on the old nginx workers)
   11. final check through nginx (home page, health, same build, a poster, a 206 from the NAS);
       a failure runs rollback.ps1 at once. Then only the last 5 release folders are kept.
  Output is saved to C:\Sa7Portal\logs\deploy.txt (and logs\deploy-<time>.txt).

.PARAMETER SkipPull
  Deploy the code as it is in C:\Sa7Portal now, without git pull.

.PARAMETER SkipTests
  Do not run the unit tests (faster; use only to repeat a deploy that already passed them).

.PARAMETER NoRollback
  On a failed final check, leave the new version in place for inspection.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\deploy.ps1
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [switch]$SkipPull,
    [switch]$SkipTests,
    [switch]$NoRollback
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs, $P.Releases | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$log = Join-Path $P.Logs "deploy-$stamp.txt"
Start-Transcript -Path $log -Force | Out-Null

$release = Join-Path $P.Releases $stamp
$touched = $false
$held = $false
$nginxChanged = $false
$rolledBack = $false
$newBuild = 'dev'
$KeepReleases = 5

function Read-BuildId([string]$DistDir) {
    $f = Join-Path $DistDir 'build.json'
    if (-not (Test-Path $f)) { return 'dev' }
    try { return ([IO.File]::ReadAllText($f) | ConvertFrom-Json).build.Substring(0, 7) } catch { return 'dev' }
}

function Save-NginxConf([string]$To) {
    New-Item -ItemType Directory -Force -Path $To | Out-Null
    Get-ChildItem -Path $P.NginxConf -Filter '*.conf' | Copy-Item -Destination $To -Force
}

function Restore-NginxConf([string]$From) {
    if (Test-Path $From) { Get-ChildItem -Path $From -Filter '*.conf' | Copy-Item -Destination $P.NginxConf -Force }
}

try {
    # ------------------------------------------------------------------ 1. checks
    Write-Step '1. Checks'
    if (-not (Test-IsAdmin)) { throw 'Run PowerShell as Administrator.' }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js not found' }
    if (-not (Test-Path $P.NginxExe)) { throw "nginx not found at $($P.NginxExe)" }
    if (-not (Test-Path $P.EnvFile)) { throw ".env not found at $($P.EnvFile)" }
    foreach ($id in @('Sa7Backend', 'Sa7Nginx')) {
        $svc = Get-Service -Name $id -ErrorAction SilentlyContinue
        if (-not $svc) { throw "service $id is not registered: run deploy\install.ps1 first" }
        # A service that does not run before the deploy will not run after it either: that is an
        # install problem, and a rollback would not help.
        if ($svc.Status -ne 'Running') {
            $info = Get-ServiceInfo $id
            if ($info -and $info.StartMode -eq 'Disabled') { throw "service $id is stopped and Disabled: a deploy or a rollback was interrupted. Run deploy\rollback.ps1 (it puts the kept version back and starts the service)" }
            throw "service $id is not running: fix that first (deploy\verify\service-diagnose.ps1)"
        }
    }
    $drive = Get-PSDrive -Name $P.Root.Substring(0, 1)
    $freeGb = [math]::Round($drive.Free / 1GB, 1)
    if ($freeGb -lt 2) { throw "only $freeGb GB free on $($drive.Name):" }
    $Port = Get-PublicPort $P.EnvFile
    $BackendPort = Get-BackendPort $P.EnvFile
    $oldBuild = Read-BuildId (Join-Path $P.Backend 'dist')
    Add-Check 'PASS' 'Ready' "running build $oldBuild, $freeGb GB free, port $Port"

    # ------------------------------------------------------------------ 2. pull
    Write-Step '2. Code'
    if ($SkipPull) {
        Add-Check 'INFO' 'git pull skipped' '-SkipPull'
    } else {
        if ((Invoke-Native 'git' @('-C', $P.Root, 'pull', '--ff-only')) -ne 0) { throw 'git pull failed (local changes in C:\Sa7Portal? see above)' }
    }
    $hash = Get-GitShortHash $P.Root
    if (-not $hash) { throw 'cannot read the commit id (git rev-parse HEAD)' }
    $newBuild = $hash.Substring(0, 7)
    Add-Check 'PASS' 'Code' "commit $newBuild"

    # ------------------------------------------------------------------ 3. backend, beside the running one
    Write-Step '3. Backend build (beside the running one)'
    $bNew = Join-Path $P.Backend 'dist.new'
    if (Test-Path $bNew) { Remove-Item -Recurse -Force $bNew }
    if ((Install-NpmPackages $P.Backend) -ne 0) { throw 'npm ci failed in backend' }
    if ((Invoke-Native 'node' @('node_modules\typescript\bin\tsc', '-p', 'tsconfig.build.json', '--outDir', 'dist.new') $P.Backend) -ne 0) { throw 'backend compile failed' }
    if ((Invoke-Native 'node' @('scripts\copy-migrations.mjs', 'dist.new') $P.Backend) -ne 0) { throw 'copying the migrations failed' }
    Write-Utf8NoBom (Join-Path $bNew 'build.json') ((@{ build = $hash; builtAt = (Get-Date).ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress))
    if (-not $SkipTests) {
        if ((Invoke-Native 'npm' @('test') $P.Backend) -ne 0) { throw 'backend tests failed' }
    }
    $r = Invoke-NativeCapture 'node' @('--env-file=..\.env', 'dist.new\cli\config-check.js') $P.Backend
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -ne 0) { throw 'the new backend does not accept .env (problems listed above, by name)' }
    Add-Check 'PASS' 'Backend built' $(if ($SkipTests) { 'tests skipped' } else { 'tests passed' })

    # ------------------------------------------------------------------ 4. front end
    Write-Step '4. Front end build'
    $fNew = Join-Path $P.Frontend 'dist.new'
    if (Test-Path $fNew) { Remove-Item -Recurse -Force $fNew }
    if ((Install-NpmPackages $P.Frontend) -ne 0) { throw 'npm ci failed in frontend' }
    if ((Invoke-Native 'npm' @('run', 'typecheck') $P.Frontend) -ne 0) { throw 'front-end type check failed' }
    if (-not $SkipTests) {
        if ((Invoke-Native 'npm' @('test') $P.Frontend) -ne 0) { throw 'front-end tests failed' }
    }
    $env:SA7_BUILD = $hash
    try {
        if ((Invoke-Native 'node' @('node_modules\vite\bin\vite.js', 'build', '--outDir', 'dist.new', '--emptyOutDir') $P.Frontend) -ne 0) { throw 'front-end build failed' }
    } finally {
        Remove-Item Env:\SA7_BUILD -ErrorAction SilentlyContinue
    }
    if (-not (Test-Path (Join-Path $fNew 'index.html'))) { throw 'front-end build produced no index.html' }
    Add-Check 'PASS' 'Front end built' "build $newBuild"

    # ------------------------------------------------------------------ 5. release folder
    Write-Step "5. Release folder for the version being replaced ($oldBuild)"
    New-Item -ItemType Directory -Force -Path $release | Out-Null
    $meta = [ordered]@{
        release = $stamp; replacedBuild = $oldBuild; newBuild = $newBuild
        schemaBefore = $null; schemaAfter = $null
        time = (Get-Date).ToString('s'); state = 'prepared'
    }
    Write-Utf8NoBom (Join-Path $release 'release.json') ($meta | ConvertTo-Json)
    Add-Check 'PASS' 'Release folder' $release

    # ------------------------------------------------------------------ 6. nginx files
    Write-Step '6. nginx files from the new code'
    Save-NginxConf (Join-Path $release 'nginx-conf')
    $r = Invoke-NativeCapture 'node' @('--env-file=..\.env', 'dist.new\cli\nginx-config.js') $P.Backend
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -ne 0) { throw 'nginx -t refused the new files (the previous files were put back)' }
    $nginxChanged = -not ($r.Lines -match '^changed:\s+\(none\)')
    Add-Check 'PASS' 'nginx files tested' $(if ($nginxChanged) { 'changed, loaded at step 10' } else { 'no change' })

    # ------------------------------------------------------------------ 7. database
    # Sa7Backend stops first: the copy is then exact, and no request meets a half-migrated database.
    # It is held stopped until step 9: on 2026-12-06 WinSW failed inside its stop, Windows started
    # the old build again 7 seconds later (before the switch), and step 9 took it for the new one.
    # From here on any failure runs rollback.ps1 (it handles every partial state).
    Write-Step '7. Stop Sa7Backend, copy the database, migrate'
    $touched = $true
    $held = $true
    $stopAt = Get-Date
    if (-not (Stop-Sa7ServiceHeld 'Sa7Backend' 30)) { throw 'Sa7Backend did not stop' }
    if (Test-WinSwStopFault $P 'Sa7Backend' $stopAt) { Add-Check 'INFO' 'WinSW failed inside its stop' 'Sa7Backend is held stopped until step 9, so Windows cannot restart it meanwhile' }
    $up = Wait-BackendDown $BackendPort
    if ($up) { throw "Sa7Backend is not down: $up" }
    $r = Invoke-NativeCapture 'node' @('--env-file=..\.env', 'dist.new\cli\backup.js', (Join-Path $release 'sa7.db')) $P.Backend
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -ne 0) { throw 'database copy failed' }
    $meta.schemaBefore = [int](Get-OutputValue $r.Lines 'version')
    Write-Utf8NoBom (Join-Path $release 'release.json') ($meta | ConvertTo-Json)
    $r = Invoke-NativeCapture 'node' @('--env-file=..\.env', 'dist.new\cli\migrate.js') $P.Backend
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -ne 0) { throw 'migration failed (a failed migration changes nothing)' }
    $meta.schemaAfter = [int]((Get-OutputValue $r.Lines 'version') -replace '\s.*$', '')
    Write-Utf8NoBom (Join-Path $release 'release.json') ($meta | ConvertTo-Json)
    Add-Check 'PASS' 'Database' "copied (version $($meta.schemaBefore)), now version $($meta.schemaAfter)"

    # ------------------------------------------------------------------ 8. switch
    Write-Step '8. Switch'
    $up = Wait-BackendDown $BackendPort 0
    if ($up) { throw "Sa7Backend came back before the switch: $up" }
    foreach ($pair in @(@($P.Backend, 'backend-dist'), @($P.Frontend, 'frontend-dist'))) {
        $cur = Join-Path $pair[0] 'dist'
        if (Test-Path $cur) { Move-Item -Path $cur -Destination (Join-Path $release $pair[1]) }
        Move-Item -Path (Join-Path $pair[0] 'dist.new') -Destination $cur
    }
    $meta.state = 'switched'
    Write-Utf8NoBom (Join-Path $release 'release.json') ($meta | ConvertTo-Json)
    Add-Check 'PASS' 'Switched' "$oldBuild -> $newBuild"

    # ------------------------------------------------------------------ 9. backend
    Write-Step '9. Start Sa7Backend'
    if (-not (Start-Sa7Service 'Sa7Backend')) { throw 'Sa7Backend did not start' }
    $code = Wait-HttpStatus "http://127.0.0.1:$BackendPort/api/health" @(200) 45
    if ($code -ne 200) { throw "the new backend does not answer (HTTP $code); see $($P.Logs)\services\Sa7Backend.err.log" }
    # Answering is not enough: it must be the build that was just switched in.
    $answers = Get-BackendBuild $BackendPort
    if ($answers -ne $newBuild) { throw "the backend that answers on 127.0.0.1:$BackendPort is build '$answers', not ${newBuild}: another process is running (see $($P.Logs)\services\Sa7Backend.wrapper.log)" }
    Add-Check 'PASS' 'Sa7Backend answers' "build $newBuild on 127.0.0.1:$BackendPort"

    # ------------------------------------------------------------------ 10. nginx reload
    Write-Step '10. nginx reload'
    $r = Invoke-Nginx $P @('-s', 'reload')
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -ne 0) { throw 'nginx -s reload failed (is Sa7Nginx running?)' }
    Start-Sleep -Seconds 2
    Add-Check 'PASS' 'nginx reloaded'

    # ------------------------------------------------------------------ 11. final check
    Write-Step '11. Final check through nginx'
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'verify\foundation.mjs'), '--mode', 'deploy', '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    if ($r.Code -ne 0) { throw 'final check failed' }
    $meta.state = 'deployed'
    Write-Utf8NoBom (Join-Path $release 'release.json') ($meta | ConvertTo-Json)
    Add-Check 'PASS' 'Final check' "build $newBuild live on port $Port"

    # Keep the last releases only (generated copies of earlier builds and databases).
    $all = @(Get-ChildItem -Path $P.Releases -Directory | Sort-Object Name -Descending)
    $old = @($all | Select-Object -Skip $KeepReleases)
    foreach ($d in $old) { Remove-Item -Recurse -Force $d.FullName }
    if ($old.Count) { Add-Check 'INFO' 'Old releases removed' (($old | ForEach-Object { $_.Name }) -join ', ') }
} catch {
    Add-Check 'FAIL' 'deploy stopped' $_.Exception.Message
    if ($touched) {
        if ($NoRollback) {
            Add-Check 'WARN' 'No rollback (-NoRollback)' "to go back: deploy\rollback.ps1 -Release $stamp"
        } else {
            Write-Step 'Automatic rollback'
            try {
                & (Join-Path $PSScriptRoot 'rollback.ps1') -Root $P.Root -Release $stamp -Auto
                $rolledBack = ($LASTEXITCODE -eq 0)
            } catch {
                Write-Host "rollback error: $($_.Exception.Message)" -ForegroundColor Red
            }
            if ($rolledBack) { Add-Check 'WARN' 'Rolled back' "build $oldBuild is running again" }
            else { Add-Check 'FAIL' 'Rollback did not finish' 'run deploy\rollback.ps1 by hand and paste its output' }
        }
    } else {
        # Nothing touched: the running nginx still uses the old files; put them back on disk too,
        # and drop this run's release folder (it holds only that copy).
        if ($nginxChanged) { Restore-NginxConf (Join-Path $release 'nginx-conf') }
        if (Test-Path $release) { Remove-Item -Recurse -Force $release }
        Add-Check 'INFO' 'Nothing switched' 'the running version was not touched'
    }
} finally {
    # Never leave Sa7Backend Disabled, whatever happened above (a start already puts it back).
    if ($held) { Restore-Sa7ServiceStart 'Sa7Backend' }
    Write-Result 'deploy' $log
    Stop-Transcript | Out-Null
    Copy-Item -Path $log -Destination (Join-Path $P.Logs 'deploy.txt') -Force
}
if ((Get-FailCount) -gt 0) { exit 1 }
