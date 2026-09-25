/**
 * Source archived PTV feeds from Transitland instead of hoarding zips in data/source.
 *
 *   pnpm archives:fetch --status              # what Transitland holds vs what we do; downloads nothing
 *   pnpm archives:fetch                       # snapshots overlapping the ACTIVE window of the current feed
 *   pnpm archives:fetch --from 20260601 --to 20261231
 *   pnpm archives:fetch --limit 4             # cap snapshots, because downloads are a metered credit
 *
 * ─── Why this is more than "curl the zip" ────────────────────────────────────────────────────────
 *
 * PTV publishes ONE zip-of-zips; Transitland archives it as EIGHT separate feeds, one per operational
 * branch, each with its own version history and sha1. The branch is not in the Onestop ID — f-r1-ptv~3
 * is branch 6 — it is the fragment on the feed's source URL:
 *
 *     https://opendata.transport.vic.gov.au/.../gtfs.zip#6/google_transit.zip
 *
 * The eight, from the public registry (transitland-atlas/feeds/opendata.transport.vic.gov.au.dmfr.json),
 * all licensed redistribution=yes — note the Onestop suffixes run in a different order to the branches:
 *
 *     f-r1-ptv → 1  f-r1r-ptv → 2  f-r1r0-ptv → 3  f-r1r-ptv~4 → 4
 *     f-r1-ptv~5 → 5  f-r1-ptv~3 → 6  f-r1-ptv~10 → 10  f-r1r1-ptv~11 → 11
 *
 * That registry file is readable without a key, so it is the fallback if feed discovery ever needs one.
 *
 * There is NO condensed or merged product to fetch instead: a feed version is exactly one fetched zip,
 * keyed by its sha1, and `static_historic` on a feed is a list of URLs it used to be served from (PTV's
 * legacy data.ptv.vic.gov.au endpoint) rather than archived content.
 *
 * So a network snapshot has to be REASSEMBLED: pick one feed version per branch, then repack them into
 * the zip-of-zips layout that scripts/build-gtfs-layers.ts already reads. That is what this writes, so
 * the layer builder needs no changes:
 *
 *     data/source/transitland-<date>.zip   →   pnpm gtfs:layer -- --zip <that> --label <date>
 *
 * Branch versions are fetched independently and their timestamps do not line up exactly, so a snapshot
 * groups by fetch DAY and takes the newest version of each branch at or before it. A day missing some
 * branches is reported and skipped rather than repacked into a partial network.
 *
 * ─── Cost ────────────────────────────────────────────────────────────────────────────────────────
 *
 * Downloading a SPECIFIC archived version needs a paid plan or the free non-commercial Hobbyist/Academic
 * plan, which carries a one-off credit of 500 historical downloads. At 8 branches a snapshot, that is
 * ~62 snapshots ever — so this skips anything already assembled, caps with --limit, and defaults to the
 * active window rather than all 100+ versions. `--status` costs only metadata calls.
 */
import { DB_PATH } from "@/app/api/gtfs-data";
import { createWriteStream } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import JSZip from "jszip";

const API = "https://transit.land/api/v2/rest";
const OPERATOR = "o-r1-ptv";
const OUT_DIR = "data/source";
const LAYER_STORE = "data/gtfs-layers.sqlite";

const log = (...args: unknown[]) => console.info(...args);

type Feed = { branch: string; onestopId: string };

type Version = {
  earliest: string | null;
  fetchedAt: string;
  latest: string | null;
  sha1: string;
};

function apiKey(): string {
  const key = process.env.TRANSITLAND_API_KEY;
  if (!key)
    throw new Error(
      "TRANSITLAND_API_KEY is not set. A free key covers metadata; downloading a specific archived " +
        "version additionally needs the Hobbyist/Academic or a paid plan — see transit.land/plans-pricing.",
    );
  return key;
}

