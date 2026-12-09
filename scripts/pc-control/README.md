# pc-control: the Raspberry Pi controls the Windows desktop

The Pi is always on. It wakes the desktop (Wake-on-LAN), checks whether it's up, and shuts it
down, restarts it or runs commands on it over SSH. Access stays private: only the Pi's Tailscale
and LAN addresses can reach SSH on the desktop. Nothing is exposed publicly.

| File | Runs on | Purpose |
|---|---|---|
| `windows-setup-ssh.ps1` | Windows, elevated, once | OpenSSH server, keys, firewall, Tailscale unattended |
| `pc-control.ps1` | Windows (installed to `C:\ProgramData\pc-control\`) | Forced command for the power-only key |
| `pc` | Pi (`~/.local/bin/pc`) | CLI: `status`, `wake`, `shutdown`, `restart`, `exec`; prints JSON |
| `desk` | Pi (`~/.local/bin/desk`) | Persistent terminal on the desktop for the phone: `desk`, `desk claude`, `desk codex` |
| `pc-gate` | Pi (`~/.local/bin/pc-gate`) | Forced command for dashboard keys: `status`, `wake`, `shutdown`, `restart` only |

## Dashboard card ("Desktop PC", Personal section)
Provider `server/src/providers/pcControl.ts` (widget id `pc-control`) runs `pc status` every 30 s,
or every 5 s while an action is in progress. `POST /api/pc/:action` with `{"confirm":"<action>"}`
runs `wake` / `shutdown` / `restart`. The JSON body is required: it keeps other web pages from
sending a plain cross-site POST to this login-less dashboard.

- **Dashboard not on the Pi** (desktop, Mac): `PC_CONTROL_SSH_HOST=pi-pc` in `server/.env`, plus:
  - an SSH key, e.g. `~/.ssh/pi_pc_control` with no passphrase, since the server runs unattended;
  - a `pi-pc` entry in `~/.ssh/config` (HostName = the Pi's Tailscale IP, `HostKeyAlias` = an
    already-pinned name for the Pi);
  - on the Pi, in `authorized_keys`:
    `from="<this machine's IPs>",restrict,command="/home/joachim/.local/bin/pc-gate" <key>`.
- **Dashboard on the Pi**: `PC_CONTROL_COMMAND=/home/joachim/.local/bin/pc`.

Without either variable, the card is disabled. A dashboard served by the desktop can't wake the
desktop, because that page is down while the PC is off. Use the Mac's dashboard or (later) one on the Pi.

## From the phone
Open connect.raspberrypi.com/devices → the Pi → **Remote shell** (Raspberry Pi Connect, no app
or key needed), then run `desk claude`. `desk` wakes the desktop if it's off, then opens a tmux
session **on the Pi** that holds `ssh -t desktop`. If the phone drops or the tab closes, Claude
keeps running; run `desk claude` again to reattach. Needs `tmux` on the Pi, and `~/.tmux.conf`
with `set -g mouse on` for touch scrolling. This works at the Windows login screen too: SSH
doesn't need anyone logged in.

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
- **Codex** (updated to 0.175.0 on 2026-12-09, which also fixed the default model being
  rejected): auth and file edits work. Its Windows sandbox still can't start shell commands in
  an SSH session (`timed out ... connecting runner pipe-in`). Codex then retries **outside the
  sandbox**, elevated: in `codex exec` it did that without asking, so prefer the interactive
  `desk codex`.
- **Codex install links**: since 0.175 the installer puts `codex.exe` behind junctions created
  without elevation. Elevated SSH sessions may not traverse those ("untrusted mount point", a
  Windows protection), so plain `codex` is not found over SSH. `desk codex` resolves the real
  path instead (see the script). Don't "fix" it by weakening that protection.

## Undo
Windows (elevated): `Stop-Service sshd; Set-Service sshd -StartupType Disabled;
Remove-NetFirewallRule -Name PcControl-OpenSSH-Pi-Only; Remove-Item C:\ProgramData\ssh\administrators_authorized_keys`.
Previous `sshd_config` backups sit next to it as `sshd_config.bak-*`.
Pi: `rm ~/.ssh/desktop_admin* ~/.ssh/desktop_power* ~/.local/bin/pc`, then remove the entries from `~/.ssh/config`.
