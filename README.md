This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, build what the app reads locally — the GTFS store under `data/`, and the GTFS-derived source
under `generated/` (`route-ids.ts`, `station-ids.ts`, `stations.ts`). Both are gitignored, being
functions of whichever feed is currently ingested, so a fresh checkout has neither and will not
typecheck until this has run:

```bash
pnpm bootstrap
```

To pick up a new PTV timetable later, run `pnpm refresh:gtfs` (or set `GTFS_AUTO_REFRESH=1` to have the
server do it daily at 03:30). It downloads the archive only when PTV has published a new one, rebuilds
`data/gtfs.sqlite` beside the live file, and swaps it in under the running server. Each update is a clean
slate: only the database and `data/gtfs-version.json` (the archive's version) are kept. Regenerate
`generated/` (`pnpm generate:derived`) and rebuild when a release adds or renames routes or stations.

Then, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Deploying

The production box runs two systemd services from `deploy/`: the app (`next start` on 127.0.0.1:3100) and a
locally-managed Cloudflare tunnel to it. On a fresh machine:

```bash
git clone https://github.com/tobyjzstay/melbourne-maps.git && cd melbourne-maps
pnpm install --frozen-lockfile
pnpm bootstrap && pnpm build          # needs .env.local (PTV, GTFS-R, TramTracker keys) first
```

The tunnel needs an account certificate (`cloudflared tunnel login`, or a copy of one) only to be created:

```bash
cloudflared tunnel create melbourne-maps
cloudflared tunnel route dns melbourne-maps maps.swengineer.dev
```

then `~/.cloudflared/melbourne-maps.yml` names the tunnel, its credentials file and the route
(`hostname: maps.swengineer.dev`, `service: http://localhost:3100`, then a catch-all `http_status:404`), and
`sudo deploy/install.sh` installs and starts both services. Every push to `main` then deploys through
`.github/workflows/deploy.yml`, on a self-hosted runner on the box (`~/actions-runner`, installed as a service
with `sudo ./svc.sh install toby && sudo ./svc.sh start`). It runs `deploy/update.sh`, which can also be run by
hand: reset to `origin/main`, install, regenerate, test, build into the idle slot (`.next-a`/`.next-b`), switch,
restart, and switch back if the new build doesn't answer. Node 26 is expected under nvm (`~/.nvm/versions/node/v26.3.0`); the
unit files name that path.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
