<#
.SYNOPSIS
  Sa7 Portal - the free cards on the server (decision q-11, tasks T129.6 and T130).

.DESCRIPTION
  Run after git pull and deploy.ps1 (T129 adds migrations 013_free_cards and 014_predictions, T130
  adds 015_download_hours and the copy of the live playlists in nginx: the backend copies the
  database first, to data\backups). It reads and asks only: it draws no
  card, opens no box, sends no prediction and changes no setting. The one thing it writes is its
  own admin session (15 minutes), removed at the end.

    - services Sa7Backend and Sa7Nginx running
    - deploy\verify\cards.mjs:
        1. migrations 013, 014 and 015 and the copy before them; the switches as set; the pools (free,
           held, given); the matches opened for predictions; the cards given by way; and the books
           balance: every card given has one winner, no card held for a match that is over
        2. as the owner: the cards page and its numbers against the database; the predictions
           tab; the owner's card routes refused from a phone and without a session; a whole cards
           file (about 1 MB, a look to no pool: nothing saved) passes nginx
        3. as a phone through nginx: the lucky hour, the treasure, the predictions and "my cards"
           answer, never cached; a made-up treasure ticket, a wrong prediction and "seen" for a
           card that is not the phone's, all refused without writing anything; T130: the treasure
           answers a watcher's way, nginx copies the live playlists to the backend (mirror), the
           copy's path is refused from outside, and no error of it in nginx's error.log
        4. no card number in the logs of nginx and of the backend (the numbers are never shown)

  With the general switch off (the state after deploy) it only says so: nothing shows to a
  subscriber until the owner turns it on (deploy\verify\checklist-cards.md).
  Output is saved to C:\Sa7Portal\logs\verify-cards.txt (details in logs\verify\cards.txt and .json).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\verify\verify-cards.ps1
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '..\lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$env:NODE_NO_WARNINGS = '1'

$P = Get-Sa7Paths $Root
$env:SA7_ROOT = $P.Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'verify-cards.txt'
Start-Transcript -Path $log -Force | Out-Null

try {
    Write-Step 'Services'
    foreach ($id in @('Sa7Backend', 'Sa7Nginx')) {
        $s = Get-ServiceInfo $id
        if (-not $s) { Add-Check 'FAIL' $id 'not registered (run deploy\install.ps1)'; continue }
        if ($s.State -eq 'Running') { Add-Check 'PASS' $id 'running' }
        else { Add-Check 'FAIL' $id "state $($s.State)" }
    }

    $Port = Get-PublicPort $P.EnvFile
    $name = 'The free cards through nginx'
    Write-Step $name
    $r = Invoke-NativeCapture 'node' @((Join-Path $PSScriptRoot 'cards.mjs'), '--port', "$Port") $P.Root
    foreach ($l in $r.Lines) { Write-Host "  $l" }
    $fails = @($r.Lines | Where-Object { $_ -match '^\[FAIL\]' }).Count
    $warns = @($r.Lines | Where-Object { $_ -match '^\[WARN\]' }).Count
    if ($r.Code -eq 0) { Add-Check $(if ($warns) { 'WARN' } else { 'PASS' }) $name "$warns warning(s); details above" }
    else { Add-Check 'FAIL' $name "$fails failed; details above" }

    Add-Check 'INFO' 'Next' 'deploy\verify\checklist-cards.md with phones'
} catch {
    Add-Check 'FAIL' 'verify stopped' $_.Exception.Message
} finally {
    Write-Result 'verify-cards' $log
    Stop-Transcript | Out-Null
}
if ((Get-FailCount) -gt 0) { exit 1 }
