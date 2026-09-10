// Archive a day of tram realtime data, as received.
//
//   pnpm archive:trams                       run until interrupted
//   ARCHIVE_MINUTES=30 pnpm archive:trams    stop after 30 minutes
//
// Four sources, which together are everything the app knows about a tram in motion:
//   · tram-vp    GTFS-R vehicle positions (raw protobuf)
//   · tram-tu    GTFS-R trip updates (raw protobuf)
//   · tt-boards  every stop board TramTracker serves — how the fleet is DISCOVERED
//   · tt-fleet   every tram's own run — the only source for a tram's stop pattern
//
// Kept raw and batched into blocks rather than compressed per response: see app/lib/archive.ts for why,
// and for the measurements behind the codec choice.
//
// Cost, measured: a poll of the two GTFS-R feeds is 87 KB raw (20 KB gzipped) and takes 2 upstream calls;
// a TramTracker round is 1.95 MB raw (111 KB gzipped) and takes 2284 calls — 1658 stop boards and 626
// fleet numbers. That second number is why the two have separate intervals: the feeds are cheap to poll
// often, the sweep is not. At the defaults below (30s and 120s) a service day costs about 4800 feed calls
// and 1.4 million TramTracker calls, and lands around 90 MB on disk.
import { packBlock, unpackBlock, type ArchiveFrame } from "@/app/lib/archive";
import { getTimestamp } from "@/app/lib/timestamp";
import { scanAllStops } from "./scan-tram-stops";
import { scanAllTrams } from "./scan-tram-fleet";
import fs from "node:fs";
import path from "node:path";

const ARCHIVE_DIR = process.env.ARCHIVE_DIR ?? "data/tram-archive";
const GTFSR_MS = Number(process.env.ARCHIVE_GTFSR_MS) || 30_000;
const TT_MS = Number(process.env.ARCHIVE_TT_MS) || 120_000;
const BLOCK_MS = Number(process.env.ARCHIVE_BLOCK_MS) || 5 * 60_000;
// Drop the `raw` field from every tt-fleet stop before archiving. It is TramTracker's original
// "/Date(1788998424000+1000)/" restated beside the ISO `predicted` we parse it into — the same instant
// twice, and 36% of tt-fleet's raw bytes (13.7% off the whole archive after compression).
//
// Off by default, because it is the only place the untouched upstream string survives: if `predicted`
// ever turned out to be parsed wrong, `raw` is what you would check it against. Turn it on once that
// stops being worth 13.7%.
const DROP_TT_RAW = process.env.ARCHIVE_DROP_TT_RAW === "1";
const RUN_MS = Number(process.env.ARCHIVE_MINUTES) * 60_000 || Infinity;

/** The tram GTFS-R feeds, from the same env the app reads. Absent url → that source is skipped. */
function feeds(): { source: string; url: string; headers: HeadersInit }[] {
  const keyHeader = process.env.PTV_GTFSR_KEY_HEADER ?? "KeyID";
  const key = process.env.PTV_GTFSR_KEY;
  const headers: HeadersInit = key ? { [keyHeader]: key } : {};
  return [
    { source: "tram-vp", url: process.env.PTV_GTFSR_VEHICLEPOSITIONS_URL },
    { source: "tram-tu", url: process.env.PTV_GTFSR_TRIPUPDATES_URL },
  ].flatMap(({ source, url }) => (url ? [{ source, url, headers }] : []));
}

let pending: ArchiveFrame[] = [];
let framesWritten = 0;
let rawWritten = 0;
let storedWritten = 0;
let blocksWritten = 0;

function add(source: string, body: Uint8Array): void {
  pending.push({ source, at: Date.now(), body });
}

