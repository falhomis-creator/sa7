<#
.SYNOPSIS
  Sa7 Portal - Windows Firewall for the portal (task T063, FR-202). Safe to run again.

.DESCRIPTION
  Subscribers must reach the portal only through nginx (port 8088 now, 80 after Phase 5). Two
  ports stay on the server itself:
    8096  Jellyfin. The owner opens it from the server's own browser (http://localhost:8096).
    8787  the portal backend (it already listens on 127.0.0.1 only; this is a second lock).

  Without -Apply it only shows what it finds and what it would change. With -Apply it:
    1. saves the whole firewall policy first (logs\firewall-backup-<time>.wfw, "netsh advfirewall
       export"), and the rules it removes in logs\firewall-removed-<time>.json
    2. removes the inbound allow rules made for TCP 8096 alone (the "Jellyfin 8096" rule)
    3. adds two inbound BLOCK rules, group "Sa7 Portal": TCP 8096 and TCP 8787, every network type.
       A block rule wins over any allow rule, including the one Jellyfin's installer may have made
       for jellyfin.exe on all its ports. Windows never filters loopback traffic, so the server
       itself (nginx, the backend, the owner's browser) keeps both ports.
  With -Undo it removes the two block rules and makes the removed allow rules again from the
  newest logs\firewall-removed-*.json.

  It also lists every port that listens on the network, with its program, and says whether an allow
  rule would keep it open if the firewall were on for the server's network types (read-only), so the
  owner can decide about a firewall profile that is off.

  It never turns the firewall on or off, never touches port 8088/80, IIS (81, 8080), Oracle,
  AnyDesk, OSCastPro or any other rule. A firewall profile that is off is reported: rules do not
  apply there, and turning it on could close other services, so that is the owner's decision.

  The server cannot test its own ports from outside (its own traffic is loopback). The real test is
  from a phone or another computer: http://<server>:8096 must not open (T065, verify-us2).
  Output is saved to C:\Sa7Portal\logs\firewall.txt. Windows PowerShell 5.1, ASCII only.

.PARAMETER Root
  Install root. Default C:\Sa7Portal.

.PARAMETER Apply
  Make the changes (without it, nothing changes).

.PARAMETER Undo
  Take the changes back.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\firewall.ps1
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\firewall.ps1 -Apply
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [switch]$Apply,
    [switch]$Undo
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot 'lib\sa7.ps1')
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$Group = 'Sa7 Portal'
$Locked = @(
    [pscustomobject]@{ Port = 8096; Name = 'Sa7 block Jellyfin 8096 from the network'; What = 'Jellyfin' },
    [pscustomobject]@{ Port = 8787; Name = 'Sa7 block backend 8787 from the network'; What = 'the portal backend' }
)
$PortalPorts = @(8088, 80)

$P = Get-Sa7Paths $Root
New-Item -ItemType Directory -Force -Path $P.Logs | Out-Null
$log = Join-Path $P.Logs 'firewall.txt'
Start-Transcript -Path $log -Force | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

# ---------------------------------------------------------------- helpers

# Enabled inbound rules whose TCP port filter includes $Port (exactly, in a list, or "Any" is NOT counted).
function Get-PortRules([int]$Port, [string]$Action) {
    $filters = @(Get-NetFirewallPortFilter -All -ErrorAction SilentlyContinue |
        Where-Object { $_.Protocol -eq 'TCP' -and @($_.LocalPort) -contains "$Port" })
    if (-not $filters.Count) { return @() }
    return @($filters | Get-NetFirewallRule -ErrorAction SilentlyContinue |
        Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq $Action })
}

# The rule's TCP ports, as text ("8096" or "8096, 8920").
function Get-RulePorts($Rule) {
    $f = $Rule | Get-NetFirewallPortFilter -ErrorAction SilentlyContinue
    if (-not $f) { return '' }
    return (@($f.LocalPort) -join ', ')
}

