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
  With -Undo it puts the profiles back as the newest logs\firewall-profiles-*.json has them,
  removes every rule of the group, and makes the removed allow rules again from the newest
  logs\firewall-removed-*.json.

  It also lists every port that listens on the network, with its program, and says whether an allow
  rule would keep it open if the firewall were on for the server's network types (read-only), so the
  owner can decide about a firewall profile that is off.

  Option (b), the owner's decisions of 2026-12-02. The subscribers come through the network
  Windows calls "Public" (Embedded LOM 1 Port 1); the NAS side is "Private" (Port 2). -Apply also
  adds inbound BLOCK rules for the Public network type only (group "Sa7 Portal"):
    IIS 80, 81, 8080, 8081  for the program "System" (http.sys) only, so nginx can take 80 in
                          Phase 5 (T076 moves the IIS site "media" from 80 to 8081)
    Oracle 1158, 5520     (java)
    file sharing          TCP 139, 445 and UDP 137, 138
    remote desktop        TCP and UDP 3389
    Windows management    TCP 135, 5985, 5986 and the RPC dynamic ports
    AnyDesk direct        TCP 7070 (AnyDesk still works through its own servers)
    network discovery     TCP 5357, 5358 and UDP 3702, 5353, 5355
  They change nothing while the Public firewall is off. -Apply -TurnOnPublic then turns the firewall
  on for Public (default inbound: Block), after it checks that the portal port has an allow rule
  there; it saves the profiles first in logs\firewall-profiles-<time>.json. The Private side (NAS,
  SMB, QfinderPro) is left as it is: off, by the owner's decision. The server itself is never
  filtered (loopback), so IIS, Oracle and Jellyfin stay open on the server.

  It never touches the portal port, the Domain or Private profile, OSCastPro, or rules it did not
  make (except removing "Jellyfin 8096").

  The server cannot test its own ports from outside (its own traffic is loopback). The real test is
  from a phone: the portal opens; http://<server>:8096, :81, :8080 and :80 (IIS) do not (T065).
  Output is saved to C:\Sa7Portal\logs\firewall.txt. Windows PowerShell 5.1, ASCII only.

.PARAMETER Root
  Install root. Default C:\Sa7Portal.

.PARAMETER Apply
  Make the changes (without it, nothing changes).

