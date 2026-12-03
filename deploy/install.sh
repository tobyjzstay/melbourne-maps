#!/bin/bash
# One-time setup on the server, as root: sudo deploy/install.sh
# Installs the app and tunnel services, stores the tunnel token, and lets the deploy user restart the app
# without a password (deploy/update.sh). Re-running it is safe; it asks for the token only if none is stored.
set -euo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo." >&2; exit 1; }
here="$(cd "$(dirname "$0")" && pwd)"
user="${SUDO_USER:-toby}"

install -m 644 "$here/melbourne-maps.service" /etc/systemd/system/melbourne-maps.service
install -m 644 "$here/melbourne-maps-tunnel.service" /etc/systemd/system/melbourne-maps-tunnel.service

install -d -m 755 /etc/cloudflared
if [ ! -s /etc/cloudflared/melbourne-maps.env ]; then
  read -r -s -p "Cloudflare tunnel token: " token
  echo
  [ -n "$token" ] || { echo "No token given." >&2; exit 1; }
  umask 077
  printf 'TUNNEL_TOKEN=%s\n' "$token" > /etc/cloudflared/melbourne-maps.env
fi
chmod 600 /etc/cloudflared/melbourne-maps.env

# Only these two commands, only for this unit.
cat > /etc/sudoers.d/melbourne-maps <<SUDOERS
$user ALL=(root) NOPASSWD: /usr/bin/systemctl restart melbourne-maps, /usr/bin/systemctl status melbourne-maps
SUDOERS
chmod 440 /etc/sudoers.d/melbourne-maps
visudo -cf /etc/sudoers.d/melbourne-maps >/dev/null

systemctl daemon-reload
systemctl enable --now melbourne-maps.service melbourne-maps-tunnel.service
systemctl --no-pager --lines=0 status melbourne-maps.service melbourne-maps-tunnel.service
