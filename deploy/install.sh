#!/bin/bash
# One-time setup on the server, as root: sudo deploy/install.sh
# Installs the app and tunnel services and lets the deploy user restart the app without a password
# (deploy/update.sh). Re-running it is safe.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
user="${SUDO_USER:-toby}"

install -m 644 "$here/melbourne-maps.service" /etc/systemd/system/melbourne-maps.service
install -m 644 "$here/melbourne-maps-tunnel.service" /etc/systemd/system/melbourne-maps-tunnel.service

home="$(getent passwd "$user" | cut -d: -f6)"
[ -s "$home/.cloudflared/melbourne-maps.yml" ] || {
  echo "No tunnel config at $home/.cloudflared/melbourne-maps.yml; create the tunnel first (README, Deploying)." >&2
  exit 1
}

# Only these two commands, only for this unit.
cat > /etc/sudoers.d/melbourne-maps <<SUDOERS
$user ALL=(root) NOPASSWD: /usr/bin/systemctl restart melbourne-maps, /usr/bin/systemctl status melbourne-maps
SUDOERS
chmod 440 /etc/sudoers.d/melbourne-maps
visudo -cf /etc/sudoers.d/melbourne-maps >/dev/null

systemctl daemon-reload
systemctl enable --now melbourne-maps.service melbourne-maps-tunnel.service
systemctl --no-pager --lines=0 status melbourne-maps.service melbourne-maps-tunnel.service
