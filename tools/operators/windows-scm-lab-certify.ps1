#requires -Version 5.1
<#
.SYNOPSIS
  Consolidated LOCAL-04 laboratory SCM certification entry point.
.DESCRIPTION
  Phases: Status | Remint | Enroll | Physical | All.
  Never calls commercial Install, NSIS, or assertWindowsScmCommercialCertification.
  Lab outputs stay under C:\CamachoPosScmLab\<32hex>\ and commercial_ready remains false.
.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\operators\windows-scm-lab-certify.ps1 `
    -LabRoot 'C:\CamachoPosScmLab\<32hex>' -IsolatedRuntime 'C:\CamachoPosScmLab\<32hex>\runtimes\<guid>' -Phase All -Apply
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$LabRoot,
  [string]$IsolatedRuntime,
  [ValidateSet('Status','Remint','Enroll','Physical','All')][string]$Phase='All',
  [switch]$Apply,
  [switch]$RunPhysical
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'windows-scm-lab-binding.ps1')
$repo=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$node='C:\Program Files\nodejs\node.exe'
$git='C:\Program Files\Git\cmd\git.exe'
$gate='SCM_COMMERCIAL_CHANNEL_IDENTITY_INTEROP_NOT_PROVEN'
function Must([bool]$ok,[string]$code){ if(-not $ok){ throw $code } }
function Say([string]$k,[string]$v){ Write-Host ($k+'='+$v) }
function Seal-LabManagedProvision([string]$Path,[string]$OperatorSid,[string]$ServiceSid){
  # remint/writeManifestPair creates provision JSON with inherited DACLs.
  # read-managed requires AreAccessRulesProtected + Administrators/SYSTEM owner.
  Must (Test-Path -LiteralPath $Path -PathType Leaf) ('MANAGED_PROVISION_MISSING:'+[IO.Path]::GetFileName($Path))
  $admins=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
  $system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
  $acl=[Security.AccessControl.FileSecurity]::new()
  $acl.SetOwner($admins)
  $acl.SetAccessRuleProtection($true,$false)
  foreach($sid in @($system,$admins)){
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow'))
  }
  foreach($sid in @([Security.Principal.SecurityIdentifier]::new($OperatorSid),[Security.Principal.SecurityIdentifier]::new($ServiceSid))){
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'ReadAndExecute','Allow'))
  }
  Set-Acl -LiteralPath $Path -AclObject $acl -ErrorAction Stop
  $stream=[IO.File]::Open($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
  try{
    $chk=$stream.GetAccessControl()
    Must ($chk.AreAccessRulesProtected) ('MANAGED_PROVISION_INHERITANCE_OPEN:'+[IO.Path]::GetFileName($Path))
    Must ($chk.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq 'S-1-5-32-544') ('MANAGED_PROVISION_OWNER_REJECTED:'+[IO.Path]::GetFileName($Path))
  }finally{ $stream.Dispose() }
}
function Invoke-NodeExitCode([string[]]$NodeArgs){
  # Native stderr under ErrorActionPreference=Stop becomes a terminating error even
  # when the caller expects a non-zero exit (commercial preflight reject of lab paths).
  $prev=$ErrorActionPreference
  $ErrorActionPreference='Continue'
  try{
    & $node @NodeArgs 2>$null | Out-Null
    return [int]$LASTEXITCODE
  }finally{ $ErrorActionPreference=$prev }
}

try {
  Write-Host '=== CAMACHO POS | SCM LAB CERTIFY (LOCAL-04) ==='
  Must ($env:OS -eq 'Windows_NT') 'WINDOWS_REQUIRED'
  Must ([Environment]::Is64BitOperatingSystem) 'WINDOWS_X64_REQUIRED'
  $machine=Get-CimInstance Win32_ComputerSystem
  Must (($machine.Manufacturer+' '+$machine.Model) -match '(?i)virtual|hyper-v|vmware|virtualbox|qemu|kvm') 'VM_REQUIRED'
  $admin=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  Must ($admin.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) 'ELEVATED_ADMIN_REQUIRED'
  Must (Test-Path -LiteralPath $node -PathType Leaf) 'NODE_MISSING'
  Must (Test-Path -LiteralPath $git -PathType Leaf) 'GIT_MISSING'

  $lab=[IO.Path]::GetFullPath($LabRoot).TrimEnd('\')
  Must ($lab -match '(?i)^C:\\CamachoPosScmLab\\[0-9a-f]{32}$') 'LAB_ROOT_PATTERN_REJECTED'
  Must (Test-Path -LiteralPath $lab -PathType Container) 'LAB_ROOT_NOT_FOUND'

  $branch=(& $git -C $repo branch --show-current).Trim()
  Must (Test-WindowsScmLabAuthorizedBranch $branch) 'WRONG_BRANCH'
  Must (@(& $git -C $repo status --porcelain).Count -eq 0) 'WORKTREE_NOT_CLEAN'
  $head=(& $git -C $repo rev-parse HEAD).Trim()
  Say 'HEAD' $head
  Say 'BRANCH' $branch
  Say 'LAB_ROOT' $lab
  Say 'commercial_ready' 'false'
  Say $gate 'ACTIVE'

  $idFile=Join-Path $lab 'scm-lab-identity.json'
  Must (Test-Path -LiteralPath $idFile -PathType Leaf) 'SCM_LAB_IDENTITY_MISSING'
  $identity=Get-Content -LiteralPath $idFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $installationId=[string]$identity.installation_id
  $deviceId=[string]$identity.device_id
  Must ($installationId -match '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') 'INSTALLATION_ID_INVALID'
  Must ($deviceId -match '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') 'DEVICE_ID_INVALID'

  $desktopProvision=Join-Path $lab 'desktop\desktop-provision.json'
  $serviceProvision=Join-Path $lab 'service\service-provision.json'
  $receiverPublic=Join-Path $lab 'desktop\private\receiver-public.json'
  $signerPublic=Join-Path $lab 'results\service-signer-public.json'
  $serviceResult=Join-Path $lab 'results\service-physical.json'

  if($Phase -eq 'Status'){
    & powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'windows-scm-lab-gate.ps1') -Mode Status -LabRoot $lab
    if($LASTEXITCODE -ne 0){ exit $LASTEXITCODE }
    # Isolation: commercial preflight must reject lab paths.
    $commercialReject=Invoke-NodeExitCode @((Join-Path $PSScriptRoot 'scm-provision-preflight.mjs'),$serviceProvision,$desktopProvision)
    Must ($commercialReject -ne 0) 'COMMERCIAL_PREFLIGHT_MUST_REJECT_LAB'
    Say 'ISOLATION' 'COMMERCIAL_PREFLIGHT_REJECTS_LAB'
    Say 'SCM_LAB_STATUS' 'READY_FOR_CERTIFY_PHASES'
    return
  }

  if(-not $Apply){
    Say 'PRECHECK' 'PASS'
    Say 'CHANGES' 'NONE'
    Say 'RUN_WITH_APPLY' 'REQUIRED'
    exit 2
  }

  # Enroll is explicit only: All remints existing enrollments then runs physical.
  $doRemint = ($Phase -eq 'Remint' -or $Phase -eq 'All')
  $doEnroll = ($Phase -eq 'Enroll')
  $doPhysical = ($Phase -eq 'Physical' -or $Phase -eq 'All' -or $RunPhysical)

  if($doEnroll){
    Must (-not [string]::IsNullOrWhiteSpace($IsolatedRuntime)) 'ISOLATED_RUNTIME_REQUIRED'
    & powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'windows-scm-lab-provision.ps1') `
      -LabRoot $lab -IsolatedRuntime $IsolatedRuntime -Apply -RunPhysical:$false
    Must ($LASTEXITCODE -eq 0) 'LAB_ENROLL_FAILED'
  }

  if($doRemint){
    Must (Test-Path -LiteralPath $receiverPublic -PathType Leaf) 'RECEIVER_PUBLIC_MISSING'
    Must (Test-Path -LiteralPath $signerPublic -PathType Leaf) 'SIGNER_PUBLIC_MISSING'
    & $node (Join-Path $PSScriptRoot 'scm-lab-remint-provisions.mjs') `
      $lab $receiverPublic $signerPublic $installationId $deviceId
    Must ($LASTEXITCODE -eq 0) 'LAB_REMINT_FAILED'
    & $node (Join-Path $PSScriptRoot 'scm-lab-provision-preflight.mjs') $serviceProvision $desktopProvision
    Must ($LASTEXITCODE -eq 0) 'LAB_PREFLIGHT_FAILED'
    # Isolation assert after remint
    $commercialReject=Invoke-NodeExitCode @((Join-Path $PSScriptRoot 'scm-provision-preflight.mjs'),$serviceProvision,$desktopProvision)
    Must ($commercialReject -ne 0) 'COMMERCIAL_PREFLIGHT_MUST_REJECT_LAB'
    Say 'REMINT' 'OK'
  }

  # Always reseal after remint/keep so read-managed accepts the pair.
  $operatorSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $serviceSid='S-1-5-80-2399233179-3901739178-3110492099-2767556519-659945569'
  Seal-LabManagedProvision $desktopProvision $operatorSid $serviceSid
  Seal-LabManagedProvision $serviceProvision $operatorSid $serviceSid
  Say 'MANAGED_PROVISION_ACL' 'SEALED'

  if($doPhysical){
    Must (-not [string]::IsNullOrWhiteSpace($IsolatedRuntime)) 'ISOLATED_RUNTIME_REQUIRED'
    # Dependency ACL repair for SCM token before physical rounds.
    # Prefer the sealed isolated payload (where one-shot actually runs vitest).
    $depRepo=Join-Path ([IO.Path]::GetFullPath($IsolatedRuntime).TrimEnd('\')) 'payload'
    Must (Test-Path -LiteralPath $depRepo -PathType Container) 'ISOLATED_PAYLOAD_MISSING'
    & powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'windows-scm-lab-dependency-acl.ps1') `
      -Repository $depRepo -LabRoot $lab -Apply
    Must ($LASTEXITCODE -eq 0) 'LAB_DEPENDENCY_ACL_FAILED'
    & powershell.exe -NoProfile -File (Join-Path $PSScriptRoot 'windows-scm-physical-one-shot.ps1') `
      -Run -LabRoot $lab -IsolatedRuntime $IsolatedRuntime `
      -DesktopProvision $desktopProvision -ServiceResult $serviceResult
    Must ($LASTEXITCODE -eq 0) 'LAB_PHYSICAL_FAILED'
    Say 'PHYSICAL' 'PASS'
  }

  if($Phase -eq 'All' -and -not $doEnroll -and $doRemint -and -not $doPhysical){
    # Remint-only All without enroll still asserts gate.
  }

  & $node (Join-Path $PSScriptRoot 'scm-lab-certify-report.mjs') $lab $head
  Say 'commercial_ready' 'false'
  Say $gate 'ACTIVE'
  Say 'SCM_LAB_CERTIFY' 'COMPLETE'
  Say 'COMMERCIAL_INSTALL' 'STILL_BLOCKED'
}
catch {
  Write-Host ('SCM_LAB_CERTIFY_REJECTED=' + $_.Exception.Message)
  Write-Host ($gate+'=ACTIVE')
  Write-Host 'commercial_ready=false'
  exit 2
}