.PARAMETER TurnOnPublic
  With -Apply: also turn the firewall on for the Public network type (the subscribers' side).
  Without -Apply: show what that would do.

.PARAMETER Undo
  Take the changes back.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\firewall.ps1
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\firewall.ps1 -TurnOnPublic
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\firewall.ps1 -Apply -TurnOnPublic
#>
[CmdletBinding()]
param(
    [string]$Root = 'C:\Sa7Portal',
    [switch]$Apply,
    [switch]$TurnOnPublic,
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
# The subscribers' network type (Windows calls the hotspot network "Public").
$SubscriberType = 'Public'
function New-PublicBlock([string]$Name, [string]$Proto, [string[]]$Ports, [string]$Program, [string]$What) {
    return [pscustomobject]@{ Name = $Name; Proto = $Proto; Ports = $Ports; Program = $Program; What = $What }
}
$PublicBlocks = @(
    (New-PublicBlock 'Sa7 Public block IIS (80, 81, 8080, 8081)' 'TCP' @('80', '81', '8080', '8081') 'System' 'IIS sites: admin and the server only; nginx is another program, so the portal on 80 (Phase 5) is not touched'),
    (New-PublicBlock 'Sa7 Public block Oracle (1158, 5520)' 'TCP' @('1158', '5520') '' 'Oracle (java): the server and the NAS side only'),
    (New-PublicBlock 'Sa7 Public block file sharing TCP (139, 445)' 'TCP' @('139', '445') '' 'file sharing (SMB): the NAS side only'),
    (New-PublicBlock 'Sa7 Public block file sharing UDP (137, 138)' 'UDP' @('137', '138') '' 'NetBIOS names: the NAS side only'),
    (New-PublicBlock 'Sa7 Public block remote desktop TCP (3389)' 'TCP' @('3389') '' 'remote desktop: the owner uses AnyDesk'),
    (New-PublicBlock 'Sa7 Public block remote desktop UDP (3389)' 'UDP' @('3389') '' 'remote desktop: the owner uses AnyDesk'),
    (New-PublicBlock 'Sa7 Public block Windows management (135, 5985, 5986)' 'TCP' @('135', '5985', '5986') '' 'Windows remote management (DCOM, WinRM)'),
    (New-PublicBlock 'Sa7 Public block Windows management (RPC dynamic ports)' 'TCP' @('RPC') '' 'Windows remote management (RPC services)'),
    (New-PublicBlock 'Sa7 Public block AnyDesk direct (7070)' 'TCP' @('7070') '' 'AnyDesk direct line: AnyDesk keeps working through its servers'),
    (New-PublicBlock 'Sa7 Public block network discovery TCP (5357, 5358)' 'TCP' @('5357', '5358') '' 'network discovery (WSD)'),
    (New-PublicBlock 'Sa7 Public block network discovery UDP (3702, 5353, 5355)' 'UDP' @('3702', '5353', '5355') '' 'network discovery (WSD, mDNS, LLMNR)')
)

$P = Get-Sa7Paths $Root
$PublicPort = Get-PublicPort $P.EnvFile
$PortalPorts = @($PublicPort, 80) | Select-Object -Unique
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

# The rule's program ('' when the rule is for every program).
function Get-RuleProgram($Rule) {
    $a = $Rule | Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue
    if (-not $a -or -not $a.Program -or [string]$a.Program -eq 'Any') { return '' }
    return [string]$a.Program
}

function Test-ProfileOn([string]$Name) {
    $pr = Get-NetFirewallProfile -PolicyStore ActiveStore -Name $Name -ErrorAction SilentlyContinue
    return ($pr -and [string]$pr.Enabled -eq 'True')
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

# Every enabled inbound rule of one action (Allow or Block) with what limits it, read in bulk:
# protocol and ports, program, app package (Windows Store apps such as Cortana: they never cover a
# program like nginx), Windows service, and remote addresses.
function Get-RuleTable([string]$Action) {
    $t = @{}
    foreach ($r in @(Get-NetFirewallRule -Direction Inbound -Action $Action -Enabled True -ErrorAction SilentlyContinue)) {
        $t[$r.Name] = [pscustomobject]@{ Name = $r.DisplayName; Profile = [string]$r.Profile; Protocol = 'Any'; Ports = @('Any'); Program = 'any'; Package = ''; Service = 'Any'; Remote = 'Any'; Planned = $false }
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

# Rules (of one table) that cover this listener on one network type (Public or Private).
#   - app-package rules never count (they are for Windows Store apps);
#   - a rule for a Windows service counts for svchost listeners only, and is marked "(service rule)":
#     which service owns the port is not read here;
#   - "System" in a rule is the kernel (http.sys for IIS, SMB), the process named System here.
function Find-Rule($Table, [string]$Proto, [int]$Port, [string]$ProcName, [string]$ProgramPath, [string]$NetType) {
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

function Format-Rules($Rules) {
    $first = @($Rules | Sort-Object { $_.Service -ne 'Any' } | Select-Object -First 1)[0]
    $t = "'$($first.Name)'"
    if ($first.Planned) { $t += ' (after -Apply)' }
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
    if ($Undo -and $TurnOnPublic) {
        Add-Check 'FAIL' 'Parameters' '-TurnOnPublic goes with -Apply (or alone, to look); -Undo puts the profiles back by itself'
        throw 'both -Undo and -TurnOnPublic'
    }
    $mode = if ($Undo) { 'undo' } elseif ($Apply -and $TurnOnPublic) { 'apply, and turn the firewall on for Public' } elseif ($Apply) { 'apply (the Public firewall stays as it is; add -TurnOnPublic to turn it on)' } elseif ($TurnOnPublic) { 'look only, as if turning the firewall on for Public (nothing changes; add -Apply)' } else { 'look only (nothing changes; add -Apply to change)' }
    Add-Check 'INFO' 'Mode' $mode

    # ------------------------------------------------------------ 1. the firewall itself
    Write-Step '1. Windows Firewall'
    $svc = Get-Service -Name mpssvc -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -eq 'Running') { Add-Check 'PASS' 'Windows Firewall service' 'running' }
    else { Add-Check 'FAIL' 'Windows Firewall service' "not running ($($svc.Status)); no rule applies until it runs - not changed by this script" }
    foreach ($pr in @(Get-NetFirewallProfile -PolicyStore ActiveStore -ErrorAction SilentlyContinue)) {
        $nm = [string]$pr.Name
        if ([string]$pr.Enabled -eq 'True') { Add-Check 'PASS' "Profile $nm" "on, default inbound: $($pr.DefaultInboundAction), outbound: $($pr.DefaultOutboundAction)" }
        elseif ($nm -eq $SubscriberType -and $Apply -and $TurnOnPublic) { Add-Check 'INFO' "Profile $nm (subscribers) is OFF" 'this run turns it on (section 4)' }
        elseif ($nm -eq $SubscriberType) { Add-Check 'FAIL' "Profile $nm (subscribers) is OFF" 'nothing is filtered on the subscribers side; -Apply -TurnOnPublic turns it on' }
        elseif ($nm -eq 'Private') { Add-Check 'INFO' "Profile $nm (NAS side) is OFF" "the owner's decision (T063 b): file sharing and QfinderPro keep working there" }
        else { Add-Check 'INFO' "Profile $nm is OFF" 'no network of this type on the server' }
    }
    $subNets = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { [string]$_.NetworkCategory -eq $SubscriberType })
    if (-not $subNets.Count) {
        Add-Check 'FAIL' "No network of type $SubscriberType" 'Windows no longer calls the subscribers network Public: the Public rules would not apply to it - tell Claude before going on'
    }
    foreach ($c in $subNets) {
        $ips = @(Get-NetIPAddress -InterfaceIndex $c.InterfaceIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty IPAddress)
        Add-Check 'INFO' "$SubscriberType network (subscribers)" "$($c.InterfaceAlias) ($($ips -join ', '))"
    }

    # ------------------------------------------------------------ 2. who listens
    Write-Step '2. Ports'
    Show-Listening 8096 'Jellyfin' $false
    Show-Listening 8787 'backend' $true
    Show-Listening 8920 'Jellyfin HTTPS, normally off' $false

    # ------------------------------------------------------------ 3. undo
    if ($Undo) {
        Write-Step '3. Undo'
        $savedPr = Get-ChildItem -Path $P.Logs -Filter 'firewall-profiles-*.json' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
        if ($savedPr) {
            $prs = Get-Content -Raw -Path $savedPr.FullName | ConvertFrom-Json
            foreach ($x in $prs) {
                Set-NetFirewallProfile -Name $x.Name -Enabled ([string]$x.Enabled) -DefaultInboundAction ([string]$x.DefaultInboundAction)
                Add-Check 'PASS' "Profile $($x.Name) put back" "enabled: $($x.Enabled), default inbound: $($x.DefaultInboundAction) (from $($savedPr.Name))"
            }
        } else { Add-Check 'INFO' 'No profile change recorded' 'profiles left as they are' }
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
        $missingPub = @($PublicBlocks | Where-Object { -not (Get-NetFirewallRule -DisplayName $_.Name -ErrorAction SilentlyContinue) })
        $pubOn = Test-ProfileOn $SubscriberType
        $turnOn = $TurnOnPublic -and -not $pubOn
        if (-not $remove.Count -and -not $missing.Count -and -not $missingPub.Count -and -not $turnOn) {
            Add-Check 'PASS' 'Nothing to change' 'already as wanted'
        } elseif (-not $Apply) {
            foreach ($r in $remove) { Add-Check 'INFO' 'Would remove' "'$($r.DisplayName)'" }
            foreach ($lk in $missing) { Add-Check 'INFO' 'Would add' "'$($lk.Name)' (block TCP $($lk.Port), every network type)" }
            foreach ($b in $missingPub) { Add-Check 'INFO' 'Would add' "'$($b.Name)' (block $($b.Proto) $($b.Ports -join ', ')$(if ($b.Program) { ", program $($b.Program)" }), $SubscriberType only) - $($b.What)" }
            if ($turnOn) { Add-Check 'INFO' "Would turn on the firewall for $SubscriberType" 'after saving the profiles; default inbound Block' }
            Add-Check 'INFO' 'Nothing changed' $(if ($TurnOnPublic) { 'run again with -Apply -TurnOnPublic' } else { 'run again with -Apply (and -TurnOnPublic to turn the Public firewall on)' })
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
            foreach ($b in $missingPub) {
                $nr = @{
                    DisplayName = $b.Name; Group = $Group; Direction = 'Inbound'; Action = 'Block'; Protocol = $b.Proto
                    LocalPort = $b.Ports; Profile = $SubscriberType
                    Description = "Sa7 Portal (T063 b): closed to the subscribers side - $($b.What). The server itself is not filtered (loopback)."
                }
                if ($b.Program) { $nr.Program = $b.Program }
                New-NetFirewallRule @nr | Out-Null
                Add-Check 'PASS' 'Added' "'$($b.Name)'"
            }
            if ($turnOn) {
                # Checks before turning it on: the portal must stay reachable, and replies must go out.
                $pubPr = Get-NetFirewallProfile -PolicyStore ActiveStore -Name $SubscriberType
                $portalAllow = @(Get-PortRules $PublicPort 'Allow' | Where-Object { $_.Enabled -eq 'True' -and ([string]$_.Profile -eq 'Any' -or [string]$_.Profile -match $SubscriberType) })
                if (-not $portalAllow.Count) {
                    Add-Check 'FAIL' "Portal port $PublicPort has no allow rule for $SubscriberType" 'the firewall stays off (subscribers would lose the portal); run install.ps1 first'
                } elseif ([string]$pubPr.DefaultOutboundAction -eq 'Block') {
                    Add-Check 'FAIL' "$SubscriberType default outbound is Block" 'the firewall stays off: replies and updates would stop - tell Claude'
                } else {
                    $prJson = Join-Path $P.Logs "firewall-profiles-$stamp.json"
                    $prRec = @(Get-NetFirewallProfile -Name $SubscriberType | ForEach-Object {
                        [pscustomobject]@{ Name = [string]$_.Name; Enabled = [string]$_.Enabled; DefaultInboundAction = [string]$_.DefaultInboundAction }
                    })
                    ConvertTo-Json -InputObject $prRec -Depth 3 | Set-Content -Path $prJson -Encoding UTF8
                    Add-Check 'PASS' 'Profile saved first' $prJson
                    Set-NetFirewallProfile -Name $SubscriberType -Enabled True -DefaultInboundAction Block
                    if (Test-ProfileOn $SubscriberType) { Add-Check 'PASS' "Firewall on for $SubscriberType" "default inbound Block; the portal stays open by '$($portalAllow[0].DisplayName)'" }
                    else { Add-Check 'FAIL' "Firewall on for $SubscriberType" 'asked, but Windows still shows it off (a group policy may hold it) - tell Claude' }
                }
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
        $on = Test-ProfileOn $cat
        $lvl = if ($on -or $cat -ne $SubscriberType) { 'INFO' } else { 'WARN' }
        Add-Check $lvl "Network '$($c.Name)' on $($c.InterfaceAlias)" "type $cat, firewall $(if ($on) { 'on' } else { 'OFF: nothing is filtered on it' })"
    }
    $profilesInUse = @($profilesInUse | Select-Object -Unique)
    if (-not $profilesInUse.Count) { $profilesInUse = @('Private', 'Public') }
    $table = Get-RuleTable 'Allow'
    $blocks = Get-RuleTable 'Block'
    if (-not $Undo) {
        # Look-only: count the Public block rules this script would add as if they were there.
        foreach ($b in $PublicBlocks) {
            if (Get-NetFirewallRule -DisplayName $b.Name -ErrorAction SilentlyContinue) { continue }
            $blocks["planned:$($b.Name)"] = [pscustomobject]@{
                Name = $b.Name; Profile = $SubscriberType; Protocol = $b.Proto; Ports = $b.Ports
                Program = $(if ($b.Program) { $b.Program.ToLowerInvariant() } else { 'any' }); Package = ''; Service = 'Any'; Remote = 'Any'; Planned = $true
            }
        }
    }
    $listeners = @()
    foreach ($l in @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)) { $listeners += [pscustomobject]@{ Proto = 'TCP'; Port = [int]$l.LocalPort; Addr = [string]$l.LocalAddress; ProcId = [int]$l.OwningProcess } }
    foreach ($l in @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue)) { $listeners += [pscustomobject]@{ Proto = 'UDP'; Port = [int]$l.LocalPort; Addr = [string]$l.LocalAddress; ProcId = [int]$l.OwningProcess } }
    # loopback only cannot be reached from outside; 49152 and up are Windows' dynamic ports (RPC, replies)
    $listeners = @($listeners | Where-Object { $_.Addr -ne '127.0.0.1' -and $_.Addr -ne '::1' -and $_.Port -lt 49152 })
    $openToSubs = 0
    foreach ($g in @($listeners | Group-Object Proto, Port, ProcId | Sort-Object { $_.Group[0].Proto }, { $_.Group[0].Port })) {
        $l = $g.Group[0]
        $proc = Get-Process -Id $l.ProcId -ErrorAction SilentlyContinue
        $who = if ($proc) { $proc.ProcessName } else { "pid $($l.ProcId)" }
        $path = if ($proc) { [string]$proc.Path } else { '' }
        $addrs = (@($g.Group | Select-Object -ExpandProperty Addr -Unique) -join ', ')
        $what = "$($l.Proto) $($l.Port) $who ($addrs)"
        if ($l.Proto -eq 'TCP' -and @($Locked | Where-Object { $_.Port -eq $l.Port }).Count) { Add-Check 'INFO' $what 'closed on purpose (T063)'; continue }
        $parts = @()
        $subsOpen = $false
        foreach ($pf in $profilesInUse) {
            $blk = @(Find-Rule $blocks $l.Proto $l.Port $who $path $pf)
            $allow = @(Find-Rule $table $l.Proto $l.Port $who $path $pf)
            if ($blk.Count) { $parts += "${pf}: CLOSED by $(Format-Rules $blk)" }
            elseif ($allow.Count) { $parts += "${pf}: open by $(Format-Rules $allow)"; if ($pf -eq $SubscriberType) { $subsOpen = $true } }
            else { $parts += "${pf}: closed (no allow rule)" }
        }
        $isPortal = ($l.Proto -eq 'TCP' -and $who -eq 'nginx' -and @($PortalPorts) -contains $l.Port)
        if ($subsOpen -and -not $isPortal) { $openToSubs++; Add-Check 'WARN' $what ($parts -join ' | ') }
        else { Add-Check 'INFO' $what ($parts -join ' | ') }
    }
    $pingRules = @($table.Values | Where-Object {
        (-not $_.Package) -and ($_.Protocol -eq 'ICMPv4' -or $_.Protocol -eq '1') -and ($_.Profile -eq 'Any' -or $_.Profile -match $SubscriberType)
    })
    if ($pingRules.Count) { Add-Check 'INFO' "Ping from the subscribers side ($SubscriberType)" "answered: $(Format-Rules $pingRules)" }
    else { Add-Check 'INFO' "Ping from the subscribers side ($SubscriberType)" 'not answered once the firewall is on there (no ICMPv4 allow rule); the portal does not need it' }
    $pubState = if (Test-ProfileOn $SubscriberType) { 'on now' } else { 'off now: this is what it would do once on' }
    Add-Check 'INFO' 'Reading the list' "open/CLOSED = what the firewall does on that network type when it is on. $SubscriberType = the subscribers side ($pubState); Private = the NAS side (left as it is)"
    if ($openToSubs) { Add-Check 'WARN' 'Open to the subscribers besides the portal' "$openToSubs listener(s) above (WARN lines); each needs a decision" }
    else { Add-Check 'PASS' 'Open to the subscribers' "the portal only (TCP $($PortalPorts -join ', ') by nginx), once the $SubscriberType firewall is on" }

    # ------------------------------------------------------------ 6. result
    Write-Step '6. Now'
    foreach ($lk in $Locked) {
        $b = Get-NetFirewallRule -DisplayName $lk.Name -ErrorAction SilentlyContinue
        if ($b -and $b.Enabled -eq 'True' -and $b.Action -eq 'Block') { Add-Check 'PASS' "Port $($lk.Port) closed to the network" "'$($lk.Name)'" }
        elseif ($Apply) { Add-Check 'FAIL' "Port $($lk.Port) closed to the network" 'the block rule is missing or off' }
        else { Add-Check 'INFO' "Port $($lk.Port) not closed by this script yet" $(if ($Undo) { 'undone' } else { 'run with -Apply' }) }
    }
    $havePub = @($PublicBlocks | Where-Object { Get-NetFirewallRule -DisplayName $_.Name -ErrorAction SilentlyContinue }).Count
    if ($havePub -eq $PublicBlocks.Count) { Add-Check 'PASS' "Closures for the subscribers side ($SubscriberType)" "$havePub of $($PublicBlocks.Count) block rules in place" }
    elseif ($Apply) { Add-Check 'FAIL' "Closures for the subscribers side ($SubscriberType)" "$havePub of $($PublicBlocks.Count) block rules in place" }
    else { Add-Check 'INFO' "Closures for the subscribers side ($SubscriberType)" "$havePub of $($PublicBlocks.Count) block rules in place$(if ($Undo) { ' (undone)' } else { ' - run with -Apply' })" }
    if (Test-ProfileOn $SubscriberType) { Add-Check 'PASS' "Firewall on for $SubscriberType (subscribers)" 'the rules above apply' }
    elseif ($Apply -and $TurnOnPublic) { Add-Check 'FAIL' "Firewall on for $SubscriberType (subscribers)" 'still off - see section 4' }
    else { Add-Check 'INFO' "Firewall for $SubscriberType (subscribers) is still off" $(if ($Undo) { 'put back as it was' } else { 'no rule applies there until -Apply -TurnOnPublic' }) }
    foreach ($port in $PortalPorts) {
        $open = @(Get-PortRules $port 'Allow' | Where-Object { $_.Enabled -eq 'True' })
        # a block rule for the program "System" (http.sys, IIS) never touches nginx
        $blocked = @(Get-PortRules $port 'Block' | Where-Object { $_.Enabled -eq 'True' -and (Get-RuleProgram $_) -ne 'System' })
        if ($blocked.Count) { Add-Check 'FAIL' "Port $port (portal) is blocked" (($blocked | ForEach-Object { $_.DisplayName }) -join ', ') }
        elseif ($port -eq 80 -and $port -ne $PublicPort) { Add-Check 'INFO' 'Port 80' 'IIS until Phase 5 (closed to the subscribers by the IIS rule); the portal moves here in Phase 5 with an allow rule for nginx' }
        elseif ($open.Count) { Add-Check 'PASS' "Port $port (portal) still open" (($open | ForEach-Object { "$($_.DisplayName) [$($_.Profile)]" }) -join ', ') }
        else { Add-Check 'WARN' "Port $port (portal) has no allow rule" 'install.ps1 opens it' }
    }
    Add-Check 'INFO' 'The real test' "from a phone: the portal (http://<server>:$PublicPort) opens; :8096, :81, :8080 and :80 do not (T065)"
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
