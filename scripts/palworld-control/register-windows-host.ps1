$ErrorActionPreference = 'Stop'
$account = (Get-CimInstance Win32_ComputerSystem -Property UserName).UserName
if (!$account) { throw 'Sign in to the Windows desktop once to register the Palworld worker.' }
$worker = Join-Path $PSScriptRoot 'windows-host.ps1'
$action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -Argument ('-NoProfile -NonInteractive -STA -WindowStyle Hidden -File "{0}" work' -f $worker)
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $account
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 35) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Personal Dashboard - Palworld Host' -Action $action -Principal $principal `
  -Trigger $trigger -Settings $settings -Force | Out-Null
