import { registerCache } from "@/app/api/memory-report";
import { unpackBlock } from "@/app/lib/archive";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { cache } from "@/app/api/shared-cache";
import fs from "node:fs";
import path from "node:path";

// What the archive (scripts/archive-trams.ts) says a tram was doing, for times the running process never
// saw: the sweep's estimates only reach back to the current run and the process's uptime.
//
// Same reading rule as the live sweep: for each tram and stop, the last thing TramTracker said, since the
// final prediction before the tram passes is the closest to when it called. Per visit, not per stop
// (VISIT_GAP_MS): one word per stop kept only the newest of route 30's ten laps a morning.

const ARCHIVE_DIR = process.env.ARCHIVE_DIR ?? "data/tram-archive";
/** A block is named for when it opened, so the one covering `from` may have started up to this long
 *  earlier. Above archive-trams' block span: one block too many costs a decompress, one too few loses
 *  history. */
const BLOCK_LOOKBACK_MS = 15 * 60_000;

/**
 * How much later a prediction must be than the last one for the same tram and stop to count as a different
 * call rather than the same one refined. Measured over 4.1M mentions (1.7M forward steps):
 *
 *     0–3 min    1,502,693   the same call being refined: 88% of every forward step
 *     3–20 min     126,834   mostly a tram held at a layover, its next lap's stops jumping about
 *     20–30 min      1,413   the floor
 *     30–60 min      7,841   another lap
 *     >60 min       83,774   a much later lap, or the same stop tomorrow
 *
 * 30 minutes sits in the floor and under the tightest lap on the network (route 30, 41 minutes).
 */
export const VISIT_GAP_MS = 30 * 60_000;

/**
 * A mention joins the call nearest to it in time, not the most recent, because mentions arrive out of
 * order: a board lists a tram twice when two of its laps fall inside its horizon (6071 on stop 3596's board
 * for both its 06:14 and 06:55 calls), and "newest call" turned those two laps into forty.
 */
export function recordCall(
  calls: HistoryStop[],
  mention: HistoryStop,
  /** A clock reading (see isClockReading): it may open a new call but never overwrites a real
   *  prediction. */
  tentative = false,
): void {
  const near = calls.find(
    (call) => Math.abs(mention.at - call.at) <= VISIT_GAP_MS,
  );
  if (!near) {
    calls.push(mention);
    return;
  }
  if (tentative) return;
  // The same call again: keep the word heard last. By receipt, not arrival time, so two mentions from one
  // scan can't overwrite a later scan's.
  if (mention.heardAt >= near.heardAt) {
    near.at = mention.at;
    near.heardAt = mention.heardAt;
    near.source = mention.source;
    // Only ever forward, never back to empty: the two endpoints state different subsets of these.
    if (mention.headboard) near.headboard = mention.headboard;
    if (mention.headsign) near.headsign = mention.headsign;
    if (mention.up != null) near.up = mention.up;
    near.tentative = false;
  }
}

/** `routeNo` is per stop, not per tram: a tram runs several routes in a day, and each recorded run belongs
 *  to the route it was on then. */
export type HistoryStop = {
  /** When TramTracker predicted the tram at this stop: the closest thing to when it called. */
  at: number;
  /** What TramTracker said the tram was displaying and where it was going, as of this word; can disagree
   *  with the matched trip. Carried forward, not overwritten: the per-tram run gives only the headboard,
   *  so a plan word must not wipe a board's destination. `up` comes from the per-tram endpoint alone. */
  headboard: string;
  headsign: string;
  /** Receipt time of the frame that gave this prediction. Orders the run, where `at` can't: a stop's last
   *  word can be a re-prediction for the next tram or lap, far later than this call. */
  heardAt: number;
  routeNo: string;
  /** Which endpoint the last-heard word came from. `plan`: the tram's remaining stops
   *  (GetNextPredictedArrivalTimeAtStopsForTramNo). `board`: everything due at one stop
   *  (GetNextPredictedRoutesCollection).
   *
   *  The plan drops a stop the moment the tram is past while the board keeps re-predicting it, so board
   *  times are usually the sharper: heard a median 2s before the predicted time against the plan's 36s
   *  (p90 25s vs 104s). The plan is the better evidence for the pattern, and boards are the only source
   *  for the W-class cars the per-tram endpoint won't answer for (tram 1010). */
  source: "plan" | "board";
  stopId: string;
  /** Set while the only word for this call is a clock reading (see isClockReading); any real prediction
   *  replaces it. */
  tentative?: boolean;
  up: boolean | null;
};
export type TramHistory = {
  /** Every route the archive saw this tram on in the window. */
  routes: string[];
  stops: HistoryStop[];
  vehicleNo: number;
};

