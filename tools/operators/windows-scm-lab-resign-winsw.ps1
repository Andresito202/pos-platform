#requires -Version 5.1
<#
.SYNOPSIS
  Lab-only renewal of Camacho POS SCM LAB ONLY Authenticode on the installed WinSW wrapper.
.DESCRIPTION
  Does NOT enable commercial Authenticode (RT-009-B remains blocked).
  Creates a fresh lab code-signing certificate, trusts it only on this disposable VM
  (LocalMachine Root + TrustedPublisher), re-signs CamachoPOSLocalService.exe, prefers
  an RFC3161 timestamp, then prints the new thumbprint/SHA-256 pins that must be
  committed together in windows-scm-lab-winsw-pins.mjs and the operator scripts.

  Never disables Authenticode validation. Never accepts Invalid/UnknownError signatures.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$LabRoot,
  [datetime]$NotAfter = ([DateTime]::UtcNow.AddYears(1)),
  [switch]$Apply
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Must([bool]$ok, [string]$code) {
  if (-not $ok) { throw $code }
}

$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
Must ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) 'ELEVATED_ADMIN_REQUIRED'
Must ($env:OS -eq 'Windows_NT') 'WINDOWS_REQUIRED'

$computer = Get-CimInstance Win32_ComputerSystem
Must ((($computer.Manufacturer + ' ' + $computer.Model) -match '(?i)virtual|hyper-v|vmware|qemu|kvm|virtualbox')) 'DISPOSABLE_VM_ONLY'

$lab = [IO.Path]::GetFullPath($LabRoot).TrimEnd('\')
Must ($lab -match '(?i)^C:\\CamachoPosScmLab\\[0-9a-f]{32}$') 'LAB_ROOT_PATTERN_REJECTED'
$exe = Join-Path $lab 'service\CamachoPOSLocalService.exe'
Must (Test-Path -LiteralPath $exe -PathType Leaf) 'WINSW_WRAPPER_MISSING'

$svc = Get-CimInstance Win32_Service -Filter "Name='CamachoPOSLocalService'"
Must ($null -ne $svc -and $svc.State -eq 'Stopped') 'SCM_MUST_BE_STOPPED'

$before = Get-AuthenticodeSignature -LiteralPath $exe
$beforeHash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToUpperInvariant()
Write-Host ("BEFORE_STATUS=" + $before.Status)
Write-Host ("BEFORE_SHA256=" + $beforeHash)

if (-not $Apply) {
  Write-Host 'PRECHECK=PASS'
  Write-Host 'RUN_WITH_APPLY=REQUIRED'
  exit 2
}

$admins = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$unlock = Get-Acl -LiteralPath $exe
$unlock.SetAccessRuleProtection($true, $false)
@($unlock.Access) | ForEach-Object { [void]$unlock.RemoveAccessRule($_) }
$unlock.SetOwner($admins)
$unlock.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($admins, 'FullControl', 'Allow'))
$unlock.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($system, 'FullControl', 'Allow'))
Set-Acl -LiteralPath $exe -AclObject $unlock

$cert = New-SelfSignedCertificate `
  -Type CodeSigningCert `
  -Subject 'CN=Camacho POS SCM LAB ONLY' `
  -CertStoreLocation 'Cert:\LocalMachine\My' `
  -NotAfter $NotAfter `
  -KeyExportPolicy Exportable `
  -HashAlgorithm SHA256 `
  -KeyLength 2048 `
  -Provider 'Microsoft Enhanced RSA and AES Cryptographic Provider'

function Add-ToStore([string]$storeName, $c) {
  $store = [Security.Cryptography.X509Certificates.X509Store]::new($storeName, 'LocalMachine')
  $store.Open('ReadWrite')
  try {
    if (-not ($store.Certificates | Where-Object Thumbprint -eq $c.Thumbprint)) {
      $store.Add($c)
    }
  } finally {
    $store.Close()
  }
}
Add-ToStore 'Root' $cert
Add-ToStore 'TrustedPublisher' $cert

$timestampUsed = $false
foreach ($ts in @('http://timestamp.digicert.com', 'http://timestamp.acs.microsoft.com')) {
  try {
    $signed = Set-AuthenticodeSignature -LiteralPath $exe -Certificate $cert -TimestampServer $ts -HashAlgorithm SHA256 -ErrorAction Stop
    if ($signed.Status -eq 'Valid' -or $null -ne $signed.TimeStamperCertificate) {
      $timestampUsed = $true
      break
    }
  } catch {
    # try next timestamp authority
  }
}
if (-not $timestampUsed) {
  [void](Set-AuthenticodeSignature -LiteralPath $exe -Certificate $cert -HashAlgorithm SHA256 -ErrorAction Stop)
}

$after = Get-AuthenticodeSignature -LiteralPath $exe
Must ($after.Status -eq 'Valid') 'WINSW_SIGNATURE_NOT_VALID_AFTER_RESIGN'
Must ($null -ne $after.SignerCertificate) 'WINSW_SIGNER_MISSING_AFTER_RESIGN'
Must ($after.SignerCertificate.Thumbprint -eq $cert.Thumbprint) 'WINSW_SIGNER_THUMBPRINT_MISMATCH'

$svcSid = ([Security.Principal.NTAccount]'NT SERVICE\CamachoPOSLocalService').Translate([type]'System.Security.Principal.SecurityIdentifier')
$acl = Get-Acl -LiteralPath $exe
$acl.SetAccessRuleProtection($true, $false)
@($acl.Access) | ForEach-Object { [void]$acl.RemoveAccessRule($_) }
$acl.SetOwner($admins)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($admins, 'FullControl', 'Allow'))
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($system, 'FullControl', 'Allow'))
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($svcSid, 'ReadAndExecute', 'Allow'))
Set-Acl -LiteralPath $exe -AclObject $acl

$afterHash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToUpperInvariant()
Write-Host ("AFTER_STATUS=" + $after.Status)
Write-Host ("AFTER_SHA256=" + $afterHash)
Write-Host ("LAB_SIGNER_THUMBPRINT=" + $cert.Thumbprint)
Write-Host ("LAB_SIGNER_NOT_AFTER=" + $cert.NotAfter.ToUniversalTime().ToString('o'))
Write-Host ("TIMESTAMP_USED=" + $timestampUsed)
Write-Host 'UPDATE_PINS=windows-scm-lab-winsw-pins.mjs,windows-scm-lab-provision.ps1,windows-scm-lab-gate.ps1,windows-scm-five-stage.ps1'
Write-Host 'SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN=ACTIVE'
