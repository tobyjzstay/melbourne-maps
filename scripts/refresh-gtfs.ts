/**
 * Replaces data/gtfs.sqlite with a build of PTV's latest archive, under a running server. Each update is a
 * clean slate: what survives is the live database and data/gtfs-version.json, the archive's ETag and
 * Last-Modified, which is all the next check needs. No zip, no previous database.
 *
 *   1. Asks for the archive conditionally against gtfs-version.json, so an unchanged feed costs one request.
 *      With no database yet (a fresh clone) it builds regardless.
 *   2. Builds the new database beside the live one (ingest-gtfs.ts --out, as a child process: it peaks
 *      around 3.4 GB, which this process never holds).
 *   3. Checks it (feed-check.ts) and only then renames it over the live file. A rename is atomic, and a
 *      server still reading the old file keeps its open handle until app/api/db.ts notices the new one.
 *
 * Run:  pnpm refresh:gtfs            (only if the archive changed)
 *       pnpm refresh:gtfs --force    (rebuild even if it hasn't)
 *       pnpm refresh:gtfs --check    (report whether it changed; download nothing)
 */
import { DATA_DIR, DB_PATH, SOURCE_ZIP } from "@/app/api/gtfs-data";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import {
  feedProblems,
  type FeedSummary,
  melbourneDay,
  summariseFeed,
} from "./feed-check";

const GTFS_URL =
  process.env.PTV_GTFS_URL ?? "https://data.ptv.vic.gov.au/downloads/gtfs.zip";
const VERSION_PATH = join(DATA_DIR, "gtfs-version.json");
const NEXT_ZIP = join(DATA_DIR, "gtfs.next.zip");
const NEXT_DB = join(DATA_DIR, "gtfs.next.sqlite");
const LOCK_PATH = join(DATA_DIR, ".gtfs-refresh.lock");
/** Earlier versions of this script kept these; each update clears them. */
const LEGACY = [
  join(DATA_DIR, "gtfs.prev.sqlite"),
  `${SOURCE_ZIP}.json`,
  join(DATA_DIR, "source", "gtfs.next.zip"),
];
// Aborts only when no bytes arrive for this long, so a slow download isn't killed.
const DOWNLOAD_IDLE_MS = 60_000;

type ArchiveMeta = {
  etag: string | null;
  fetchedAt: string;
  lastModified: string | null;
  size: number;
};

/** data/gtfs-version.json: which archive the live database was built from. */
type FeedVersion = ArchiveMeta & { builtAt: string; feed: FeedSummary };

const log = (...parts: unknown[]) =>
  console.info(new Date().toISOString(), "[refresh-gtfs]", ...parts);

async function readVersion(): Promise<ArchiveMeta | null> {
  // The legacy location is read once, so a machine updated from the old script doesn't re-download.
  for (const path of [VERSION_PATH, `${SOURCE_ZIP}.json`]) {
    try {
      return JSON.parse(await readFile(path, "utf8")) as ArchiveMeta;
    } catch {
      /* absent */
    }
  }
  return null;
}

/** Everything a previous update or a crashed run left behind, before this one starts. */
async function clearLeftovers() {
  for (const path of [NEXT_DB, NEXT_ZIP]) await rm(path, { force: true });
}

/** One refresh at a time: a second would build into the same file. A lock left by a dead process is taken over. */
async function takeLock(): Promise<boolean> {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    await writeFile(LOCK_PATH, String(process.pid), { flag: "wx" });
    return true;
  } catch {
    const holder = Number(await readFile(LOCK_PATH, "utf8").catch(() => ""));
    if (holder && holder !== process.pid) {
      try {
        process.kill(holder, 0);
        return false; // alive
      } catch {
        /* dead: take it over */
      }
    }
    await writeFile(LOCK_PATH, String(process.pid));
    return true;
  }
}

