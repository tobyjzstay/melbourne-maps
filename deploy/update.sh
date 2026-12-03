#!/bin/bash
# Deploys origin/main on the server. Run by .github/workflows/deploy.yml on every push to main, or by hand.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.nvm/versions/node/v26.3.0/bin:$PATH"

# The server holds no work of its own, so it matches origin exactly, force-pushes included. Braced so bash
# has read the whole block before the reset rewrites this file, then the new version runs.
if [ "${1:-}" != "--updated" ]; then
  {
    git fetch --quiet origin main
    git reset --quiet --hard origin/main
    exec "$0" --updated
  }
fi

# An older unit ignores the slot file and would quietly keep serving the previous build.
systemctl cat melbourne-maps 2>/dev/null | grep -q "next-slot.env" || {
  echo "The installed melbourne-maps unit predates build slots; run: sudo deploy/install.sh" >&2
  exit 1
}

pnpm install --frozen-lockfile
# What the build imports from generated/, all read from the live database. Not generate:derived, whose
# generate:tram-stops is a TramTracker audit (a call per route) that the app doesn't need.
pnpm generate:route-ids
pnpm generate:station-ids
pnpm generate:stations
pnpm generate:tram-sweep-stops
pnpm test

# Two build slots: build into the one not being served, so the live server runs untouched until the restart.
# A build records its directory in every route module, so it can't be built in place or renamed into place.
slot_file=.next-slot.env
live="$(sed -n 's/^NEXT_DIST_DIR=//p' "$slot_file" 2>/dev/null || true)"
next=.next-a
[ "$live" = .next-a ] && next=.next-b
rm -rf "$next"
NEXT_DIST_DIR="$next" pnpm build

answers() {
  for _ in $(seq 1 45); do
    curl -fs -o /dev/null --max-time 2 http://127.0.0.1:3100/api/sync && return 0
    sleep 2
  done
  return 1
}
echo "NEXT_DIST_DIR=$next" > "$slot_file"
sudo systemctl restart melbourne-maps
if ! answers; then
  echo "The new build isn't answering; back to ${live:-.next}." >&2
  if [ -n "$live" ]; then echo "NEXT_DIST_DIR=$live" > "$slot_file"; else rm -f "$slot_file"; fi
  sudo systemctl restart melbourne-maps
  exit 1
fi
echo "deployed $(git rev-parse --short HEAD) from $next"
