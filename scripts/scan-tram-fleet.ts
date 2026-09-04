// Ask TramTracker about EVERY tram in the fleet, by fleet number, and keep the raw runs.
//
//   pnpm scan:tram-fleet            one scan, written to data/tram-fleet-scans/
//
// The companion to scan-tram-stops.ts, from the other end of the same network. That one polls stop
// BOARDS, which is the only way to discover which trams exist; this one polls the per-tram endpoint for
// every number in the roster, which is the only way to see a tram's own run — the stops it says are
// ahead of it, whether it's at a layover, and the headboard it's carrying. Neither is derivable from the
// other: a board names a tram without describing its run, and a run describes a tram without saying
// which stops could have seen it.
//
// The universe is `getFleetRoster()` — the same enumeration the vehicle search uses to accept an id, so
// nothing here depends on a tram being out today. That is the point: a number that answers with a run is
// a tram in service, a number that answers with an empty run is one TramTracker knows and has nothing to
// say about, and the split between them is a measurement rather than an assumption.
//
// Cost is ~630 calls, well under a stop scan's ~1650, so it is cheap to pair the two.
import {
  parseDotNetDate,
  sameDayAs,
  ttGetNextPredictedArrivalTimeAtStopsForTramNo,
} from "@/app/api/tramtracker";
import { getFleetRoster } from "@/app/lib/fleet";
import { getTimestamp } from "@/app/lib/timestamp";
import { RouteType } from "@/types/gtfs";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";

const gzip = promisify(gzipCb);
const CONCURRENCY = 8;
export const FLEET_SCAN_DIR = "data/tram-fleet-scans";

/** One stop of a tram's run, as TramTracker gave it. */
export type ScanRunStop = {
  stopNo: number;
  /** ISO UTC, corrected for the endpoint's after-midnight +24h defect (see sameDayAs). */
  predicted: string | null;
  /** TramTracker's own string, kept so the correction above stays auditable. */
  raw: string;
};

/** One tram's answer. `stops` empty means TramTracker knew the number but described no run. */
export type ScanRun = {
  vehicleNo: number;
  routeNo: string;
  headBoardRouteNo: string;
  up: boolean;
  atLayover: boolean;
  available: boolean;
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  stops: ScanRunStop[];
};

export type FleetScan = {
  /** ISO UTC — every run in one scan is within a few seconds of this. */
  scannedAt: string;
  fleetPolled: number;
  fleetFailed: number;
  durationMs: number;
  /** Fleet number → its run. A number that ERRORED is in `failed` instead. */
  runs: Record<string, ScanRun>;
  failed: number[];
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

export async function scanAllTrams(): Promise<FleetScan> {
  const started = Date.now();
  const fleetNumbers = getFleetRoster()
    .filter((entry) => entry.routeType === RouteType.Tram)
    .map((entry) => Number(entry.id))
    .sort((a, b) => a - b);
  const failed: number[] = [];
  const runs: Record<string, ScanRun> = {};
  const now = Date.now();
  await pool(fleetNumbers, CONCURRENCY, async (vehicleNo) => {
    try {
      const run = await ttGetNextPredictedArrivalTimeAtStopsForTramNo(vehicleNo);
      if (!run) return; // TramTracker returned no object at all — not an error, just nothing
      runs[vehicleNo] = {
        vehicleNo: Number(run.VehicleNo ?? vehicleNo),
        routeNo: String(run.RouteNo ?? ""),
        headBoardRouteNo: String(run.HeadBoardRouteNo ?? ""),
        up: Boolean(run.Up),
        atLayover: Boolean(run.AtLayover),
        available: Boolean(run.Available),
        hasDisruption: Boolean(run.HasDisruption),
        hasSpecialEvent: Boolean(run.HasSpecialEvent),
        stops: (run.NextPredictedStopsDetails ?? []).map((stop) => ({
          stopNo: Number(stop.StopNo),
          predicted: sameDayAs(
            parseDotNetDate(stop.PredictedArrivalDateTime),
            now,
          ),
          raw: String(stop.PredictedArrivalDateTime ?? ""),
        })),
      };
    } catch {
      failed.push(vehicleNo);
    }
  });
  return {
    scannedAt: new Date().toISOString(),
    fleetPolled: fleetNumbers.length,
    fleetFailed: failed.length,
    durationMs: Date.now() - started,
    runs,
    failed: failed.sort((a, b) => a - b),
  };
}

/** Stored fleet scans, oldest first. */
export function listFleetScans(): string[] {
  if (!fs.existsSync(FLEET_SCAN_DIR)) return [];
  return fs
    .readdirSync(FLEET_SCAN_DIR)
    .filter((name) => name.endsWith(".json.gz"))
    .sort()
    .map((name) => path.join(FLEET_SCAN_DIR, name));
}

async function main() {
  const scan = await scanAllTrams();
  fs.mkdirSync(FLEET_SCAN_DIR, { recursive: true });
  // Named by the instant it describes, matching the stop scans, so the two sets interleave
  // chronologically and a pair taken together is obvious.
  const file = path.join(
    FLEET_SCAN_DIR,
    `${scan.scannedAt.replace(/[:.]/g, "-")}.json.gz`,
  );
  fs.writeFileSync(file, await gzip(JSON.stringify(scan)));

  const answered = Object.values(scan.runs);
  const running = answered.filter((run) => run.stops.length > 0);
  const routes = new Set(running.map((run) => run.routeNo).filter(Boolean));
  const lengths = running
    .map((run) => run.stops.length)
    .sort((a, b) => a - b);
  const median = lengths.length
    ? lengths[Math.floor(lengths.length / 2)]
    : 0;
  console.log(
    `${getTimestamp()} fleet scan: ${scan.fleetPolled} numbers polled (${scan.fleetFailed} failed), ` +
      `${answered.length} answered, ${running.length} with a run, ${routes.size} routes, ` +
      `median ${median} stops ahead, ${(scan.durationMs / 1000).toFixed(1)}s`,
  );
  console.log(`${getTimestamp()} wrote ${file}`);
}

if (process.argv[1]?.includes("scan-tram-fleet")) void main();
