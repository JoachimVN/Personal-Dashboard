#!/usr/bin/env bash
# Run once on the Pi. Copies deploy-gate from the desktop over the Pi's existing `desktop` SSH
# alias, and authorizes the desktop's deploy key for that gate only (see README.md here):
#   scp desktop:C:/Users/Joach/GitHub/Personal-Dashboard/scripts/pi-deploy/setup-on-pi.sh /tmp/ && bash /tmp/setup-on-pi.sh
set -euo pipefail

FROM=${PI_DEPLOY_FROM:-100.109.109.111,10.9.94.22}   # the desktop's Tailscale and LAN addresses
SRC=C:/Users/Joach/GitHub/Personal-Dashboard/scripts/pi-deploy
KEY=C:/Users/Joach/.ssh/pi_deploy.pub

mkdir -p ~/.local/bin ~/.ssh
scp -q "desktop:$SRC/deploy-gate" ~/.local/bin/deploy-gate.next
sed -i 's/\r$//' ~/.local/bin/deploy-gate.next
chmod 755 ~/.local/bin/deploy-gate.next
mv ~/.local/bin/deploy-gate.next ~/.local/bin/deploy-gate

scp -q "desktop:$KEY" ~/.ssh/pi_deploy.pub.tmp
key=$(tr -d '\r' < ~/.ssh/pi_deploy.pub.tmp); rm -f ~/.ssh/pi_deploy.pub.tmp
case $key in ssh-ed25519\ *) ;; *) echo "Unexpected key: $key" >&2; exit 1 ;; esac
touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys
if grep -qF "${key% *}" ~/.ssh/authorized_keys; then
  echo "Deploy key already authorized."
else
  echo "from=\"$FROM\",restrict,command=\"$HOME/.local/bin/deploy-gate\" $key" >> ~/.ssh/authorized_keys
  echo "Deploy key authorized for deploy-gate only, from $FROM."
fi
SSH_ORIGINAL_COMMAND=status ~/.local/bin/deploy-gate
