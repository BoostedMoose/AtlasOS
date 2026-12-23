# Starts AtlasOS with the computer on Windows, before anyone signs in: a scheduled task under your own account, without
# administrator rights for AtlasOS itself. Run it in a normal PowerShell; Windows asks for administrator rights once.
#   powershell -ExecutionPolicy Bypass -File .\boot-start.ps1            set it up
#   powershell -ExecutionPolicy Bypass -File .\boot-start.ps1 -NoPassword   the same without your Windows password,
#        e.g. if you only know the PIN: network drives are then missing until you sign in
#   powershell -ExecutionPolicy Bypass -File .\boot-start.ps1 -Status    show what is set up
#   powershell -ExecutionPolicy Bypass -File .\boot-start.ps1 -Remove    take it away again
# It starts and stops nothing now; it takes effect at the next start of the computer.
param([switch]$Remove, [switch]$NoPassword, [switch]$Status, [string]$User = "$env:USERDOMAIN\$env:USERNAME", [switch]$Elevated)
$ErrorActionPreference = 'Stop'
$task = 'AtlasOS at boot'
$root = $PSScriptRoot
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$entry = "conhost.exe --headless cmd.exe /c call `"$root\start-signin.cmd`""

if ($Status) {
  $t = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  if ($t) { $i = $t | Get-ScheduledTaskInfo; "Start with the computer: on ($($t.State)), account $($t.Principal.UserId), last run $($i.LastRunTime), result $($i.LastTaskResult)" }
  else { 'Start with the computer: off (or not visible without administrator rights)' }
  "Start at sign-in: $((Get-ItemProperty $run).AtlasOS)"
  exit 0
}

if (-not $Elevated) {
  # the startup entry is changed here, in the account that uses AtlasOS; only the task needs the rights
  $a = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Elevated -User `"$User`""
  if ($Remove) { $a += ' -Remove' }
  if ($NoPassword) { $a += ' -NoPassword' }
  try { $p = Start-Process powershell.exe -Verb RunAs -ArgumentList $a -PassThru -Wait }
  catch { Write-Host "Nothing was changed: $($_.Exception.Message)"; exit 1 }
  if ($p.ExitCode -ne 0) { Write-Host 'Nothing was changed.'; exit 1 }
  if ($Remove) { Write-Host 'AtlasOS no longer starts with the computer. It still starts at the sign-in.'; exit 0 }
  # both starts must know of each other, or two servers would work on the same data
  Set-ItemProperty $run -Name AtlasOS -Value $entry
  Write-Host 'Done. From the next restart on, AtlasOS starts with the computer.'
  exit 0
}

try {
  if ($Remove) {
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $task -Confirm:$false }
    exit 0
  }
  $node = Join-Path $root '.tools\node\node.exe'
  if (-not (Test-Path $node)) { $node = (Get-Command node.exe).Source }
  $settings = @{
    TaskName    = $task
    Description = 'Starts AtlasOS with the computer, before anyone signs in. Set up and removed with boot-start.ps1 in its folder.'
    Action      = New-ScheduledTaskAction -Execute $node -Argument 'apps\server\src\modules\autostart\boot.ts' -WorkingDirectory $root
    Trigger     = New-ScheduledTaskTrigger -AtStartup
    # without these Windows would end it after three days and run it at low priority
    Settings    = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -Priority 5 -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Force       = $true
  }
  if ($NoPassword) {
    $who = New-ScheduledTaskPrincipal -UserId $User -LogonType S4U -RunLevel Limited
    Register-ScheduledTask @settings -Principal $who | Out-Null
    exit 0
  }
  Write-Host "AtlasOS is to start with the computer as $User."
  Write-Host 'Windows needs the password of this account for that (not the PIN). Windows keeps it, AtlasOS does not see it.'
  Write-Host 'Not known? Close this window and run the script with -NoPassword.'
  Write-Host ''
  foreach ($try in 1..3) {
    $secret = Read-Host 'Windows password (empty: cancel)' -AsSecureString
    if ($secret.Length -eq 0) { exit 1 }
    $plain = (New-Object System.Net.NetworkCredential '', $secret).Password
    try { Register-ScheduledTask @settings -User $User -Password $plain -RunLevel Limited | Out-Null; exit 0 }
    catch { Write-Host "Windows did not accept it: $($_.Exception.Message)" -ForegroundColor Yellow }
    finally { $plain = $null }
  }
} catch { Write-Host $_.Exception.Message -ForegroundColor Red }
Read-Host 'Nothing was set up. Press Enter' | Out-Null
exit 1