type BoardRow = {
  destination?: string;
  /** What the tram is displaying, including suffixed services GTFS has no route for (6a, 58a). */
  headBoardRouteNo?: string;
  predicted: string | null;
  routeNo: string;
  vehicleNo: number;
};
type BoardScan = { boards: Record<string, BoardRow[]> };
type FleetScan = {
  runs: Record<
    string,
    {
      /** Held at a terminus between laps. Absent from older blocks. */
      atLayover?: boolean;
      headBoardRouteNo?: string;
      routeNo: string;
      stops: { predicted: string | null; stopNo: number }[];
      /** Only the per-tram endpoint states a direction, so a tram it won't answer for (W-class) has
       *  none. */
      up?: boolean;
      vehicleNo: number;
    }
  >;
};

/** Archive blocks whose contents could fall in [from, to], oldest first. */
export function blocksFor(from: number, to: number): string[] {
  if (!fs.existsSync(ARCHIVE_DIR)) return [];
  const out: string[] = [];
  for (const day of fs.readdirSync(ARCHIVE_DIR).sort()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const dir = path.join(ARCHIVE_DIR, day);
    for (const file of fs.readdirSync(dir).sort()) {
      if (!file.endsWith(".zst")) continue;
      // The name is the instant the block opened, with `:` and `.` swapped for `-`.
      const opened = Date.parse(
        file
          .replace(".zst", "")
          .replace(
            /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,
            "$1:$2:$3.$4Z",
          ),
      );
      if (Number.isNaN(opened)) continue;
      if (opened >= from - BLOCK_LOOKBACK_MS && opened <= to)
        out.push(path.join(dir, file));
    }
  }
  return out;
}

/** One mention, reduced: the stop resolved to GTFS and the receipt time attached. */
export type Call = {
  at: number;
  headboard: string;
  headsign: string;
  heardAt: number;
  routeNo: string;
  source: "plan" | "board";
  stopId: string;
  /** A clock reading (see isClockReading). Carried out of the block because the real word for the stop is
   *  usually in another five-minute block; dropped here, it would overwrite the truth at merge time. */
  tentative?: boolean;
  up: boolean | null;
  vehicleNo: number;
};

/**
 * TramTracker answering for one tram in one fleet scan. Not a Call: a call needs a prediction to place,
 * while this is the only trace of a tram running with no predictions at all, such as one under test.
 */
export type Sighting = {
  /** The scan instant. */
  at: number;
  atLayover: boolean;
  headboard: string;
  routeNo: string;
  /** As Call.up; the oldest blocks did not keep it. */
  up: boolean | null;
  vehicleNo: number;
  withStops: boolean;
};

/** Blocks are immutable, so this only bounds memory: long enough that a plotting session reads each block
 *  once. */
const DIGEST_TTL_MS = 30 * 60_000;

/**
 * Whether a prediction is a clock reading rather than an arrival time. Once a lap TramTracker re-stamps
 * stops the tram has already passed with the moment it reaches its terminus (15:39:55 scan: tram 6071 read
 * 15:40:04 at five stops, four passed between 15:31 and 15:36), which landed them out of sequence and cut
 * the leg in two (/debug/vehicle's mini-runs).
 *
 * It takes both signals: sub-second milliseconds (real predictions land on a whole second; 1.5% of archived
 * rows don't) and a second shared by several of the tram's stops. Pairs and triples are ordinary ties (1%
 * and 5% carry ms); every group of four or more carries them.
 */
function isClockReading(at: number, stopsSharingSecond: number): boolean {
  return at % 1000 !== 0 && stopsSharingSecond > 1;
}