# Inbound allow rules for a Jellyfin program (any port): they let 8096 in too, until a block rule wins.
function Get-JellyfinProgramRules {
    $apps = @(Get-NetFirewallApplicationFilter -All -ErrorAction SilentlyContinue | Where-Object { $_.Program -match 'jellyfin' })
    if (-not $apps.Count) { return @() }
    return @($apps | Get-NetFirewallRule -ErrorAction SilentlyContinue |
        Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' })
}

function Get-Sa7Rules {
    return @(Get-NetFirewallRule -Group $Group -ErrorAction SilentlyContinue)
}

function Show-Listening([int]$Port, [string]$What, [bool]$LocalOnlyExpected) {
    $l = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalAddress -Unique)
    if (-not $l.Count) { Add-Check 'INFO' "Port $Port ($What)" 'nothing listens on it now'; return }
    $outside = @($l | Where-Object { $_ -ne '127.0.0.1' -and $_ -ne '::1' })
    if (-not $outside.Count) { Add-Check 'PASS' "Port $Port ($What) listens on the server itself only" ($l -join ', ') }
    elseif ($LocalOnlyExpected) { Add-Check 'WARN' "Port $Port ($What) listens on the network" "$($l -join ', '); expected 127.0.0.1 only (check SA7 settings); the block rule covers it" }
    else { Add-Check 'INFO' "Port $Port ($What) listens on every address" "$($l -join ', '); only the firewall keeps subscribers out" }
}

# ---------------------------------------------------------------- inventory helpers (read-only)

# "Any", "8096", "5000-5010" (keywords such as RPC are not ports and never match).
function Test-PortIn($List, [int]$Port) {
    foreach ($x in @($List)) {
        $t = [string]$x
        if ($t -eq 'Any') { return $true }
        if ($t -match '^(\d+)-(\d+)$') { if ($Port -ge [int]$Matches[1] -and $Port -le [int]$Matches[2]) { return $true } }
        elseif ($t -match '^\d+$') { if ([int]$t -eq $Port) { return $true } }
    }
    return $false
}

# Every enabled inbound allow rule with what limits it, read in bulk: protocol and ports, program,
# app package (Windows Store apps such as Cortana: they never cover a program like nginx), Windows
# service, and remote addresses.
function Get-AllowTable {
    $t = @{}
    foreach ($r in @(Get-NetFirewallRule -Direction Inbound -Action Allow -Enabled True -ErrorAction SilentlyContinue)) {
        $t[$r.Name] = [pscustomobject]@{ Name = $r.DisplayName; Profile = [string]$r.Profile; Protocol = 'Any'; Ports = @('Any'); Program = 'any'; Package = ''; Service = 'Any'; Remote = 'Any' }
    }
    foreach ($f in @(Get-NetFirewallPortFilter -All -ErrorAction SilentlyContinue)) {
        $x = $t[$f.InstanceID]
        if ($x) { $x.Protocol = [string]$f.Protocol; $x.Ports = @(@($f.LocalPort) | ForEach-Object { [string]$_ }) }
    }
    foreach ($f in @(Get-NetFirewallApplicationFilter -All -ErrorAction SilentlyContinue)) {
        $x = $t[$f.InstanceID]
        if (-not $x) { continue }
        if ($f.Program -and [string]$f.Program -ne 'Any') { $x.Program = [Environment]::ExpandEnvironmentVariables([string]$f.Program).ToLowerInvariant() }
        if ($f.Package -and [string]$f.Package -ne '*') { $x.Package = [string]$f.Package }
    }
    foreach ($f in @(Get-NetFirewallServiceFilter -All -ErrorAction SilentlyContinue)) {
        $x = $t[$f.InstanceID]
        if ($x -and $f.Service -and [string]$f.Service -ne 'Any') { $x.Service = [string]$f.Service }
    }
    foreach ($f in @(Get-NetFirewallAddressFilter -All -ErrorAction SilentlyContinue)) {
        $x = $t[$f.InstanceID]
        if ($x) { $x.Remote = (@($f.RemoteAddress) -join ', ') }
    }
    return $t
}

