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
| `pc-agent` | Pi (`~/.local/bin/pc-agent`) | Claude Code / Codex remote control on the desktop: `start AGENT [FOLDER]`, `stop AGENT [FOLDER]`, `status`; prints JSON |
| `pc-gate` | Pi (`~/.local/bin/pc-gate`) | Forced command for dashboard keys: `status`, `wake`, `shutdown`, `restart`, `agent-status`, `agent-start`, `agent-stop` only |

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
    `from="<this machine's IPs>",restrict,command="/path/to/pi-user/.local/bin/pc-gate" <key>`.
- **Dashboard on the Pi**: `PC_CONTROL_COMMAND=/path/to/pi-user/.local/bin/pc`.

Without either variable, the card is disabled. A dashboard served by the desktop can't wake the
desktop, because that page is down while the PC is off. Use the Mac's dashboard or (later) one on the Pi.

## Coding agents on the PC, from the dashboard
The card's **Coding agents on the PC** section starts Claude Code or Codex in remote-control mode
on the desktop, waking it first if it's off. You then work in the phone app's normal UI (Claude
app → Code for Claude, ChatGPT app → Codex), with no terminal and no Parsec. For Claude, **Open**
links straight to the session when Remote Control printed a claude.ai link; otherwise open the
app and pick the session named after the folder.

- `pc-agent start claude [FOLDER]` / `pc-agent start codex` return at once. They open a detached
  tmux session on the Pi (`rc-claude-<folder>`, `rc-claude-_root`, `rc-codex-_root`) running
  `pc-agent _run`, which runs `pc wake --wait 240`, then `ssh -t desktop` with
  `claude remote-control --name <folder>` in `PC_AGENT_ROOT\<FOLDER>`, or
  `codex remote-control --no-daemon` in `PC_AGENT_ROOT` (Codex's app server is one per machine;
  the project is picked in the app, so it takes no folder). The dashboard's request never waits
  for Windows to boot, and the Pi holds the connection.
- Codex is started from the real `codex.exe` path, like `desk codex` (see the junction note below).
  `--no-daemon` keeps it in the foreground instead of `codex remote-control start`'s background
  daemon, which a closing Windows SSH session would probably take down with it.
- `pc-agent status` lists each session with its agent, a phase (`waking`, `starting`, `running`,
  `ended`, `stopped`), the last line on its screen (why it ended, or a pairing prompt) and, for
  Claude, any claude.ai link on it.
- `pc-agent stop AGENT [FOLDER]` sends Ctrl-C, then kills the window if it lingers.
- FOLDER is a plain folder name directly under `PC_AGENT_ROOT` (default `C:\Users\Joach\GitHub`).
  pc-gate, pc-agent and the dashboard each check that; the dashboard also only accepts the root
  and the names in `server/config.json` → `pcControl.claudeFolders`.
- Settings in `~/.config/pc-control/config`: `PC_AGENT_ROOT`, plus `PC_CLAUDE_ARGS` /
  `PC_CODEX_ARGS` for extra options (e.g. `PC_CLAUDE_ARGS='--permission-mode acceptEdits'`; see
  `claude remote-control --help`, `codex remote-control --help`).
- An older pc-gate without the `agent-*` verbs just hides the section; power keeps working.

Setup: copy `pc-agent` and the new `pc-gate` to `~/.local/bin/` on the Pi (`chmod +x`), list
Claude folders in `server/config.json`, restart the dashboard. Before the first dashboard start,
answer each agent's first-run questions by hand on the PC (`desk`, then the command): the dashboard
can't answer prompts, and a session stuck on one shows as `running` with the question as its last
line.
- Claude: run `claude remote-control` once (enabling Remote Control, trusting the folder).
- Codex: update it (`codex remote-control` exists in 0.177; check `codex remote-control --help`),
  then pair the phone once: start it, run `codex remote-control pair` in a second `desk` shell and
  enter the code in the ChatGPT app, or pair from the ChatGPT desktop app (Settings → Connections →
  Control this Mac or PC).

**Not tested on the real machines yet** (written 2026-12-12; the scripts were only exercised with
a fake `pc` and `ssh`):
- Either agent's remote control from an SSH session at the Windows sign-in screen, with nobody
  logged in. It may need a signed-in desktop session; if so, sign in once (or start it after
  signing in).
- Codex remote control is marked **experimental** in the CLI, and as of late 2026 there were open
  reports of phone pairing from the CLI failing (notably on Android). The ChatGPT desktop app's
  "Control this Mac or PC" is OpenAI's documented phone route, but it only runs once you're signed
  in to Windows, so the dashboard can't start it.
- Codex's Windows sandbox couldn't start shell commands over SSH in the 2026-12-09 test (see below);
  expect the same here, with Codex retrying outside the sandbox, elevated.
- That Ctrl-C reaches the agent through `ssh -t` on Windows. If not, stop falls back to closing
  the SSH session.
- Claude's Open link: it depends on Remote Control printing a claude.ai/code URL.
- Like `desk`, these sessions run **elevated** (see the caveat below), and they are started from a
  dashboard without a login. Anyone who can reach the dashboard can start or stop a session, but
  only you can use one: sessions belong to your Claude / ChatGPT account.

## Codex Auto Resume on the dashboard

The AI page can show and manage the installed Windows Auto Resume watcher's exact
pending interruptions: its status, original reset deadline and next check,
pause/resume, cancel one recovery, and request a check now. It never sends a Codex
continuation directly, stops an active turn, redeems banked resets, reads plugin
databases, modifies plugin settings files or opens a new listening port.

1. On the signed-in Windows desktop, run `scripts/pc-control/register-codex-recovery.ps1`
   once. This registers one on-demand **Limited, InteractiveToken** scheduled task.
   The dashboard uses its existing authenticated Pi-to-PC SSH connection to trigger
   the fixed worker; the worker calls the documented installed Auto Resume MCP
   server in the actual desktop session. The Pi needs no additional key. A status
   read from a noninteractive SSH session cannot reliably see the watcher.
2. In the Pi **web service** environment (not Funnel/ingest), set
   `CODEX_RECOVERY_OWNER_LOGIN` to the exact owner Tailscale login,
   `CODEX_RECOVERY_SERVE_HOST` to the existing private Serve hostname, and
   `CODEX_RECOVERY_EARLY_RECHECK=1` if automatic early checks are desired.
   The service must be Linux on loopback only and have the existing local
   `PC_CONTROL_COMMAND`. Tailscale Serve authenticates and replaces identity
   headers, and the route further restricts them to the owner and expected host.
   Guests, public Funnel traffic and other dashboard installs cannot use it.
3. Restart only the dashboard web service after deploying the code. If the PC is
   offline or the desktop session unavailable, the panel reports that explicitly.

With early recheck enabled, the Pi reads the **live account limits** (not a cached
or time-estimated widget value) every 30s while eligible usage-limit interruptions
are waiting, and observes a fresh blocked-to-allowed transition before their
original reset. It requests `retry_now` once per exact interruption/reset
fingerprint, never a direct send. Holds, disabled threads, observe-only, pauses,
uncertain/missing live quota and cancelled interruptions are excluded; the actual
watcher revalidates the conversation and continues only under its own safety
checks. It does not wake a powered-off PC or override a newer/manual turn. A
successful request means the next check was requested, not that a continuation ran.

Undo: remove the three environment settings and restart the web service; if the
desktop bridge is no longer wanted, unregister the specific
`Personal Dashboard - Codex Recovery` scheduled task. Nothing in the Auto Resume
plugin itself is altered.

## Remote terminal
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
