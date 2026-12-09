#Requires -RunAsAdministrator
# One-time setup so the Raspberry Pi can reach this PC over SSH (see README.md in this folder).
# Run from an elevated PowerShell. Safe to re-run: it rewrites the same files and rules.
#
# - Installs and enables the Windows OpenSSH server (starts at boot, before anyone logs in)
# - Key-only auth, no password logins, no forwarding, only this Windows user
# - Two Pi keys, each usable only from the Pi's addresses:
#     admin key  -> normal shell
#     power key  -> forced to pc-control.ps1 (status / shutdown / restart only)
# - Firewall: TCP 22 open to the Pi's addresses only (the default any-address rule is disabled)
# - Tailscale "run unattended", so the tailnet is up before login too
param(
  [string[]]$PiAddresses = @('100.90.108.25', '10.9.94.24'),
  [string]$UserName = $env:USERNAME,
  [Parameter(Mandatory)][string]$AdminPublicKey,
  [Parameter(Mandatory)][string]$PowerPublicKey
)

$ErrorActionPreference = 'Stop'
$sshDir = Join-Path $env:ProgramData 'ssh'
$controlDir = Join-Path $env:ProgramData 'pc-control'
$adminsSid = '*S-1-5-32-544'
$systemSid = '*S-1-5-18'

function Step([string]$text) { Write-Host "`n== $text" -ForegroundColor Cyan }

function Assert-PublicKey([string]$key) {
  if ($key -notmatch '^ssh-ed25519 [A-Za-z0-9+/=]+( \S+)?$') { throw "Not an ed25519 public key: $key" }
}
Assert-PublicKey $AdminPublicKey
Assert-PublicKey $PowerPublicKey

Step 'OpenSSH server capability'
$cap = Get-WindowsCapability -Online -Name 'OpenSSH.Server*' | Select-Object -First 1
if (-not $cap) { throw 'OpenSSH.Server capability not found on this Windows build.' }
if ($cap.State -ne 'Installed') {
  Add-WindowsCapability -Online -Name $cap.Name | Out-Null
}
Write-Host "$($cap.Name): installed"

# The service writes a default sshd_config and host keys on its first start.
if (-not (Test-Path (Join-Path $sshDir 'ssh_host_ed25519_key.pub'))) {
  Start-Service sshd
  Start-Sleep -Seconds 2
  Stop-Service sshd
}

Step 'sshd_config'
$configPath = Join-Path $sshDir 'sshd_config'
$backupPath = "$configPath.bak-$(Get-Date -Format yyyyMMdd-HHmmss)"
Copy-Item $configPath $backupPath
$config = @"
# Managed by Personal-Dashboard scripts/pc-control/windows-setup-ssh.ps1. Re-run it to change.
Port 22
PubkeyAuthentication yes
PasswordAuthentication no
PermitEmptyPasswords no
KbdInteractiveAuthentication no
AllowUsers $($UserName.ToLowerInvariant())
AllowTcpForwarding no
AllowAgentForwarding no
AllowStreamLocalForwarding no
GatewayPorts no
PermitTunnel no
X11Forwarding no
AuthorizedKeysFile .ssh/authorized_keys
Subsystem sftp sftp-server.exe
SyslogFacility LOCAL0
LogLevel INFO

Match Group administrators
       AuthorizedKeysFile __PROGRAMDATA__/ssh/administrators_authorized_keys
"@
Set-Content -LiteralPath $configPath -Value $config -Encoding ascii
& (Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe') -t -f $configPath
if ($LASTEXITCODE -ne 0) {
  Copy-Item $backupPath $configPath -Force
  throw 'sshd -t rejected the new config; restored the previous one.'
}
Write-Host "Written (previous: $backupPath)"

Step 'pc-control forced-command script'
New-Item -ItemType Directory -Force -Path $controlDir | Out-Null
# It runs elevated, so only Administrators and SYSTEM may change it. Set the folder's ACL,
# then let the files inherit it (/reset).
& icacls.exe $controlDir /inheritance:r /grant "${adminsSid}:(OI)(CI)F" /grant "${systemSid}:(OI)(CI)F" /Q | Out-Null
$installed = Join-Path $controlDir 'pc-control.ps1'
Copy-Item (Join-Path $PSScriptRoot 'pc-control.ps1') $installed -Force
& icacls.exe "$controlDir\*" /reset /Q | Out-Null
Write-Host "Installed to $controlDir"

Step 'Authorized keys (administrators_authorized_keys)'
$from = 'from="{0}"' -f ($PiAddresses -join ',')
$forced = 'command="powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File {0}"' -f (Join-Path $controlDir 'pc-control.ps1')
$keysPath = Join-Path $sshDir 'administrators_authorized_keys'
@(
  "$from,no-port-forwarding,no-agent-forwarding,no-X11-forwarding $AdminPublicKey"
  "$from,restrict,$forced $PowerPublicKey"
) | Set-Content -LiteralPath $keysPath -Encoding ascii
& icacls.exe $keysPath /inheritance:r /grant "${adminsSid}:F" /grant "${systemSid}:F" /Q | Out-Null
Write-Host "Written: $keysPath (Administrators + SYSTEM only)"

Step 'Default shell: Windows PowerShell 5.1'
New-Item -Path 'HKLM:\SOFTWARE\OpenSSH' -Force | Out-Null
New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -PropertyType String -Force `
  -Value (Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe') | Out-Null

Step 'Firewall'
Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue | Disable-NetFirewallRule
$ruleName = 'PcControl-OpenSSH-Pi-Only'
Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Name $ruleName -DisplayName 'OpenSSH Server (Raspberry Pi only)' `
  -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -RemoteAddress $PiAddresses `
  -Program (Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe') -Profile Any | Out-Null
Write-Host "TCP 22 allowed from $($PiAddresses -join ', ') only; default OpenSSH rule disabled"

Step 'sshd service'
Set-Service sshd -StartupType Automatic
Restart-Service sshd
Get-Service sshd | Format-Table Name, Status, StartType -AutoSize

Step 'Tailscale: run unattended (stay connected before login)'
$tailscale = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
& $tailscale set --unattended=true
if ($LASTEXITCODE -ne 0) { Write-Warning 'Could not set unattended mode; enable "Run unattended" in the Tailscale tray menu.' }
& $tailscale debug prefs | Select-String 'ForceDaemon'

Step 'Host key fingerprint (compare with what the Pi sees)'
& (Join-Path $env:WINDIR 'System32\OpenSSH\ssh-keygen.exe') -lf (Join-Path $sshDir 'ssh_host_ed25519_key.pub')

Write-Host "`nDone." -ForegroundColor Green
