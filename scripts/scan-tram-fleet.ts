// Ask TramTracker about every tram in the fleet, by fleet number, and keep the raw runs.
//
//   pnpm scan:tram-fleet            one scan, written to data/tram-fleet-scans/
//
// The companion to scan-tram-stops.ts: boards are the only way to discover which trams exist, the
// per-tram endpoint the only way to see a tram's own run (stops ahead, layover, headboard). The universe
// is getFleetRoster(), so nothing depends on a tram being out today, and the split between numbers
// answering with a run and with an empty one is a measurement. ~630 calls, cheap beside a stop scan.
import {
  parseDotNetDate,
  sameDayAs,
  ttGetNextPredictedArrivalTimeAtStopsForTramNo,
} from "@/app/api/tramtracker/ws3";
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
  /** ISO UTC, corrected for the endpoint's after-midnight +24h defect (see sameDayAs). */
  predicted: string | null;
  /** TramTracker's own string, kept so the correction above stays auditable. */
  raw: string;
  stopNo: number;
};

/** One tram's answer. `stops` empty means TramTracker knew the number but described no run. */
export type ScanRun = {
  atLayover: boolean;
  available: boolean;
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  headBoardRouteNo: string;
  routeNo: string;
  stops: ScanRunStop[];
  up: boolean;
  vehicleNo: number;
};

export type FleetScan = {
  durationMs: number;
  failed: number[];
  fleetFailed: number;
  fleetPolled: number;
  /** Fleet number → its run. A number that errored is in `failed` instead. */
  runs: Record<string, ScanRun>;
  /** ISO UTC; every run in one scan is within a few seconds of this. */
  scannedAt: string;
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
      const run =
        await ttGetNextPredictedArrivalTimeAtStopsForTramNo(vehicleNo);
      if (!run) return; // no object at all: not an error, just nothing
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
  // Named by the instant it describes, like the stop scans, so the two sets interleave chronologically.
  const file = path.join(
    FLEET_SCAN_DIR,
    `${scan.scannedAt.replace(/[:.]/g, "-")}.json.gz`,
  );
  fs.writeFileSync(file, await gzip(JSON.stringify(scan)));

  const answered = Object.values(scan.runs);
  const running = answered.filter((run) => run.stops.length > 0);
  const routes = new Set(running.map((run) => run.routeNo).filter(Boolean));
  const lengths = running.map((run) => run.stops.length).sort((a, b) => a - b);
  const median = lengths.length ? lengths[Math.floor(lengths.length / 2)] : 0;
  console.log(
    `${getTimestamp()} fleet scan: ${scan.fleetPolled} numbers polled (${scan.fleetFailed} failed), ` +
      `${answered.length} answered, ${running.length} with a run, ${routes.size} routes, ` +
      `median ${median} stops ahead, ${(scan.durationMs / 1000).toFixed(1)}s`,
  );
  console.log(`${getTimestamp()} wrote ${file}`);
}

if (process.argv[1]?.includes("scan-tram-fleet")) void main();