# Allow rules that would let this listener in on one network type (Public or Private).
#   - app-package rules never count (they are for Windows Store apps);
#   - a rule for a Windows service counts for svchost listeners only, and is marked "(service rule)":
#     which service owns the port is not read here;
#   - "System" in a rule is the kernel (http.sys for IIS, SMB), the process named System here.
function Find-Allow($Table, [string]$Proto, [int]$Port, [string]$ProcName, [string]$ProgramPath, [string]$NetType) {
    $prog = if ($ProgramPath) { $ProgramPath.ToLowerInvariant() } else { '' }
    $num = if ($Proto -eq 'TCP') { '6' } else { '17' }
    return @($Table.Values | Where-Object {
        $r = $_
        (-not $r.Package) -and
        ($r.Profile -eq 'Any' -or $r.Profile -match $NetType) -and
        ($r.Protocol -eq 'Any' -or $r.Protocol -eq $Proto -or $r.Protocol -eq $num) -and
        (Test-PortIn $r.Ports $Port) -and
        ($r.Program -eq 'any' -or ($prog -and $r.Program -eq $prog) -or ($r.Program -eq 'system' -and $ProcName -eq 'System')) -and
        ($r.Service -eq 'Any' -or $ProcName -eq 'svchost')
    })
}

function Format-Allow($Rules) {
    $first = @($Rules | Sort-Object { $_.Service -ne 'Any' } | Select-Object -First 1)[0]
    $t = "'$($first.Name)'"
    if ($first.Service -ne 'Any') { $t += ' (service rule)' }
    if ($first.Remote -ne 'Any') { $t += " from $($first.Remote)" }
    if ($Rules.Count -gt 1) { $t += " +$($Rules.Count - 1)" }
    return $t
}

