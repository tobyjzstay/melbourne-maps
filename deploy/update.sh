#!/bin/bash
# Deploys the checked-out branch's latest commit on the server: deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.nvm/versions/node/v26.3.0/bin:$PATH"
git pull --ff-only
pnpm install --frozen-lockfile
# What the build imports from generated/, all read from the live database. Not generate:derived, whose
# generate:tram-stops is a TramTracker audit (a call per route) that the app doesn't need.
pnpm generate:route-ids
pnpm generate:station-ids
pnpm generate:stations
pnpm generate:tram-sweep-stops
pnpm build
sudo systemctl restart melbourne-maps
echo "deployed $(git rev-parse --short HEAD)"
