# pi-deploy: the desktop deploys private Games apps to the Pi

`deploy-pi.ps1` sends a committed branch of Palworld Tools (`main` by default) to the Pi, where it
replaces `~/apps/private-games/palworld` and restarts `games-palworld`. It uses one SSH key that
can do nothing else, the same way `pc-gate` limits the dashboard's power key (see
`../pc-control/README.md`).

| File | Runs on | Purpose |
|---|---|---|
| `deploy-pi.ps1` | Windows | `git archive` of the commit, streamed to `ssh pi-deploy deploy palworld <commit>` |
| `deploy-gate` | Pi (`~/.local/bin/deploy-gate`) | Forced command for the deploy key: `deploy`, `rollback`, `status` only |
| `setup-on-pi.sh` | Pi, once | Copies `deploy-gate` from the desktop and authorizes the deploy key |

## Use

```powershell
.\scripts\pi-deploy\deploy-pi.ps1            # deploy Palworld's main (must match origin/main)
.\scripts\pi-deploy\deploy-pi.ps1 -Status    # commit and service state on the Pi
.\scripts\pi-deploy\deploy-pi.ps1 -Rollback  # back to the previous install
```

Each command prints one JSON line. A deploy:

1. reads the zip from stdin (at most 256 MB) and unpacks it into a staging folder, refusing
   absolute paths, `..` and symlinks;
2. copies the app's `.local/` (base names, waypoint, settings it writes itself) into it;
3. moves the old install to `palworld.previous` and the new one into place;
4. restarts `games-palworld` (and `games-palworld-friends`, the copy friends reach, if it runs) and waits up to 25 s for it to be active and answer on
   `127.0.0.1:18770`. If it doesn't, it puts the previous install back, restarts that, and
   prints the service log;
5. if the new install serves different routes (a new tab's `/api/...` or `.js` file), runs
   `install_pi.py proxy`, so the dashboard forwards them instead of answering with its own 404
   page (the "Unexpected token '<'" error in a tab). Rollback does the same.

Only committed files are sent, never the working tree, and saves never leave the PC this way
(the Pi gets those from `games-snapshots`). If `requirements.txt` changed, the deploy says so:
install it into `~/apps/private-games/.venv` by hand, since some packages (`pyooz`) are only
needed on Windows for rebuilding game data.

## Setup (once)

1. On Windows: `ssh-keygen -t ed25519 -N '""' -f $HOME\.ssh\pi_deploy -C desktop-pi-deploy`, and
   in `~/.ssh/config`:

   ```
   Host pi-deploy
       HostName 100.90.108.25
       User joachim
       IdentityFile ~/.ssh/pi_deploy
       IdentitiesOnly yes
       HostKeyAlias raspberrypi.local
       StrictHostKeyChecking yes
       ConnectTimeout 5
   ```

2. On the Pi (Raspberry Pi Connect's remote shell works), with the desktop on:

   ```bash
   scp desktop:C:/Users/you/GitHub/Personal-Dashboard/scripts/pi-deploy/setup-on-pi.sh /tmp/ && bash /tmp/setup-on-pi.sh
   ```

   This installs `deploy-gate` and adds
   `from="<desktop addresses>",restrict,command="/path/to/pi-user/.local/bin/deploy-gate" <key>` to
   `~/.ssh/authorized_keys`. Set `PI_DEPLOY_FROM` first if the desktop's addresses change.

3. Rerun step 2 after changing `deploy-gate`.
