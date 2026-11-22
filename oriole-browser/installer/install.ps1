<#
  Installs the Oriole Exam Browser on this computer, from the folder that `npm run pack` makes (release\win-unpacked).

  For lab computers (as Administrator; also works from Group Policy / a deployment tool):

      powershell -ExecutionPolicy Bypass -File install.ps1 -Source "\\server\share\win-unpacked"

  Just for the account you are signed in as - no administrator needed (handy for testing on your own computer):

      powershell -ExecutionPolicy Bypass -File install.ps1 -CurrentUser

  What it does:
    1. Copies the app to C:\Program Files\Oriole Exam Browser   (-CurrentUser: %LOCALAPPDATA%\Programs\Oriole Exam Browser)
    2. Registers the oriole:// link, so the "Open in the Oriole Exam Browser" button on the check-in page starts it
    3. Puts an "Oriole Exam Browser" shortcut on the desktop (everyone's desktop; -CurrentUser: yours only)

  Run it again to update: it replaces the files.
#>
param(
  [string]$Source = (Join-Path $PSScriptRoot "..\release\win-unpacked"),
  [string]$Target,
  [switch]$CurrentUser
)
$ErrorActionPreference = "Stop"

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $CurrentUser -and -not $isAdmin) { throw "Run this as Administrator, or add -CurrentUser to install it just for your own account (no administrator needed)." }
if (-not $Target) {
  $Target = if ($CurrentUser) { Join-Path $env:LOCALAPPDATA "Programs\Oriole Exam Browser" } else { Join-Path $env:ProgramFiles "Oriole Exam Browser" }
}
$classesKey = if ($CurrentUser) { "HKCU:\SOFTWARE\Classes\oriole" } else { "HKLM:\SOFTWARE\Classes\oriole" }
$desktop = if ($CurrentUser) { [Environment]::GetFolderPath("Desktop") } else { [Environment]::GetFolderPath("CommonDesktopDirectory") }

$exeName = "Oriole Exam Browser.exe"
if (-not (Test-Path (Join-Path $Source $exeName))) { throw "Could not find '$exeName' in '$Source'. Build the app first (npm run pack) or give -Source the right folder." }
if (-not (Test-Path (Join-Path $Source "resources\config.json"))) { throw "'$Source\resources\config.json' is missing - the app was built without its config.json." }

# 1. the files (close the app first if it is running)
Get-Process -Name "Oriole Exam Browser" -ErrorAction SilentlyContinue | Stop-Process -Force
if (Test-Path $Target) { Remove-Item $Target -Recurse -Force }
New-Item -ItemType Directory -Path $Target -Force | Out-Null
Copy-Item -Path (Join-Path $Source "*") -Destination $Target -Recurse -Force
$exe = Join-Path $Target $exeName

# 2. the oriole:// link
New-Item -Path $classesKey -Force | Out-Null
Set-ItemProperty -Path $classesKey -Name "(default)" -Value "URL:Oriole Exam Browser"
Set-ItemProperty -Path $classesKey -Name "URL Protocol" -Value ""
New-Item -Path "$classesKey\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$classesKey\shell\open\command" -Name "(default)" -Value ('"{0}" "%1"' -f $exe)

# 3. the desktop shortcut
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut((Join-Path $desktop "Oriole Exam Browser.lnk"))
$lnk.TargetPath = $exe
$lnk.WorkingDirectory = $Target
$lnk.Description = "Oriole Exam Browser"
$lnk.Save()

Write-Host "Installed the Oriole Exam Browser to $Target ($(if ($CurrentUser) { 'for your account only' } else { 'for all users' }))"