/**
 * One block's calls and fleet sightings, cached by path: a block is immutable and parsing is the cost of a
 * chart (a 24-hour window opens ~290 blocks; 43 s uncached). The window is not applied here, so one parse
 * serves every window. Reduced to calls before caching (~22,000 mentions to a few thousand rows), which
 * merges the same as one pass since a block is far shorter than VISIT_GAP_MS. One pass for both, since
 * decompressing is the expensive part.
 */
function readBlock(file: string): { calls: Call[]; sightings: Sighting[] } {
  const key = `tram-block:v7:${file}`;
  const hit = cache.get(key) as { calls: Call[]; sightings: Sighting[] } | null;
  if (hit) return hit;

  let frames;
  try {
    frames = unpackBlock(fs.readFileSync(file));
  } catch {
    // a half-written block is history we don't have, not a reason to fail the request
    return { calls: [], sightings: [] };
  }
  const sightings: Sighting[] = [];
  const calls = new Map<string, HistoryStop[]>();
  const owner = new Map<string, number>();
  // Interned: the same handful of route strings repeat on every row.
  const internedRoutes = new Map<string, string>();

  for (const frame of frames) {
    // Gathered before recording: a second several of one tram's stops share in this scan is not an arrival
    // time (see isClockReading).
    const scanned: {
      at: number;
      headboard: string;
      headsign: string;
      routeNo: string;
      stopId: string;
      up: boolean | null;
      vehicleNo: number;
    }[] = [];
    const source: "plan" | "board" =
      frame.source === "tt-fleet" ? "plan" : "board";
    /** (tram, route, second) → how many of the tram's stops that second was given to in this scan. */
    const stopsPerSecond = new Map<string, number>();
    const gather = (
      vehicleNo: number,
      rawRoute: string,
      stopNo: number,
      predicted: string | null,
      labels: { headboard?: string; headsign?: string; up?: boolean } = {},
    ) => {
      if (!vehicleNo || vehicleNo < 0 || !predicted) return;
      const at = Date.parse(predicted);
      if (Number.isNaN(at)) return;
      const stopId = TRAM_STOP_MAP[stopNo];
      if (!stopId) return; // no GTFS stop to place it against
      const routeNo =
        internedRoutes.get(rawRoute) ??
        (internedRoutes.set(rawRoute, rawRoute), rawRoute);
      scanned.push({
        vehicleNo,
        routeNo,
        stopId,
        at,
        headboard: labels.headboard ?? "",
        headsign: labels.headsign ?? "",
        up: labels.up ?? null,
      });
      const second = `${vehicleNo}|${routeNo}|${Math.floor(at / 1000)}`;
      stopsPerSecond.set(second, (stopsPerSecond.get(second) ?? 0) + 1);
    };

    if (frame.source === "tt-boards") {
      const scan = JSON.parse(
        Buffer.from(frame.body).toString("utf8"),
      ) as BoardScan;
      for (const [stopNo, rows] of Object.entries(scan.boards))
        for (const row of rows)
          gather(row.vehicleNo, row.routeNo, Number(stopNo), row.predicted, {
            headboard: row.headBoardRouteNo,
            headsign: row.destination,
          });
    } else if (frame.source === "tt-fleet") {
      const scan = JSON.parse(
        Buffer.from(frame.body).toString("utf8"),
      ) as FleetScan;
      for (const run of Object.values(scan.runs)) {
        const before = scanned.length;
        for (const stop of run.stops)
          gather(run.vehicleNo, run.routeNo, stop.stopNo, stop.predicted, {
            headboard: run.headBoardRouteNo,
            up: run.up,
          });
        // Recorded whether or not the answer had anything placeable: on 2026-09-10, 27 trams had a route
        // and no usable prediction all day, 22 of them never on a stop board either.
        if (run.vehicleNo > 0)
          sightings.push({
            vehicleNo: run.vehicleNo,
            routeNo: run.routeNo,
            at: frame.at,
            headboard: run.headBoardRouteNo ?? "",
            up: run.up ?? null,
            atLayover: run.atLayover ?? false,
            withStops: scanned.length > before,
          });
      }
    } else continue;

    for (const row of scanned) {
      const key = `${row.vehicleNo}|${row.routeNo}|${row.stopId}`;
      let made = calls.get(key);
      if (!made) {
        calls.set(key, (made = []));
        owner.set(key, row.vehicleNo);
      }
      const tentative = isClockReading(
        row.at,
        stopsPerSecond.get(
          `${row.vehicleNo}|${row.routeNo}|${Math.floor(row.at / 1000)}`,
        ) ?? 0,
      );
      recordCall(
        made,
        {
          stopId: row.stopId,
          at: row.at,
          heardAt: frame.at,
          routeNo: row.routeNo,
          source,
          headboard: row.headboard,
          headsign: row.headsign,
          up: row.up,
          tentative,
        },
        tentative,
      );
    }
  }

  const out: Call[] = [];
  for (const [key, made] of calls)
    for (const call of made)
      out.push({
        vehicleNo: owner.get(key)!,
        routeNo: call.routeNo,
        stopId: call.stopId,
        at: call.at,
        heardAt: call.heardAt,
        source: call.source,
        headboard: call.headboard,
        headsign: call.headsign,
        up: call.up,
        tentative: call.tentative,
      });
  const digest = { calls: out, sightings };
  cache.put(key, digest, DIGEST_TTL_MS);
  return digest;
}

