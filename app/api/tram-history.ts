import { unpackBlock } from "@/app/lib/archive";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import cache from "memory-cache";
import fs from "node:fs";
import path from "node:path";

// What the archive says a tram was doing, for times the running process never saw.
//
// The sweep's own estimates only reach back as far as the current run and the process's own uptime, which
// is why a chart can show a tram's last twenty minutes and nothing before it. The archive (see
// scripts/archive-trams.ts) holds every board and every plan as they were received, so a tram's whole day
// is recoverable — which is the point: with a day on disk the matching logic can be run against tagged
// ground truth instead of against whatever happens to be live.
//
// One reading rule, the same one the live sweep uses: for each tram and stop, the LAST thing TramTracker
// said about it. A board keeps re-predicting a stop as the tram approaches, and the final prediction
// before the tram passes is the closest thing to when it actually called there.
//
// Per VISIT, though, not per stop — see VISIT_GAP_MS. A tram calls at the same stop again on every lap,
// and one last word per stop keeps only the newest of them: route 30's trams were recorded calling at
// some stops ten times over a morning, the read kept the last one each, and a day of route 30 came out
// as the twenty minutes before now.

const ARCHIVE_DIR = process.env.ARCHIVE_DIR ?? "data/tram-archive";
/** How far before a window's start to open blocks: a block is named for when it OPENED, so the one
 *  covering `from` may have started up to this long earlier. Matches archive-trams' default block span
 *  with room to spare — reading one block too many costs a decompress, missing one loses history. */
const BLOCK_LOOKBACK_MS = 15 * 60_000;

/**
 * How much later a prediction must be than the last one for the same tram and stop before it describes a
 * different CALL rather than the same one refined.
 *
 * TramTracker re-predicts a stop on every scan while a tram approaches, and the prediction wanders as the
 * tram runs early or late, so a stream of mentions has to be cut into visits somewhere. Where it is cut
 * decides whether a day of history survives or collapses onto its last lap.
 *
 * Measured over the whole archive — 4.1M mentions, 1.7M consecutive pairs where the prediction moved
 * forward — the two populations are far apart, with a floor between them:
 *
 *     0–3 min    1,502,693   the same call being refined: 88% of every forward step
 *     3–20 min     126,834   mostly a tram held at a layover, its next lap's stops jumping about
 *     20–30 min      1,413   the floor
 *     30–60 min      7,841   another lap
 *     >60 min       83,774   a much later lap, or the same stop tomorrow
 *
 * 30 minutes sits in that floor, and comfortably under the shortest round trip any tram makes back to
 * one of its own stops — route 30's laps, the tightest on the network, are 41 minutes apart. So it can
 * neither split one call in two nor merge two laps into one.
 */
export const VISIT_GAP_MS = 30 * 60_000;

/**
 * Record one thing TramTracker said about a stop into the calls a tram has made there.
 *
 * A mention joins the call it is NEAREST to in time, not the most recent one, because mentions do not
 * arrive in the order the tram makes them: one stop board lists the same tram twice when two of its laps
 * fall inside the board's horizon — 6071 was on stop 3596's board for both its 06:14 and its 06:55 call,
 * in every scan from 05:25 onwards. Read as "the newest call, then a later one", every scan opened a new
 * call and those two laps came back as forty.
 */
export function recordCall(
  calls: HistoryStop[],
  mention: HistoryStop,
  /** True when this mention is a clock reading rather than an arrival time — see isClockReading. Such a
   *  mention may name a call we have never heard of, but may not overwrite what a real prediction said. */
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
  // The same call said again: keep the word heard LAST, which is the closest to when the tram actually
  // got there. By receipt, not by arrival time — two mentions in one scan are heard at the same instant
  // and neither should overwrite a later scan's.
  if (mention.heardAt >= near.heardAt) {
    near.at = mention.at;
    near.heardAt = mention.heardAt;
    near.source = mention.source;
    // Only ever forward, never back to nothing: the two endpoints state different subsets of these.
    if (mention.headboard) near.headboard = mention.headboard;
    if (mention.headsign) near.headsign = mention.headsign;
    if (mention.up != null) near.up = mention.up;
    // A real prediction settles a call that a crowded instant had only sketched.
    near.tentative = false;
  }
}

/** `routeNo` is per stop, not per tram: a tram runs several routes through a day, and a recorded run
 *  belongs to the route it was running THEN. Attributing its whole history to whatever it happens to be
 *  on now would draw yesterday's route-6 run on today's route-72 chart. */
