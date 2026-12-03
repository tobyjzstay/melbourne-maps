#!/bin/bash
# Deploys the checked-out branch's latest commit on the server: deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.nvm/versions/node/v26.3.0/bin:$PATH"
git pull --ff-only
pnpm install --frozen-lockfile
# generated/ is a function of the live feed and gitignored; cheap to rebuild every time.
pnpm generate:derived
pnpm build
sudo systemctl restart melbourne-maps
echo "deployed $(git rev-parse --short HEAD)"