/** The archive if it changed since `meta`, streamed to NEXT_ZIP; null when unchanged. */
async function download(
  meta: ArchiveMeta | null,
  { force, check }: { check: boolean; force: boolean },
): Promise<ArchiveMeta | null> {
  const headers: Record<string, string> = {};
  if (!force && meta?.etag) headers["If-None-Match"] = meta.etag;
  if (!force && meta?.lastModified)
    headers["If-Modified-Since"] = meta.lastModified;
  const abort = new AbortController();
  let idle = setTimeout(() => abort.abort(), DOWNLOAD_IDLE_MS);
  try {
    const response = await fetch(GTFS_URL, {
      cache: "no-store",
      headers,
      signal: abort.signal,
    });
    if (response.status === 304) return null;
    if (!response.ok)
      throw new Error(`archive request: HTTP ${response.status}`);
    const next: ArchiveMeta = {
      etag: response.headers.get("etag"),
      fetchedAt: new Date().toISOString(),
      lastModified: response.headers.get("last-modified"),
      size: Number(response.headers.get("content-length") ?? 0),
    };
    // Some servers ignore conditional headers; an identical validator is still "unchanged".
    if (!force && meta?.etag && next.etag === meta.etag) {
      await response.body?.cancel();
      return null;
    }
    if (check) {
      await response.body?.cancel();
      return next;
    }
    if (!response.body) throw new Error("archive request: empty body");
    const out = createWriteStream(NEXT_ZIP);
    let bytes = 0;
    const body = response.body as Parameters<typeof Readable.fromWeb>[0];
    for await (const chunk of Readable.fromWeb(body)) {
      clearTimeout(idle);
      idle = setTimeout(() => abort.abort(), DOWNLOAD_IDLE_MS);
      bytes += chunk.length;
      if (!out.write(chunk)) await once(out, "drain");
    }
    out.end();
    await once(out, "finish");
    if (next.size && bytes !== next.size)
      throw new Error(`archive truncated: ${bytes} of ${next.size} bytes`);
    log(
      `downloaded ${(bytes / 1e6).toFixed(0)} MB (${next.lastModified ?? "no date"})`,
    );
    return { ...next, size: bytes };
  } finally {
    clearTimeout(idle);
  }
}

/** Runs the ingest in its own process, so its memory peak is that process's, not this one's. */
async function buildDatabase(): Promise<void> {
  const tsx = join(process.cwd(), "node_modules", ".bin", "tsx");
  const child = spawn(
    tsx,
    ["scripts/ingest-gtfs.ts", "--zip", NEXT_ZIP, "--out", NEXT_DB],
    { stdio: "inherit" },
  );
  const [code] = (await once(child, "exit")) as [number | null];
  if (code !== 0) throw new Error(`ingest exited with ${code}`);
}

function summaryOf(path: string) {
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return summariseFeed(db);
  } finally {
    db.close();
  }
}

/** Ingest writes with synchronous = OFF, so flush before a rename makes the file live. */
async function flush(path: string) {
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function swapIn(meta: ArchiveMeta, feed: FeedSummary) {
  await flush(NEXT_DB);
  await rename(NEXT_DB, DB_PATH);
  const version: FeedVersion = {
    ...meta,
    builtAt: new Date().toISOString(),
    feed,
  };
  await writeFile(VERSION_PATH, `${JSON.stringify(version, null, 2)}\n`);
  for (const path of LEGACY) await rm(path, { force: true });
}

async function main() {
  const check = process.argv.includes("--check");
  const force = process.argv.includes("--force") || !existsSync(DB_PATH);
  if (!(await takeLock())) {
    log("another refresh is running; leaving it to finish");
    return;
  }
  try {
    await clearLeftovers();
    const meta = await download(await readVersion(), { check, force });
    if (!meta) {
      log("archive unchanged; nothing to do");
      return;
    }
    if (check) {
      log(`a new archive is available (${meta.lastModified ?? meta.etag})`);
      return;
    }
    const started = Date.now();
    await buildDatabase();
    const current = summaryOf(DB_PATH);
    const next = summaryOf(NEXT_DB)!;
    const problems = feedProblems(next, current, melbourneDay().date);
    if (problems.length) {
      log(
        `rejected the new build, keeping the live feed:\n  ${problems.join("\n  ")}`,
      );
      process.exitCode = 1;
      return;
    }
    await swapIn(meta, next);
    log(
      `live: ${next.routes} routes, ${next.trips} trips, ${next.stops} stops, ${next.shapes} shapes, ` +
        `services to ${next.endDate}; built in ${Math.round((Date.now() - started) / 1000)}s`,
    );
  } finally {
    await rm(NEXT_DB, { force: true });
    await rm(NEXT_ZIP, { force: true });
    await rm(LOCK_PATH, { force: true });
  }
}

main().catch((error) => {
  log("failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