export function callsInBlock(file: string): Call[] {
  return readBlock(file).calls;
}

/** One entry per tram per fleet scan. */
export function sightingsInBlock(file: string): Sighting[] {
  return readBlock(file).sightings;
}

/**
 * Every tram the archive saw between `from` and `to`, straight from the blocks. The app reads the store
 * (readTramHistory in tram-index.ts); this is the definition scripts/check-tram-store.ts compares it
 * against. Boards are how a tram is discovered, plans its own run; a stop named by both takes the
 * later-recorded prediction.
 */
export function readTramHistoryFromBlocks(
  from: number,
  to: number,
): Map<number, TramHistory> {
  const key = `tram-history:v5:${Math.floor(from / 60_000)}:${Math.floor(to / 60_000)}`;
  const hit = cache.get(key) as Map<number, TramHistory> | null;
  if (hit) return hit;

  const out = new Map<number, TramHistory>();
  // vehicle → `route|stop` → every call the tram made there (see recordCall).
  const visits = new Map<number, Map<string, HistoryStop[]>>();
  for (const file of blocksFor(from, to))
    for (const call of callsInBlock(file)) {
      if (call.at < from || call.at > to) continue;
      let tram = out.get(call.vehicleNo);
      if (!tram) {
        tram = { vehicleNo: call.vehicleNo, routes: [], stops: [] };
        out.set(call.vehicleNo, tram);
        visits.set(call.vehicleNo, new Map());
      }
      if (call.routeNo && !tram.routes.includes(call.routeNo))
        tram.routes.push(call.routeNo);
      const key = `${call.routeNo}|${call.stopId}`;
      const calls = visits.get(call.vehicleNo)!;
      let made = calls.get(key);
      if (!made) calls.set(key, (made = []));
      // A fresh object: the cached block digest must not be mutated by a merge.
      recordCall(
        made,
        {
          stopId: call.stopId,
          at: call.at,
          heardAt: call.heardAt,
          routeNo: call.routeNo,
          source: call.source,
          headboard: call.headboard,
          headsign: call.headsign,
          up: call.up,
        },
        call.tentative,
      );
    }

  for (const [vehicleNo, calls] of visits) {
    const tram = out.get(vehicleNo)!;
    // By receipt, then predicted time: receipt is the order the run was described in.
    tram.stops = [...calls.values()]
      .flat()
      .sort((a, b) => a.heardAt - b.heardAt || a.at - b.at);
  }
  cache.put(key, out, 30_000);
  return out;
}

/** So a caller can say "no history" rather than "no trams". */
export function hasTramHistory(): boolean {
  return blocksFor(0, Date.now()).length > 0;
}

// Sizes for /api/debug/memory.
registerCache("tram-history", cache);
