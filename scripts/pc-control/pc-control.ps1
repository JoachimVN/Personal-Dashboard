# Forced command for the Pi's power-only SSH key (see README.md in this folder).
# Installed to C:\ProgramData\pc-control\ (writable by Administrators/SYSTEM only) by
# windows-setup-ssh.ps1. sshd runs it for every login with that key, whatever command the
# client asked for; the requested command arrives in $env:SSH_ORIGINAL_COMMAND.
#
# Commands: status | shutdown | restart | shutdown --dry-run | restart --dry-run
# Must run on Windows PowerShell 5.1 (the SSH default shell).

$ErrorActionPreference = 'Stop'
$logPath = Join-Path $PSScriptRoot 'pc-control.log'

function Write-Log([string]$message) {
  $client = ($env:SSH_CLIENT -split ' ')[0]
  $line = '{0} {1} {2}' -f (Get-Date -Format 'yyyy-MM-ddTHH:mm:ssK'), $client, $message
  Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8
}

function Write-Json($object) {
  $object | ConvertTo-Json -Compress -Depth 4
}

$request = "$env:SSH_ORIGINAL_COMMAND".Trim()
$parts = @($request -split '\s+' | Where-Object { $_ })
$verb = if ($parts.Count -gt 0) { $parts[0].ToLowerInvariant() } else { '' }
$dryRun = $parts -contains '--dry-run'

switch ($verb) {
  'status' {
    $os = Get-CimInstance Win32_OperatingSystem
    $consoleUser = (Get-CimInstance Win32_ComputerSystem).UserName
    $locked = [bool](Get-Process -Name LogonUI -ErrorAction SilentlyContinue)
    Write-Json ([ordered]@{
      ok          = $true
      host        = $env:COMPUTERNAME
      bootTime    = $os.LastBootUpTime.ToUniversalTime().ToString('o')
      uptimeSec   = [int]((Get-Date) - $os.LastBootUpTime).TotalSeconds
      consoleUser = $consoleUser
      # LogonUI runs while the lock or sign-in screen is shown.
      locked      = $locked
    })
    exit 0
  }
  { $_ -in 'shutdown', 'restart' } {
    # /t 0 and no /f: a delay above 0 makes shutdown.exe force-close apps, and /f does too.
    # Without them, an app with unsaved work can block the shutdown instead of losing data.
    $flag = if ($verb -eq 'shutdown') { '/s' } else { '/r' }
    $shutdownArgs = @($flag, '/t', '0', '/d', 'p:0:0', '/c', 'Requested from the Raspberry Pi')
    if ($dryRun) {
      Write-Log "$verb (dry run)"
      Write-Json ([ordered]@{ ok = $true; dryRun = $true; command = "shutdown.exe $($shutdownArgs -join ' ')" })
      exit 0
    }
    Write-Log $verb
    & shutdown.exe @shutdownArgs
    $code = $LASTEXITCODE
    Write-Json ([ordered]@{ ok = ($code -eq 0); action = $verb; exitCode = $code })
    exit $code
  }
  default {
    Write-Log "rejected: '$request'"
    Write-Json ([ordered]@{ ok = $false; error = 'unknown command'; allowed = @('status', 'shutdown', 'restart') })
    exit 2
  }
}
