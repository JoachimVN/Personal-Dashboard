param(
  [switch]$StartNow
)

$ErrorActionPreference = 'Stop'
$taskName = 'Personal Dashboard'
$repoRoot = Split-Path -Parent $PSScriptRoot
$nodePath = (Get-Command node.exe -ErrorAction Stop).Source
$runnerPath = Join-Path $PSScriptRoot 'run-windows.ps1'
$shellPath = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
$userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
  throw "Task '$taskName' already exists. Inspect it before replacing or removing it."
}

$action = New-ScheduledTaskAction -Execute $shellPath -WorkingDirectory $repoRoot -Argument (
  '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -NodePath "{1}"' -f $runnerPath, $nodePath
)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
  -Principal $principal -Settings $settings -Description 'Run the local Personal Dashboard at login; restart after a failure.' | Out-Null

Write-Host "Installed '$taskName' for $userId at login."
Write-Host "Checkout: $repoRoot (re-run the installer if the checkout or Node moves)."
Write-Host 'Logs: server/.data/windows-startup.log'
if ($StartNow) {
  Start-ScheduledTask -TaskName $taskName
  Write-Host 'Started. Check http://localhost:4821/api/health and the startup log.'
}
