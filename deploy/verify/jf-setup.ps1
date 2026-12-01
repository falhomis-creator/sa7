<#
.SYNOPSIS
  Sa7 Portal - create the restricted "sa7-portal" Jellyfin account and the portal API key (task T006).

.DESCRIPTION
  Asks for a Jellyfin ADMIN name and password with PowerShell's Read-Host (the password is typed
  hidden), hands them only to deploy\verify\jf-setup.mjs for this one run, and clears them after.
  Nothing typed here is saved. The results (portal token, user id, password, API key) go to .env.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\verify\jf-setup.ps1
#>
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $Root
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

Write-Host ''
Write-Host 'Jellyfin admin sign-in (used only for this setup, not saved)' -ForegroundColor Cyan
$user = Read-Host 'Jellyfin ADMIN user name'
$secure = Read-Host 'Password (hidden)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $env:SA7_JF_ADMIN_USER = $user
    $env:SA7_JF_ADMIN_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}
try {
    & node deploy\verify\jf-setup.mjs
    $code = $LASTEXITCODE
} finally {
    Remove-Item Env:SA7_JF_ADMIN_USER, Env:SA7_JF_ADMIN_PASSWORD -ErrorAction SilentlyContinue
}
exit $code