async function api<T>(
  path: string,
  params: Record<string, string>,
): Promise<T> {
  const url = new URL(`${API}/${path}`);
  for (const [name, value] of Object.entries(params))
    url.searchParams.set(name, value);
  const response = await fetch(url, { headers: { apikey: apiKey() } });
  if (!response.ok)
    throw new Error(
      `${url.pathname}${url.search.replace(/apikey=[^&]*/, "apikey=…")} → HTTP ${response.status}`,
    );
  return (await response.json()) as T;
}

/** PTV's eight branch feeds, with the folder each one is extracted from.
 *
 *  Read from the feed's URL rather than pinned, because the Onestop IDs carry no branch and PTV has
 *  reorganised its folders before. A feed whose URL has no `#<folder>/…` fragment is the whole archive
 *  and is skipped — repacking it would nest a zip-of-zips inside another. */
async function feeds(): Promise<Feed[]> {
  const body = await api<{
    feeds: Array<{ onestop_id: string; urls?: { static_current?: string } }>;
  }>("feeds", { operator_onestop_id: OPERATOR, limit: "100" });
  const out: Feed[] = [];
  for (const feed of body.feeds) {
    const branch = /#(\d+)\/google_transit\.zip$/.exec(
      feed.urls?.static_current ?? "",
    )?.[1];
    if (branch) out.push({ branch, onestopId: feed.onestop_id });
  }
  return out.sort((a, b) => Number(a.branch) - Number(b.branch));
}

async function versions(
  feed: Feed,
  from: string,
  to: string,
): Promise<Version[]> {
  const body = await api<{
    feed_versions: Array<{
      earliest_calendar_date: string | null;
      fetched_at: string;
      latest_calendar_date: string | null;
      sha1: string;
    }>;
  }>("feed_versions", {
    feed_onestop_id: feed.onestopId,
    limit: "200",
  });
  return (
    body.feed_versions
      .map((version) => ({
        earliest: version.earliest_calendar_date,
        fetchedAt: version.fetched_at,
        latest: version.latest_calendar_date,
        sha1: version.sha1,
      }))
      // Overlap, not containment: a feed published mid-window covers only part of it and is still the
      // feed that was in force for that part.
      .filter(
        (version) =>
          (version.latest ?? "99999999").replace(/-/g, "") >= from &&
          (version.earliest ?? "00000000").replace(/-/g, "") <= to,
      )
  );
}

/** The window the CURRENT feed is in force for — the default scope, so this fetches the history that
 *  explains what the app is serving now rather than all 100+ versions. */
function activeWindow(): { from: string; to: string } {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const row = db
    .prepare(
      "SELECT MIN(start_date) AS from_date, MAX(end_date) AS to_date FROM calendar",
    )
    .get() as { from_date: string | null; to_date: string | null };
  db.close();
  if (!row.from_date || !row.to_date)
    throw new Error(`${DB_PATH}: no calendar — is the store ingested?`);
  return { from: row.from_date, to: row.to_date };
}

/** Labels already in the layer store, so a snapshot is never downloaded twice. */
function ingestedLabels(): Set<string> {
  try {
    const db = new DatabaseSync(LAYER_STORE, { readOnly: true });
    const rows = db.prepare("SELECT label FROM layers").all() as Array<{
      label: string;
    }>;
    db.close();
    return new Set(rows.map((row) => row.label));
  } catch {
    return new Set(); // no store yet — everything is new
  }
}

/** One snapshot per fetch DAY: the newest version of each branch at or before that day. */
function snapshots(
  byFeed: Map<string, Version[]>,
  branches: Feed[],
): Array<{ day: string; picks: Map<string, Version> }> {
  const days = new Set<string>();
  for (const list of byFeed.values())
    for (const version of list) days.add(version.fetchedAt.slice(0, 10));
  return [...days]
    .sort()
    .map((day) => {
      const picks = new Map<string, Version>();
      for (const feed of branches) {
        const candidates = (byFeed.get(feed.onestopId) ?? [])
          .filter((version) => version.fetchedAt.slice(0, 10) <= day)
          .sort((a, b) => a.fetchedAt.localeCompare(b.fetchedAt));
        const newest = candidates[candidates.length - 1];
        if (newest) picks.set(feed.branch, newest);
      }
      return { day, picks };
    })
    .filter(({ picks }) => picks.size === branches.length);
}