export type HistoryStop = {
  /** The time TramTracker PREDICTED the tram at this stop — the closest thing to when it called there. */
  at: number;
  /** What TramTracker said the tram was DISPLAYING and where it said it was going, as of this word.
   *
   *  Kept per stop because they are the only account of the run TramTracker itself gives, and they can
   *  disagree with the trip the matcher lands on — the point of showing both. Carried forward rather than
   *  overwritten: a board states both, the per-tram run states the headboard only, so a plan word must
   *  not wipe a destination a board had already given. `up` is the run's own direction and comes from the
   *  per-tram endpoint alone. */
  headboard: string;
  headsign: string;
  /** When we HEARD it: the receipt time of the frame that gave this prediction.
   *
   *  Kept because the two answer different questions and only one of them is reliable for ordering. A
   *  stop's last word can belong to the NEXT run — TramTracker re-predicts a stop once a following tram
   *  or a following lap is due there, and that prediction's time is far later than the call we cared
   *  about, which puts the stop out of sequence and splits one run into several. Receipt order follows
   *  the tram: TramTracker talks about a run's stops while that run is current. */
  heardAt: number;
  routeNo: string;
  /** Which TramTracker endpoint the word being shown came from — whichever WON, i.e. was heard last, not
   *  whichever spoke first.
   *
   *  `plan` is the tram's own answer (GetNextPredictedArrivalTimeAtStopsForTramNo): every stop left in
   *  its run. `board` is a stop's answer (GetNextPredictedRoutesCollection): everything due at that one
   *  stop. Both describe the same stop for most of a run, and which one ends up as the last word is
   *  decided at the moment the tram passes — a race the board usually wins.
   *
   *  The plan SHRINKS as the tram progresses, so a stop drops out of it the instant the tram is past;
   *  the board keeps re-predicting until the same moment, and the two are polled seconds apart. Tram 5006
   *  at Victoria St & Sydney Rd: the plan named it at 13:13:29 (predicting 13:15:30), the board at
   *  13:15:23 (predicting 13:15:48), and by the 13:15:29 plan the stop was gone. So the board's word was
   *  both later and closer to the event.
   *
   *  Which means a board-sourced time is generally the SHARPER of the two, not the weaker: measured over
   *  a day, board words were heard a median 2s before the time they predicted against the plan's 36s
   *  (p90 25s against 104s). Where the plan is the better evidence is the PATTERN — which stops a run
   *  serves at all — and that is what the matcher leans on. It is also the only source that exists for
   *  the W-class cars the per-tram endpoint won't answer for: tram 1010's whole day is boards. */
  source: "plan" | "board";
  stopId: string;
  /** Set while the only word we have for this call is a clock reading — the tram's "now" written across
   *  several of its stops at once (see isClockReading) rather than an estimate for this one. A placeholder:
   *  any real prediction replaces it. */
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
  /** What the tram is physically displaying — carries the suffixed services (6a, 58a) that GTFS has no
   *  route for at all. Boards only; the per-tram run gives one too but no destination. */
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
      /** Held at a terminus between laps. Absent from blocks written before the fleet scan kept it. */
      atLayover?: boolean;
      headBoardRouteNo?: string;
      routeNo: string;
      stops: { predicted: string | null; stopNo: number }[];
      /** TramTracker's own direction for the run. Only the per-tram endpoint states it — a board row
       *  doesn't — so a tram it won't answer for (W-class) never has one. */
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
  /** Set when this word is a clock reading rather than an arrival time — see isClockReading.
   *  Carried out of the block because a block is five minutes and the real word for the stop is usually
   *  in a different one: dropped here, the flush would be blocked within its own block and then
   *  overwrite the truth at merge time, which is exactly what it did. */
  tentative?: boolean;
  up: boolean | null;
  vehicleNo: number;
};

/**
 * TramTracker answering for one tram, in one scan of the fleet.
 *
 * The counterpart to a Call, and deliberately not one: a call is a tram AT A STOP, so it can only exist
 * where there was a prediction to place. This says only that the fleet endpoint knew the number and what
 * route it gave — which is all there is to say about a tram running with no predictions at all, and the
 * only trace a tram under test leaves.
 */
export type Sighting = {
  /** The scan instant. A sighting has no predicted time of its own, so this is the only time it carries. */
  at: number;
  atLayover: boolean;
  headboard: string;
  routeNo: string;
  /** As Call.up: only the per-tram endpoint states a direction, and the oldest blocks did not keep it. */
  up: boolean | null;
  vehicleNo: number;
  /** Whether this scan's answer also produced at least one call. */
  withStops: boolean;
};

/** How long a parsed block is kept. A block never changes once written, so this is purely about memory:
 *  long enough that a session of plotting reads each block once, short enough that an idle process gives
 *  the space back. */
const DIGEST_TTL_MS = 30 * 60_000;