# ---------------------------------------------------------------- run
try {
    if (-not (Test-IsAdmin)) {
        Add-Check 'FAIL' 'Administrator' 'run PowerShell as Administrator'
        throw 'not Administrator'
    }
    if ($Apply -and $Undo) {
        Add-Check 'FAIL' 'Parameters' 'use -Apply or -Undo, not both'
        throw 'both -Apply and -Undo'
    }
    $mode = if ($Undo) { 'undo' } elseif ($Apply) { 'apply' } else { 'look only (nothing changes; add -Apply to change)' }
    Add-Check 'INFO' 'Mode' $mode

    # ------------------------------------------------------------ 1. the firewall itself
    Write-Step '1. Windows Firewall'
    $svc = Get-Service -Name mpssvc -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -eq 'Running') { Add-Check 'PASS' 'Windows Firewall service' 'running' }
    else { Add-Check 'FAIL' 'Windows Firewall service' "not running ($($svc.Status)); no rule applies until it runs - not changed by this script" }
    foreach ($pr in @(Get-NetFirewallProfile -ErrorAction SilentlyContinue)) {
        if ([string]$pr.Enabled -eq 'True') { Add-Check 'PASS' "Profile $($pr.Name)" "on, default inbound: $($pr.DefaultInboundAction)" }
        else { Add-Check 'FAIL' "Profile $($pr.Name) is OFF" 'rules do not apply on this network type; turning it on may close other services - the owner decides, not this script' }
    }

    # ------------------------------------------------------------ 2. who listens
    Write-Step '2. Ports'
    Show-Listening 8096 'Jellyfin' $false
    Show-Listening 8787 'backend' $true
    Show-Listening 8920 'Jellyfin HTTPS, normally off' $false

    # ------------------------------------------------------------ 3. undo
    if ($Undo) {
        Write-Step '3. Undo'
        foreach ($r in Get-Sa7Rules) {
            Remove-NetFirewallRule -Name $r.Name
            Add-Check 'PASS' 'Removed' $r.DisplayName
        }
        $saved = Get-ChildItem -Path $P.Logs -Filter 'firewall-removed-*.json' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
        if ($saved) {
            # PS 5.1 hands a JSON array down the pipe as one object: through a variable, foreach takes each rule
            $items = Get-Content -Raw -Path $saved.FullName | ConvertFrom-Json
            foreach ($x in $items) {
                if (Get-NetFirewallRule -DisplayName $x.DisplayName -ErrorAction SilentlyContinue) { Add-Check 'INFO' 'Already there' $x.DisplayName; continue }
                $profiles = if ([string]$x.Profile -eq 'Any') { 'Any' } else { @(([string]$x.Profile) -split ',\s*') }
                $args2 = @{ DisplayName = $x.DisplayName; Direction = 'Inbound'; Action = 'Allow'; Protocol = 'TCP'; LocalPort = @(([string]$x.LocalPort) -split ',\s*'); Profile = $profiles }
                if ($x.RemoteAddress -and [string]$x.RemoteAddress -ne 'Any') { $args2.RemoteAddress = @(([string]$x.RemoteAddress) -split ',\s*') }
                if ($x.Description) { $args2.Description = [string]$x.Description }
                New-NetFirewallRule @args2 | Out-Null
                Add-Check 'PASS' 'Made again' "$($x.DisplayName) (TCP $($x.LocalPort), $($x.Profile))"
            }
        } else { Add-Check 'INFO' 'No removed rule recorded' 'nothing to make again' }
        Add-Check 'INFO' 'Whole policy as it was before -Apply' "if ever needed: netsh advfirewall import <logs\firewall-backup-*.wfw> (replaces every rule)"
    }

    # ------------------------------------------------------------ 3. what is open now
    if (-not $Undo) {
        Write-Step '3. Rules for the two ports'
        $remove = @()
        foreach ($lk in $Locked) {
            $allow = @(Get-PortRules $lk.Port 'Allow' | Where-Object { $_.Enabled -eq 'True' })
            foreach ($r in $allow) {
                $ports = Get-RulePorts $r
                if ($ports -eq "$($lk.Port)") {
                    Add-Check 'WARN' "Allow rule for $($lk.Port) ($($lk.What))" "'$($r.DisplayName)' [$($r.Profile)]: to remove"
                    $remove += $r
                } else {
                    Add-Check 'WARN' "Allow rule that includes $($lk.Port)" "'$($r.DisplayName)' (ports $ports) is kept: other ports depend on it; the block rule wins for $($lk.Port)"
                }
            }
            if (-not $allow.Count) { Add-Check 'PASS' "No allow rule for $($lk.Port) ($($lk.What))" }
        }
        foreach ($r in Get-JellyfinProgramRules) {
            Add-Check 'INFO' 'Allow rule for the Jellyfin program (all its ports)' "'$($r.DisplayName)' [$($r.Profile)]: kept; the block rule wins for 8096"
        }

        # -------------------------------------------------------- 4. changes
        Write-Step '4. Changes'
        $missing = @($Locked | Where-Object { -not (Get-NetFirewallRule -DisplayName $_.Name -ErrorAction SilentlyContinue) })
        if (-not $remove.Count -and -not $missing.Count) {
            Add-Check 'PASS' 'Nothing to change' 'already as wanted'
        } elseif (-not $Apply) {
            foreach ($r in $remove) { Add-Check 'INFO' 'Would remove' "'$($r.DisplayName)'" }
            foreach ($lk in $missing) { Add-Check 'INFO' 'Would add' "'$($lk.Name)' (block TCP $($lk.Port), every network type)" }
            Add-Check 'INFO' 'Nothing changed' 'run again with -Apply'
        } else {
            $backup = Join-Path $P.Logs "firewall-backup-$stamp.wfw"
            $out = & netsh advfirewall export "$backup" 2>&1
            if ($LASTEXITCODE -ne 0 -or -not (Test-Path $backup)) { Add-Check 'FAIL' 'Policy saved first' ($out -join ' '); throw 'could not save the policy; nothing changed' }
            Add-Check 'PASS' 'Policy saved first' $backup
            if ($remove.Count) {
                $record = foreach ($r in $remove) {
                    $a = $r | Get-NetFirewallAddressFilter -ErrorAction SilentlyContinue
                    [pscustomobject]@{
                        DisplayName = $r.DisplayName; Description = $r.Description; Profile = [string]$r.Profile
                        LocalPort = Get-RulePorts $r; RemoteAddress = (@($a.RemoteAddress) -join ', ')
                    }
                }
                $json = Join-Path $P.Logs "firewall-removed-$stamp.json"
                ConvertTo-Json -InputObject @($record) -Depth 3 | Set-Content -Path $json -Encoding UTF8
                foreach ($r in $remove) {
                    Remove-NetFirewallRule -Name $r.Name
                    Add-Check 'PASS' 'Removed' "'$($r.DisplayName)' (recorded in $json)"
                }
            }
            foreach ($lk in $missing) {
                New-NetFirewallRule -DisplayName $lk.Name -Group $Group -Direction Inbound -Action Block -Protocol TCP -LocalPort $lk.Port -Profile Any `
                    -Description "Sa7 Portal (T063): subscribers reach $($lk.What) only through nginx; the server itself is not filtered (loopback)." | Out-Null
                Add-Check 'PASS' 'Added' "'$($lk.Name)'"
            }
        }
    }

    # ------------------------------------------------------------ 5. inventory (read-only)
    # What would stay open, and what would close, if the firewall were on for the network types the
    # server's own networks use. Nothing here changes anything.
    Write-Step '5. What listens on the network, and what the firewall would do with it'
    $profilesInUse = @()
    foreach ($c in @(Get-NetConnectionProfile -ErrorAction SilentlyContinue)) {
        $cat = [string]$c.NetworkCategory
        if ($cat -eq 'DomainAuthenticated') { $cat = 'Domain' }
        $profilesInUse += $cat
        $on = @(Get-NetFirewallProfile -Name $cat -ErrorAction SilentlyContinue | Where-Object { [string]$_.Enabled -eq 'True' }).Count -gt 0
        Add-Check $(if ($on) { 'INFO' } else { 'WARN' }) "Network '$($c.Name)' on $($c.InterfaceAlias)" "type $cat, firewall $(if ($on) { 'on' } else { 'OFF: nothing is filtered on it' })"
    }
    $profilesInUse = @($profilesInUse | Select-Object -Unique)
    if (-not $profilesInUse.Count) { $profilesInUse = @('Private', 'Public') }
    $table = Get-AllowTable
    $listeners = @()
    foreach ($l in @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)) { $listeners += [pscustomobject]@{ Proto = 'TCP'; Port = [int]$l.LocalPort; Addr = [string]$l.LocalAddress; ProcId = [int]$l.OwningProcess } }
    foreach ($l in @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue)) { $listeners += [pscustomobject]@{ Proto = 'UDP'; Port = [int]$l.LocalPort; Addr = [string]$l.LocalAddress; ProcId = [int]$l.OwningProcess } }
    # loopback only cannot be reached from outside; 49152 and up are Windows' dynamic ports (RPC, replies)
    $listeners = @($listeners | Where-Object { $_.Addr -ne '127.0.0.1' -and $_.Addr -ne '::1' -and $_.Port -lt 49152 })
    $closing = 0
    foreach ($g in @($listeners | Group-Object Proto, Port, ProcId | Sort-Object { $_.Group[0].Proto }, { $_.Group[0].Port })) {
        $l = $g.Group[0]
        $proc = Get-Process -Id $l.ProcId -ErrorAction SilentlyContinue
        $who = if ($proc) { $proc.ProcessName } else { "pid $($l.ProcId)" }
        $path = if ($proc) { [string]$proc.Path } else { '' }
        $addrs = (@($g.Group | Select-Object -ExpandProperty Addr -Unique) -join ', ')
        $what = "$($l.Proto) $($l.Port) $who ($addrs)"
        if ($l.Proto -eq 'TCP' -and @($Locked | Where-Object { $_.Port -eq $l.Port }).Count) { Add-Check 'INFO' $what 'closed on purpose (T063)'; continue }
        $parts = @()
        $shut = $false
        foreach ($pf in $profilesInUse) {
            $allow = @(Find-Allow $table $l.Proto $l.Port $who $path $pf)
            if ($allow.Count) { $parts += "${pf}: open by $(Format-Allow $allow)" }
            else { $parts += "${pf}: CLOSED"; $shut = $true }
        }
        if ($shut) { $closing++; Add-Check 'WARN' $what ($parts -join ' | ') }
        else { Add-Check 'INFO' $what ($parts -join ' | ') }
    }
    Add-Check 'INFO' 'Reading the list' 'open/CLOSED = what the firewall would do on that network type if it were on (today it is off on both). The subscribers come through the Public network (Embedded LOM 1 Port 1)'
    if ($closing) { Add-Check 'INFO' 'Before turning the firewall on' "$closing listener(s) above would close on at least one network type; each one that must stay reachable needs an allow rule first" }
    else { Add-Check 'INFO' 'Before turning the firewall on' 'every listener above has an allow rule on every network type in use' }

    # ------------------------------------------------------------ 6. result
    Write-Step '6. Now'
    foreach ($lk in $Locked) {
        $b = Get-NetFirewallRule -DisplayName $lk.Name -ErrorAction SilentlyContinue
        if ($b -and $b.Enabled -eq 'True' -and $b.Action -eq 'Block') { Add-Check 'PASS' "Port $($lk.Port) closed to the network" "'$($lk.Name)'" }
        elseif ($Apply) { Add-Check 'FAIL' "Port $($lk.Port) closed to the network" 'the block rule is missing or off' }
        else { Add-Check 'INFO' "Port $($lk.Port) not closed by this script yet" $(if ($Undo) { 'undone' } else { 'run with -Apply' }) }
    }
    foreach ($port in $PortalPorts) {
        $open = @(Get-PortRules $port 'Allow' | Where-Object { $_.Enabled -eq 'True' })
        $blocked = @(Get-PortRules $port 'Block' | Where-Object { $_.Enabled -eq 'True' })
        if ($blocked.Count) { Add-Check 'FAIL' "Port $port (portal) is blocked" (($blocked | ForEach-Object { $_.DisplayName }) -join ', ') }
        elseif ($open.Count) { Add-Check 'PASS' "Port $port (portal) still open" (($open | ForEach-Object { "$($_.DisplayName) [$($_.Profile)]" }) -join ', ') }
        elseif ($port -eq 8088) { Add-Check 'WARN' 'Port 8088 (portal) has no allow rule' 'install.ps1 opens it' }
        else { Add-Check 'INFO' 'Port 80' 'no allow rule yet (the portal moves to 80 in Phase 5)' }
    }
    Add-Check 'INFO' 'The real test' 'from a phone: http://<server>:8096 and :8787 must not open, the portal on 8088 must (T065)'
} catch {
    if (-not (Get-FailCount)) { Add-Check 'FAIL' 'Unexpected error' $_.Exception.Message }
} finally {
    $f = Get-FailCount
    $w = Get-WarnCount
    Write-Host ''
    if ($f) { Write-Host "RESULT firewall: FAILED ($f failed, $w warnings)" -ForegroundColor Red }
    else { Write-Host "RESULT firewall: OK ($w warnings)" -ForegroundColor Green }
    Write-Host "Saved to $log"
    Stop-Transcript | Out-Null
}
if (Get-FailCount) { exit 1 }