async function download(sha1: string): Promise<Buffer> {
  const url = new URL(`${API}/feed_versions/${sha1}/download`);
  const response = await fetch(url, { headers: { apikey: apiKey() } });
  if (response.status === 401 || response.status === 403)
    throw new Error(
      `download ${sha1} → HTTP ${response.status}. Downloading a specific archived version needs the ` +
        "Hobbyist/Academic (free, non-commercial) or a paid plan; a plain free key cannot.",
    );
  if (!response.ok)
    throw new Error(`download ${sha1} → HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** Repack the branch zips into PTV's own zip-of-zips layout, which build-gtfs-layers.ts already reads. */
async function repack(
  day: string,
  picks: Map<string, Version>,
): Promise<string> {
  const outer = new JSZip();
  for (const [branch, version] of picks)
    outer.file(`${branch}/google_transit.zip`, await download(version.sha1));
  const path = `${OUT_DIR}/transitland-${day}.zip`;
  await mkdir(OUT_DIR, { recursive: true });
  await pipeline(
    outer.generateNodeStream({ compression: "STORE" }),
    createWriteStream(path),
  );
  return path;
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const index = argv.indexOf(`--${name}`);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const statusOnly = argv.includes("--status");
  const window = activeWindow();
  const from = flag("from") ?? window.from;
  const to = flag("to") ?? window.to;
  const cap = Number(flag("limit") ?? "0");

  log(`Active window: ${from} → ${to}${flag("from") ? " (overridden)" : ""}`);
  const branches = await feeds();
  log(`PTV branch feeds on Transitland: ${branches.length}`);
  for (const feed of branches)
    log(`  branch ${feed.branch.padStart(2)} ← ${feed.onestopId}`);

  const byFeed = new Map<string, Version[]>();
  for (const feed of branches)
    byFeed.set(feed.onestopId, await versions(feed, from, to));

  const held = ingestedLabels();
  const all = snapshots(byFeed, branches);
  const wanted = all.filter(({ day }) => !held.has(day));
  log(
    `\nSnapshots overlapping the window: ${all.length} (${all.length - wanted.length} already in the layer store)`,
  );
  const local = new Set(
    (await readdir(OUT_DIR).catch(() => [])).filter((name) =>
      name.endsWith(".zip"),
    ),
  );
  for (const { day, picks } of all) {
    const file = `transitland-${day}.zip`;
    const mark = held.has(day)
      ? "ingested"
      : local.has(file)
        ? "on disk"
        : "MISSING";
    log(`  ${day}  ${String(picks.size).padStart(2)} branches  ${mark}`);
  }

  if (statusOnly) {
    log(
      `\n--status: nothing downloaded. ${wanted.length} snapshot(s) would be fetched.`,
    );
    return;
  }

  const todo = cap > 0 ? wanted.slice(0, cap) : wanted;
  log(
    `\nFetching ${todo.length} snapshot(s) = ${todo.length * branches.length} archived downloads.`,
  );
  for (const { day, picks } of todo) {
    const path = await repack(day, picks);
    log(`  wrote ${path}`);
    log(`    pnpm gtfs:layer -- --zip ${path} --label ${day}`);
  }
  await writeFile(
    `${OUT_DIR}/transitland-manifest.json`,
    `${JSON.stringify(
      todo.map(({ day, picks }) => ({
        day,
        sha1: Object.fromEntries(
          [...picks].map(([branch, version]) => [branch, version.sha1]),
        ),
      })),
      null,
      2,
    )}\n`,
  );
}

main().catch((error: unknown) => {
  // An absent key or an unentitled download is an expected outcome here, not a crash — say what to do
  // about it rather than printing a stack trace through it.
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
