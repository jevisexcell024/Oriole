<#
  Removes the Oriole Exam Browser from this computer.
    - installed for all users:   run as Administrator
    - installed with -CurrentUser: run with -CurrentUser (no administrator needed)
  The student's saved data lives in the user's profile (AppData\Roaming\Oriole Exam Browser) and is left alone,
  so answers that have not been sent yet are not lost - add -RemoveData only when you are sure nothing is waiting to be sent.
#>
param(
  [string]$Target,
  [switch]$CurrentUser,
  [switch]$RemoveData
)
$ErrorActionPreference = "Stop"

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $CurrentUser -and -not $isAdmin) { throw "Run this as Administrator, or add -CurrentUser if it was installed just for your own account." }
if (-not $Target) {
  $Target = if ($CurrentUser) { Join-Path $env:LOCALAPPDATA "Programs\Oriole Exam Browser" } else { Join-Path $env:ProgramFiles "Oriole Exam Browser" }
}
$classesKey = if ($CurrentUser) { "HKCU:\SOFTWARE\Classes\oriole" } else { "HKLM:\SOFTWARE\Classes\oriole" }
$desktop = if ($CurrentUser) { [Environment]::GetFolderPath("Desktop") } else { [Environment]::GetFolderPath("CommonDesktopDirectory") }

Get-Process -Name "Oriole Exam Browser" -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path $Target) { Remove-Item $Target -Recurse -Force }
Remove-Item $classesKey -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $desktop "Oriole Exam Browser.lnk") -Force -ErrorAction SilentlyContinue

if ($RemoveData) {
  $profiles = if ($CurrentUser) { @($env:USERPROFILE) } else { Get-ChildItem "C:\Users" -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName } }
  foreach ($p in $profiles) { Remove-Item (Join-Path $p "AppData\Roaming\Oriole Exam Browser") -Recurse -Force -ErrorAction SilentlyContinue }
}
Write-Host "Removed the Oriole Exam Browser."