/**
 * Whether a prediction is a clock reading rather than an arrival time.
 *
 * Once a lap, TramTracker re-stamps stops the tram has ALREADY passed with the moment it reaches its
 * terminus: in the 15:39:55 scan, tram 6071 read 15:40:04 at Melbourne Central, Exhibition St, Victoria
 * St, Nicholson St AND St Vincents Plaza at once, having genuinely passed the first four between 15:31
 * and 15:36. One scan later they were back to their next-lap times. Taken as the last word those stops
 * jump minutes forward, land out of sequence, and the leg gets cut in two — which is where
 * /debug/vehicle's mini-runs came from.
 *
 * Two things together identify it, and neither alone will do:
 *
 *  · MILLISECONDS. A TramTracker prediction lands on a whole second — 15:40:42.000. The re-stamped ones
 *    carry sub-second values (.310, .417, .420, .424) because they are the instant the response was
 *    composed, not an estimate. 53,243 of 3,443,737 archived rows carry them, 1.5%.
 *  · A SHARED SECOND. A tram cannot arrive at two stops in the same second, so a millisecond value one
 *    stop holds alone is just "it is here now" — true, useful, and kept. It is only when several of the
 *    tram's stops carry the same second that the value is being written across them wholesale.
 *
 * Grouped by second, the archive splits cleanly: 466,711 pairs and 14,083 triples, of which just 1% and
 * 5% carry milliseconds — ordinary ties, left alone — and then every single group of four or more (216
 * fours, 45 fives, and on up to one of 54 stops at once) carries them, without exception.
 */
function isClockReading(at: number, stopsSharingSecond: number): boolean {
  return at % 1000 !== 0 && stopsSharingSecond > 1;
}

/**
 * One block's contents: the calls it describes, and the trams the fleet endpoint answered for.
 *
 * Cached by path, because a block is immutable once written and re-reading it is the whole cost of a
 * chart: a 24-hour window opens ~290 blocks, and the JSON in them — a board scan alone is a megabyte —
 * is what made that read take 43 seconds. The window is deliberately NOT applied here, so one parse
 * serves every window that reaches the block.
 *
 * Reduced before caching, not stored raw: within one five-minute block a stop is mentioned on every scan,
 * so collapsing to calls first turns ~22,000 mentions into a few thousand rows. Merging those across
 * blocks afterwards gives the same answer as merging every mention in one pass, since a block is far
 * shorter than VISIT_GAP_MS.
 *
 * Both halves come out of ONE pass because unpacking is the expensive part — decompressing a block twice
 * to read it two ways would double the cost of every backfill for nothing.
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
  // TramTracker names the same handful of routes on every row; interning them keeps one string each
  // rather than one per mention.
  const routes = new Map<string, string>();

  for (const frame of frames) {
    // A scan's rows are gathered before any is recorded, because whether a row means anything depends on
    // the rest of the scan: an instant several of one tram's stops share at once is not an arrival time.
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
    const crowd = new Map<string, number>();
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
        routes.get(rawRoute) ?? (routes.set(rawRoute, rawRoute), rawRoute);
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
      crowd.set(second, (crowd.get(second) ?? 0) + 1);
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
        // A tram is in scan.runs because TramTracker answered for its number, which is a fact about the
        // tram whether or not the answer carried anything we could place. Recorded here rather than left
        // to the calls above, because the calls cannot hold it: measured over 2026-09-10, 27 trams went a
        // whole day with a route and no usable prediction, and 22 of those were never named by a stop
        // board either — invisible in every table we had. A tram under test is the same shape.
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
        crowd.get(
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

/** One block's calls. */
export function callsInBlock(file: string): Call[] {
  return readBlock(file).calls;
}

/** Every time the fleet endpoint answered for a tram in this block, one entry per tram per scan. */
export function sightingsInBlock(file: string): Sighting[] {
  return readBlock(file).sightings;
}

/**
 * Every tram the archive saw between `from` and `to`, straight from the blocks.
 *
 * The store (see readTramHistory in tram-index.ts) is what the app reads; this stays because it is the
 * definition the store is built to agree with, and a parity check between the two is the only way to know
 * that it does.
 *
 * Read from both TramTracker sources, because they answer different halves of the question: the stop
 * boards are the only way a tram is DISCOVERED, and the per-tram plans are the only account of a tram's
 * own run. A stop named by both takes whichever prediction was recorded later.
 *
 * Cached, because a chart window reopens the same blocks on every poll and decompressing them is the
 * expensive part — a block is a few megabytes raw.
 */
export function readTramHistoryFromBlocks(
  from: number,
  to: number,
): Map<number, TramHistory> {
  const key = `tram-history:v5:${Math.floor(from / 60_000)}:${Math.floor(to / 60_000)}`;
  const hit = cache.get(key) as Map<number, TramHistory> | null;
  if (hit) return hit;

  const out = new Map<number, TramHistory>();
  // (route, stop) → every CALL a tram made there, each holding the last thing said about it (recordCall).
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
      // A fresh object each time: the cached digest must not be mutated by a merge, or the next window
      // to open this block would read a call that had already been moved.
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
    // Ordered by when we HEARD each one, then by the time predicted. Receipt first because that is the
    // order the tram's run was described in; prediction only breaks ties within one frame.
    tram.stops = [...calls.values()]
      .flat()
      .sort((a, b) => a.heardAt - b.heardAt || a.at - b.at);
  }
  cache.put(key, out, 30_000);
  return out;
}

/** Whether anything has been archived at all — so a caller can say "no history" rather than "no trams". */
export function hasTramHistory(): boolean {
  return blocksFor(0, Date.now()).length > 0;
}
