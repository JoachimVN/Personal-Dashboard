# pc-control: the Raspberry Pi controls the Windows desktop

The Pi is always on. It wakes the desktop (Wake-on-LAN), checks whether it's up, and shuts it
down, restarts it or runs commands on it over SSH. Access stays private: only the Pi's Tailscale
and LAN addresses can reach SSH on the desktop. Nothing is exposed publicly.

| File | Runs on | Purpose |
|---|---|---|
| `windows-setup-ssh.ps1` | Windows, elevated, once | OpenSSH server, keys, firewall, Tailscale unattended |
| `pc-control.ps1` | Windows (installed to `C:\ProgramData\pc-control\`) | Forced command for the power-only key |
| `pc` | Pi (`~/.local/bin/pc`) | CLI: `status`, `wake`, `shutdown`, `restart`, `exec`; prints JSON |

## Design

- **Two SSH keys on the Pi** (`~/.ssh/desktop_admin`, `~/.ssh/desktop_power`). Both are in
  `C:\ProgramData\ssh\administrators_authorized_keys` with `from="<Pi addresses>"`.
  - `desktop_admin`: a normal shell as the Windows user. Forwarding is off.
  - `desktop_power`: `restrict` + a forced command. It can only run `status`, `shutdown`,
    `restart` (plus `--dry-run`). The dashboard should use this key.
- **sshd** (Windows service, Automatic) runs before anyone logs in. Key-only auth, `AllowUsers` set to
  the one account, no TCP/agent/X11 forwarding. The default shell is Windows PowerShell 5.1.
- **Firewall**: rule `PcControl-OpenSSH-Pi-Only` allows TCP 22 from the Pi's addresses only. The
  default any-address `OpenSSH-Server-In-TCP` rule is disabled, not deleted.
- **Tailscale on Windows** runs unattended, so it's connected before login. The LAN path works too.
- **Graceful shutdown**: `shutdown.exe /s|/r /t 0` with no `/f`. Any `/t` above 0 makes
  shutdown.exe force-close apps, so there's no delay option. An app with unsaved work can block
  the shutdown, and `pc shutdown --wait` then reports `still-online`.

### Caveat: SSH sessions are elevated
The Windows account is a local administrator. For admin accounts, Windows OpenSSH gives
key-authenticated sessions a **full, elevated token** (UAC does not apply). That's why both keys
are limited to the Pi's addresses, the firewall is scoped, and the power key is restricted.
Anything run with the admin key (including Claude Code/Codex) runs elevated.

## Status detection (`pc status`)

| state | meaning |
|---|---|
| `online` | SSH answers on Tailscale or LAN; `host` has boot time, uptime, console user and lock state |
| `booting` | no SSH yet, but the NIC answers ARP on the LAN (powering up, or sshd down) |
| `off` | neither |

Windows' Public network profile drops ping, so detection uses a TCP probe on port 22.

## Setup

1. On the Pi: `ssh-keygen -t ed25519 -N "" -f ~/.ssh/desktop_admin` (and the same for `desktop_power`).
2. On Windows, elevated:
   `.\windows-setup-ssh.ps1 -AdminPublicKey '<desktop_admin.pub>' -PowerPublicKey '<desktop_power.pub>'`.
   Pass `-PiAddresses` if the Pi's IPs change.
3. On the Pi: check the host key fingerprint the script printed against `ssh-keyscan`, pin it
   as `joachim-desktop` in `~/.ssh/known_hosts`, and add `desktop` / `desktop-power` to `~/.ssh/config`.
   Copy `pc` to `~/.local/bin/pc`.

## Restart test (2026-12-09)
A real `pc restart --wait 600` took 51 s from request to back online. Before anyone logged in,
`pc status` answered over LAN about 25 s after boot and over Tailscale about 15 s later, with
`consoleUser: null`.

## Remote AI agents (tested 2026-12-09)
- **Claude Code** works: `pc exec -- 'Set-Location <dir>; $null | claude -p "..." --permission-mode acceptEdits'`.
  Pipe `$null` into it, or it waits 3 s for stdin.
- **Codex**: auth and file edits work. Its Windows sandbox can't start shell commands in an SSH
  session (`timed out ... connecting runner pipe-in`). Unsolved.

## Undo
Windows (elevated): `Stop-Service sshd; Set-Service sshd -StartupType Disabled;
Remove-NetFirewallRule -Name PcControl-OpenSSH-Pi-Only; Remove-Item C:\ProgramData\ssh\administrators_authorized_keys`.
Previous `sshd_config` backups sit next to it as `sshd_config.bak-*`.
Pi: `rm ~/.ssh/desktop_admin* ~/.ssh/desktop_power* ~/.local/bin/pc`, then remove the entries from `~/.ssh/config`.
