// Poll EVERY stop TramTracker serves and keep the raw boards.
//
//   pnpm scan:tram-stops            one scan, written to data/tram-stop-scans/
//
// This is the ground truth the curated TRAM_SWEEP_STOPS list is measured against: with every stop polled
// at one moment, whatever trams exist are in here, so any tram a smaller list misses is a real miss and
// not an artefact of when it ran. The raw board rows are kept rather than a summary — the interesting
// questions (does this stop set see every tram? how many sightings does it give each one? how far back
// does a board reach?) all get asked of the same scan afterwards, and re-scanning to answer a new one
// would compare against a different network.
//
// Cost is ~1650 calls, about 15s at CONCURRENCY 8. That's five times a normal sweep, so it's a tool run
// deliberately, not something the app does.
import {
  ttGetNextPredictedRoutesCollection,
  parseDotNetDate,
} from "@/app/api/tramtracker/ws3";
import { getTramDirectory } from "@/app/api/tram-sweep";
import { getTimestamp } from "@/app/lib/timestamp";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";

const gzip = promisify(gzipCb);
const CONCURRENCY = 8;
export const SCAN_DIR = "data/tram-stop-scans";

/** One board row, trimmed to what any later analysis could want. */
export type ScanSighting = {
  airConditioned: boolean;
  destination: string;
  headBoardRouteNo: string;
  lowFloor: boolean;
  /** ISO UTC, or null when TramTracker gave no time. */
  predicted: string | null;
  routeNo: string;
  vehicleNo: number;
};

export type StopScan = {
  /** StopNo → its board, in the order TramTracker returned it. Empty array = the board answered with
   *  nothing (a terminus platform, or simply no tram due); a stop that ERRORED is in `failed` instead. */
  boards: Record<string, ScanSighting[]>;
  durationMs: number;
  failed: number[];
  /** ISO UTC — every board in one scan is within a few seconds of this. */
  scannedAt: string;
  stopsFailed: number;
  stopsPolled: number;
};

async function pool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) return;
        out[index] = await fn(items[index]);
      }
    }),
  );
  return out;
}

export async function scanAllStops(): Promise<StopScan> {
  const started = Date.now();
  // The directory is every stop TramTracker files under a route — which is the network as IT sees it,
  // the right universe for "did a smaller list miss anything".
  const { points } = await getTramDirectory();
  const stopNos = [...points.keys()].sort((a, b) => a - b);
  const failed: number[] = [];
  const boards: Record<string, ScanSighting[]> = {};
  await pool(stopNos, CONCURRENCY, async (stopNo) => {
    try {
      const rows = (await ttGetNextPredictedRoutesCollection(stopNo)) ?? [];
      boards[stopNo] = rows.map((row) => ({
        vehicleNo: Number(row.VehicleNo ?? 0),
        routeNo: String(row.RouteNo ?? ""),
        headBoardRouteNo: String(row.HeadBoardRouteNo ?? ""),
        destination: String(row.Destination ?? ""),
        predicted: parseDotNetDate(row.PredictedArrivalDateTime),
        lowFloor: Boolean(row.IsLowFloorTram),
        airConditioned: Boolean(row.AirConditioned),
      }));
    } catch {
      failed.push(stopNo);
    }
  });
  return {
    scannedAt: new Date().toISOString(),
    stopsPolled: stopNos.length,
    stopsFailed: failed.length,
    durationMs: Date.now() - started,
    boards,
    failed: failed.sort((a, b) => a - b),
  };
}

/** Every scan kept on disk, oldest first. */
export function listScans(): string[] {
  if (!fs.existsSync(SCAN_DIR)) return [];
  return fs
    .readdirSync(SCAN_DIR)
    .filter((name) => name.endsWith(".json.gz"))
    .sort()
    .map((name) => path.join(SCAN_DIR, name));
}

async function main() {
  const scan = await scanAllStops();
  fs.mkdirSync(SCAN_DIR, { recursive: true });
  // Named by the instant it describes, so scans sort chronologically and none overwrites another —
  // comparing two times of day is the obvious next question and it needs both to still exist.
  const file = path.join(
    SCAN_DIR,
    `${scan.scannedAt.replace(/[:.]/g, "-")}.json.gz`,
  );
  fs.writeFileSync(file, await gzip(JSON.stringify(scan)));
  const trams = new Set<number>();
  let rows = 0;
  for (const board of Object.values(scan.boards))
    for (const row of board) {
      rows++;
      if (row.vehicleNo) trams.add(row.vehicleNo);
    }
  const withRows = Object.values(scan.boards).filter(
    (b) => b.length > 0,
  ).length;
  console.info(
    getTimestamp(),
    `scan: ${scan.stopsPolled} stops (${withRows} with a board, ${scan.stopsFailed} failed), ` +
      `${rows} rows, ${trams.size} distinct trams, ${(scan.durationMs / 1000).toFixed(1)}s`,
  );
  console.info(getTimestamp(), `wrote ${file}`);
  // node:sqlite and the fetch agent keep the loop alive; nothing is pending that we care about.
  process.exit(0);
}

if (process.argv[1]?.endsWith("scan-tram-stops.ts")) void main();
