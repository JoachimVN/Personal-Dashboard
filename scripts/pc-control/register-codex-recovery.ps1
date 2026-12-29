# One on-demand, limited, interactive-token task. No new listening port or
# credential. Run once as the desktop account (the existing Pi bridge can
# trigger it using its already-authorized Windows SSH connection).
$ErrorActionPreference = 'Stop'
$account = "$env:USERDOMAIN\$env:USERNAME"
$worker = Join-Path $PSScriptRoot 'codex-recovery-desktop.ps1'
$action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe" `
  -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -File "{0}" -Action work' -f $worker)
$principal = New-ScheduledTaskPrincipal -UserId $account -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 1) `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName 'Personal Dashboard - Codex Recovery' -Action $action -Principal $principal `
  -Settings $settings -Description 'On-demand owner-only dashboard bridge to installed Auto Resume MCP controls' -Force | Out-Null
Write-Output 'Codex recovery desktop bridge registered (on-demand only).'