/** Write what's accumulated as one block, named for the instant it opens. */
function flush(): void {
  if (pending.length === 0) return;
  const frames = pending;
  pending = [];
  const opened = new Date(frames[0].at);
  const day = opened.toISOString().slice(0, 10);
  const dir = path.join(ARCHIVE_DIR, day);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(
    dir,
    `${opened.toISOString().replace(/[:.]/g, "-")}.zst`,
  );
  const block = packBlock(frames);
  fs.writeFileSync(file, block);
  // Read it back before counting it kept. A block that can't be unpacked is worse than no block: it is
  // silence that looks like data, and the whole point of an archive is that it will still answer later.
  const check = unpackBlock(fs.readFileSync(file));
  if (check.length !== frames.length)
    throw new Error(
      `${file}: wrote ${frames.length} frames, read back ${check.length}`,
    );
  const raw = frames.reduce((n, frame) => n + frame.body.byteLength, 0);
  framesWritten += frames.length;
  rawWritten += raw;
  storedWritten += block.length;
  blocksWritten++;
  const bySource = new Map<string, number>();
  for (const frame of frames)
    bySource.set(frame.source, (bySource.get(frame.source) ?? 0) + 1);
  console.info(
    `${getTimestamp()} ${file}: ${frames.length} frames (${[...bySource]
      .map(([source, n]) => `${source} ${n}`)
      .join(", ")}) ${(raw / 1024 / 1024).toFixed(2)} MB raw → ${(
      block.length / 1024
    ).toFixed(
      0,
    )} KB stored (${((1 - block.length / raw) * 100).toFixed(1)}% saved)`,
  );
}

async function pollFeeds(): Promise<void> {
  for (const feed of feeds()) {
    try {
      const response = await fetch(feed.url, {
        cache: "no-store",
        headers: feed.headers,
      });
      if (!response.ok) {
        console.error(
          `${getTimestamp()} ${feed.source}: HTTP ${response.status}`,
        );
        continue;
      }
      add(feed.source, new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
      console.error(`${getTimestamp()} ${feed.source} failed:`, error);
    }
  }
}

async function pollTramTracker(): Promise<void> {
  // Sequential, not parallel: each of these is already a pooled fan-out over ~1650 and ~630 calls, and
  // running them at once would double the concurrency TramTracker sees for no gain in fidelity.
  try {
    add("tt-boards", Buffer.from(JSON.stringify(await scanAllStops())));
  } catch (error) {
    console.error(`${getTimestamp()} tt-boards failed:`, error);
  }
  try {
    const scan = await scanAllTrams();
    if (DROP_TT_RAW)
      for (const run of Object.values(scan.runs))
        for (const stop of run.stops) delete (stop as { raw?: string }).raw;
    add("tt-fleet", Buffer.from(JSON.stringify(scan)));
  } catch (error) {
    console.error(`${getTimestamp()} tt-fleet failed:`, error);
  }
}

async function main() {
  const configured = feeds();
  console.info(
    `${getTimestamp()} archiving to ${ARCHIVE_DIR}: GTFS-R every ${GTFSR_MS / 1000}s (${
      configured.map((feed) => feed.source).join(", ") || "none configured"
    }), TramTracker every ${TT_MS / 1000}s, block every ${
      BLOCK_MS / 60000
    } min${DROP_TT_RAW ? ", dropping tt-fleet `raw`" : ""}${
      Number.isFinite(RUN_MS) ? `, stopping after ${RUN_MS / 60000} min` : ""
    }`,
  );

  const started = Date.now();
  const timers = [
    setInterval(() => void pollFeeds(), GTFSR_MS),
    setInterval(() => void pollTramTracker(), TT_MS),
    setInterval(flush, BLOCK_MS),
  ];
  // Both sources once up front, so a short run still produces a representative block.
  await pollFeeds();
  await pollTramTracker();

  const stop = (why: string) => {
    console.info(`${getTimestamp()} ${why} — flushing`);
    for (const timer of timers) clearInterval(timer);
    flush();
    const hours = (Date.now() - started) / 3_600_000;
    console.info(
      `${getTimestamp()} ${blocksWritten} blocks, ${framesWritten} frames, ${(
        rawWritten /
        1024 /
        1024
      ).toFixed(
        1,
      )} MB raw → ${(storedWritten / 1024 / 1024).toFixed(1)} MB stored` +
        (hours > 0
          ? `; at this rate ${((storedWritten / 1024 / 1024 / hours) * 20).toFixed(0)} MB per 20-hour service day`
          : ""),
    );
    process.exit(0);
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => stop(signal));
  if (Number.isFinite(RUN_MS)) setTimeout(() => stop("time up"), RUN_MS);
}

if (process.argv[1]?.includes("archive-trams")) void main();
