import {
  footOnShape,
  MAX_LEG_METRES,
  placeOnShape,
  snapToShape,
} from "./shape-place";
import {
  alongAcross,
  bearing as bearingBetween,
  bearingDiff,
} from "@/app/lib/geo";
import {
  awaitingRunStart,
  currentLeg,
  dequantisePlan,
  DRIFT_MAX_METRES,
  driftGain,
  DWELL_MS,
  MAX_FIX_OFFSET_METRES,
  legProgress,
  nextDispute,
  positionDrift,
  currentRunEstimates,
  runPlanEnd,
  splitSightingsIntoRuns,
  interpolate,
  PlanStop,
  planOffset,
  TRACK_TTL_MS,
  TramTrack,
} from "@/app/lib/tram-progress";
import {
  BOARD_TTL_MS,
  putPlanCalls,
  putSweptBoards,
  tripWasReplaced,
  type PlanCall,
} from "@/app/api/tram-boards";
import { TRAMTRACKER_ENABLED, VEHICLES } from "@/app/constants";
import { getTramFix } from "@/app/api/tram-fixes";
import { getFleetRoster } from "@/app/lib/fleet";
import { once } from "@/app/lib/once";
import { getTimestamp } from "@/app/lib/timestamp";
import { pollForever } from "@/app/lib/poll";
import cache from "memory-cache";
import { RouteType } from "@/types/gtfs";
import {
  UnplacedTram,
  TramService,
  TramSighting,
  TramSweep,
} from "@/types/tram-sweep";
import { gtfsLocalToUtcIso } from "@/app/lib/gtfs";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { TRAM_SWEEP_STOPS } from "@/app/lib/tram-sweep-stops";
import {
  coherentShapeForTrip,
  tripStartsAfter,
  getRouteIdByNumber,
  getStopCoords,
  matchTramServiceTrip,
  matchTramServiceTrips,
  matchTramTrip,
  stopOrderForTrip,
  stopTimesForTrip,
  tramRouteStops,
} from "./util";
import {
  parseDotNetDate,
  runIsStale,
  sameDayAs,
  gtfsStopIdsForStopNos,
  ttGetNextPredictedArrivalTimeAtStopsForTramNo,
  ttGetNextPredictedRoutesCollection,
  ttGetRouteStopsByRoute,
  ttGetRouteSummaries,
  tramTrackerReachable,
} from "@/app/api/tramtracker/ws3";
import { processShared } from "@/app/lib/process-shared";

// ONE sweep per server process, whichever copy of this module is asking.
//
// Under Turbopack the poller started from instrumentation.ts and the route handlers load SEPARATE copies
// of this module. With its state at module scope that made two independent sweep engines, each feeding
// half the app: the poller swept every minute into a copy that only the GTFS-R merge read
// (assignedTramTrip, sweptTramHeadboard), while the routes swept their own copy only when asked. Upstream
// took two board passes a minute, and on a 12-hour server the routes were serving boards 197-364s old
// while the poller's fresh ones sat unread. Every piece of mutable state below is therefore pinned per
// process (see processShared): one cycle in flight, one cache, one set of tracks.
//
// Bump the version when the shape of anything stored here changes — a copy evaluated after an edit
// adopts the objects already pinned, and must not read fields they were created without.
const NAMESPACE = "tram-sweep:v1";
/** The sweep's own cache (the swept fleet and the route directory). Not memory-cache's default
 *  instance, which is per module copy like everything else. */
const sweepCache = processShared(
  NAMESPACE,
  "cache",
  () => new cache.Cache<string, unknown>(),
);

// A live picture of every tram running, built WITHOUT GTFS-R.
//
// TWO passes over two endpoints, because neither one sees the whole fleet:
//
//   BOARDS — the curated stop list (TRAM_SWEEP_STOPS, 388 stops). The only source of a tram's
//     DESTINATION (the run endpoint has no such field, and a change of destination is what splits a
//     tram's sightings into runs), of its low-floor and air-conditioning flags, and the only way to
//     place a tram TramTracker won't describe individually: ~8 a cycle answer the per-tram endpoint
//     with an empty run, spread over 315 distinct vehicles and every route, and EVERY City Circle tram
//     does (0 runs with stops in 134 observations over three days — route 35 is systematic, the rest
//     transient). Note what boards are NO LONGER needed for: discovering that a tram exists. A board is
//     the only endpoint that reports a VehicleNo, but the roster below enumerates numbers from our own
//     fleet list, so discovery doesn't depend on being seen.
//
//   RUNS — every number in the fleet roster (626), for the tram's own account of its run: the stops
//     ahead and when it is due at each. This is what places a tram between two stops, and the only way
//     to find a tram no board mentions. That last part is worth less than it first appeared: counting
//     any non-empty run put it at ~3-4 trams a cycle, but ~2.6 of those are runs the tram has already
//     FINISHED or has not started (see runIsStale). Genuinely board-invisible and genuinely running is
//     ~0.5 a cycle, and 1 tram at the 17:11 instant below. The apparently persistent cases — 6029, 6071,
//     6080, 6090 recurring for 35 straight cycles — were stabled trams whose stale run kept being
//     served, not trams running unseen.
//
// Measured on a paired scan at 17:11 on 15 Sep 2026, 8s apart, against the union of everything either
// endpoint could place — 372 trams, counting only runs that are CURRENT (367 came back with stops; 2 of
// those were finished runs, and an earlier version of this note counted them, giving 374):
//
//   curated boards alone      388 calls   368   98.9%
//   every stop TramTracker has 1658 calls  371   99.7%
//   whole roster alone         626 calls   365   98.1%
//   BOTH (what this does)     1014 calls   372    100%
//
// So the roster's 626 calls close a 4-tram gap at that instant, of which 1 was reachable no other way and
// 3 were trams the curated list happened to miss. It is a small margin bought with a lot of calls; it is
// kept because the alternative for those trams is nothing at all, and because the same pass is what keeps
// every tram's plan fresh. Do not re-argue it from the 3-4 figure that used to be here.
//
// Replayed over 47 archived cycles spanning a full day it reached the union in 46 of them (the other was
// 233 of 234). Going from the curated 388 stops to all 1658 costs 1270 calls and buys ~0.3% — and still
// never reaches 100%, because the roster covers what boards can't. Hence the stop half stays curated.
//
// Not everything is placeable by either: a median 12 trams a cycle answer the roster with an empty run
// AND appear on no board. They carry a routeNo, so something is out there, but neither endpoint says
// where — no query budget fixes that.
//
// A greedy "fewest stops that saw every tram" set is deliberately NOT used: 36 stops covered 100% of the
// snapshot they were computed from, then decayed to 93% ninety seconds later as trams moved. The curated
// list is keyed to the network's STRUCTURE instead — origins, crossovers, termini, plus the City Circle
// loop — so it can't drift with wherever the trams happen to be. An earlier purely geometric version made
// the same point cheaply: every 8th stop along each route-direction found 147-148 of 148 trams from 273
// calls and held at 100% when re-tested 90s later. Measure any change to the list against a stored scan
// (`pnpm compare:tram-stops`) — on the 17:11 scan it missed 3 trams, and the roster answered for all 3.
//
// GetRouteStopsByRoute is what makes the directory cheap: it returns BOTH directions of a route in one
// call with StopSequence, so 23 calls yield every stop in running order. That ordering is what places a
// tram between two stops and gives it a bearing — see advanceTram. (GetListOfStopsByRouteNoAndDirection
// is 49 calls and carries no sequence.)

/** Routes GetRouteSummaries doesn't list, fetched anyway.
 *
 *  The City Circle is absent from it outright — 23 routes come back and 35 isn't one — so the sweep had no
 *  route-35 directions at all, and its trams were only ever found where the loop happens to share a stop
 *  with another route. GetRouteStopsByRoute/35 answers normally; it just has to be asked. */
const UNLISTED_ROUTES = ["35"];

/** Concurrent upstream calls. Enough to finish a sweep in a few seconds without hammering the service. */
const CONCURRENCY = 8;

/** Read boards at EVERY stop TramTracker files under a route, not just the curated 388.
 *
 *  Set `TRAM_SWEEP_FULL=1`. The roster half is not conditional — every tram number is asked for its run
 *  on every cycle either way — so this flag now buys only the last ~0.3% of board sightings, for 1270
 *  extra calls (~18s instead of ~10s for the board pass). It stays because it is the fidelity ceiling to
 *  measure the curated list against from inside the app; `pnpm scan:tram-stops` is the offline
 *  equivalent. Not a default. */
const FULL_SWEEP = process.env.TRAM_SWEEP_FULL === "1";

/** Every tram number the fleet roster accepts — the same enumeration the vehicle search validates an id
 *  against, so the full sweep's universe doesn't depend on a tram being out today. */
const tramFleetNumbers = once((): number[] =>
  getFleetRoster()
    .filter((entry) => entry.routeType === RouteType.Tram)
    .map((entry) => Number(entry.id))
    .sort((a, b) => a - b),
);
const DIRECTORY_TTL_MS = 24 * 60 * 60 * 1000;
/** One poll's worth. Long enough that a page's parallel requests share a sweep, short enough to stay live.
 *  A cycle is 388 board calls then 626 run calls, ~17s of the window on a good day and longer when the
 *  upstream is slow — which the stale-while-revalidate path below is what makes survivable. */
// One window shared with the departures board — see BOARD_TTL_MS, which is also where the minute comes
// from and why.
const SWEEP_TTL_MS = BOARD_TTL_MS;
/** How long the board pass is SPREAD over, rather than fired as fast as the pool will take them.
 *
 *  The calls go out on a schedule — one every BOARD_SPREAD_MS/stops — so ~380 boards leave at about 8 a
 *  second instead of arriving as a 6-second wall of 64/s. That wall is what the web controllers'
 *  firewall blocks: it allowed a median of 77 requests before cutting in, and a third of every sweep
 *  came back as its block page rather than a board.
 *
 *  Four fifths of the cycle, leaving the last fifth for the run calls and the matching that follow. A
 *  pass that overruns is not a problem in itself — the sweep is stale-while-revalidate and MIN_SWEEP_GAP_MS
 *  keeps the next one off its heels — it just means the oldest board in a cycle is most of a minute old. */
const BOARD_SPREAD_MS = SWEEP_TTL_MS * 0.8;
/** Shortest gap between the END of one cycle and the start of the next.
 *
 *  The TTL below is measured from a cycle's START, so a cycle that overruns it would otherwise expire its
 *  own entry the moment it finished and the next request would fire another immediately — continuous
 *  sweeping at ~1000 upstream calls a cycle. Overruns are not hypothetical: the same 626 roster calls
 *  measured 7.5s, 44.6s and 66.9s on different days. So when a cycle is slower than the beat, fall back
 *  to "a few seconds after it finished" rather than straight back out the door. */
const MIN_SWEEP_GAP_MS = 5_000;
/** How many ranked trips each tram offers when the fleet-wide assignment is resolved. Two is enough to
 *  break the observed collisions without letting a tram drift onto a trip that barely fits. */
const MAX_TRIP_CANDIDATES = 3;
/** How fast a tram covers a leg, door to door — used only to turn a board sighting into a leg position
 *  (see the two-stop plans below), never to place a tram a plan already describes.
 *
 *  15 km/h is the middle of what the archive measured over ~45s displacement samples: 13.9 km/h in the
 *  AM peak and 17.4 interpeak, with about half of in-service time spent stationary. It only has to be
 *  right enough to divide one leg: a tram due in 30s on a 300m leg is most of the way along it whether
 *  the pace is 13 or 17. */
const LEG_SPEED_MS = 15_000 / 3_600;

/** Longest believable gap between two adjacent tram stops. Beyond this the pair isn't really a leg. */

/** How many trams a route+direction needs out on it before their silence about a stop counts as evidence
 *  that nothing is running there — see `servedNow` in matchTramTrip. Below this the absence describes
 *  the sample rather than the service. Route 58's bussed inbound end had five trams behind it. */
export const MIN_LEG_TRAMS = 3;

/** Metres between two stops. Flat-earth is ample over a tram leg. */
function haversine(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(x));
}

const SWEEP_KEY = "tram-sweep:trams:v2";
const DIRECTORY_KEY = "tram-sweep:directory:v1";

/** One direction of one route, its stops in running order. */
type TramRouteDirection = {
  routeNo: string;
  stopNos: number[];
  up: boolean;
};

/** Where each stop is — the GTFS coordinate, bridged from the StopNo (see getTramDirectory for why not
 *  TramTracker's own). `name` is still TramTracker's, which is what its boards and run responses say. */
type TramStopPoint = { lat: number; lon: number; name: string };

type TramDirectory = {
  directions: TramRouteDirection[];
  points: Map<number, TramStopPoint>;
};

/** Like pool, but paced: call `i` starts at `i × windowMs / items.length` rather than the moment a
 *  worker frees up, so the requests leave evenly across the window instead of in a burst. Nothing waits
 *  on the schedule other than the start — a slow response just means more than one is in flight. */
async function spread<T, R>(
  items: T[],
  windowMs: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const gap = windowMs / items.length;
  const started = Date.now();
  return Promise.all(
    items.map(async (item, index) => {
      const due = started + index * gap - Date.now();
      if (due > 0) await new Promise((resolve) => setTimeout(resolve, due));
      return fn(item);
    }),
  );
}

async function pool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await fn(items[index]);
      }
    }),
  );
  return out;
}

/** Every route-direction with its stops in sequence, from 23 GetRouteStopsByRoute calls. Cached for a
 *  day — this only changes with the timetable, and GetStopsAndRoutesUpdatesSince can say when. Covers the
 *  summaries plus UNLISTED_ROUTES. */
export async function getTramDirectory(): Promise<TramDirectory> {
  const hit = sweepCache.get(DIRECTORY_KEY) as TramDirectory | null;
  if (hit) return hit;
  const summaries = await ttGetRouteSummaries();
  const routeNos = [
    ...summaries.map((summary) => summary.RouteNo),
    ...UNLISTED_ROUTES.filter(
      (routeNo) => !summaries.some((summary) => summary.RouteNo === routeNo),
    ),
  ];
  const perRoute = await pool(routeNos, CONCURRENCY, async (routeNo) => {
    try {
      return await ttGetRouteStopsByRoute(routeNo);
    } catch (error) {
      console.error(
        getTimestamp(),
        "tram sweep: route stops failed for",
        routeNo,
        error,
      );
      return [];
    }
  });
  const byDirection = new Map<
    string,
    { routeNo: string; rows: { seq: number; stopNo: number }[]; up: boolean }
  >();
  // Coordinates come from GTFS, not from GetRouteStopsByRoute, even though TramTracker supplies its own.
  //
  // Its are mostly fine — p50 4 m from the GTFS stop, p90 21 m — but the tail is not: 63 stops differ by
  // more than 50 m, 10 by more than 100 m, and THREE have a missing minus sign on the latitude (StopNos
  // 4350, 4250 and 2299 sit at +37.77, i.e. the northern hemisphere, 8410 km away). A tram interpolating
  // onto one of those leaves the map. GTFS is also what the map draws its stop markers from, so using it
  // puts a tram at progress 0 exactly on the marker instead of up to 20 m beside it.
  //
  // TramTracker's own coordinate is the fallback for the 20 StopNos with no bridge entry — for those it's
  // the only thing there is, and being 20 m out beats not drawing the tram.
  const gtfsCoords = getStopCoords();
  const points = new Map<number, TramStopPoint>();
  perRoute.forEach((rows, index) => {
    const routeNo = routeNos[index];
    for (const row of rows) {
      const key = `${routeNo}|${row.UpStop ? 1 : 0}`;
      let entry = byDirection.get(key);
      if (!entry)
        byDirection.set(key, (entry = { routeNo, up: row.UpStop, rows: [] }));
      entry.rows.push({ seq: row.StopSequence, stopNo: row.StopNo });
      if (!points.has(row.StopNo)) {
        const gtfsId = (TRAM_STOP_MAP as Record<number, string | null>)[
          row.StopNo
        ];
        const gtfs = gtfsId ? gtfsCoords.get(gtfsId) : undefined;
        const lat = gtfs?.lat ?? row.Latitude;
        const lon = gtfs?.lon ?? row.Longitude;
        if (lat && lon)
          points.set(row.StopNo, { lat, lon, name: row.StopName });
      }
    }
  });
  const directions = [...byDirection.values()].map((entry) => ({
    routeNo: entry.routeNo,
    up: entry.up,
    stopNos: entry.rows.sort((a, b) => a.seq - b.seq).map((row) => row.stopNo),
  }));
  const directory: TramDirectory = { directions, points };
  sweepCache.put(DIRECTORY_KEY, directory, DIRECTORY_TTL_MS);
  return directory;
}

/**
 * The route a board row says the tram is RUNNING.
 *
 * HeadBoardRouteNo is what the tram is physically displaying ("72a"); RouteNo is the bare service number
 * TramTracker files the departure under, and the two disagree on a tram that has changed service
 * mid-shift — one board can still call it a 16 while its headboard already reads 72a. The headboard is
 * what a rider sees, so it wins; RouteNo is the fallback when there's no headboard, and an unresolvable
 * number falls through to no route at all (the map then can't attribute the tram and won't draw it,
 * which is better than drawing it wrong).
 */
export function sweepRouteNo(row: {
  HeadBoardRouteNo: string;
  RouteNo: string;
}): string {
  return (
    String(row.HeadBoardRouteNo ?? "").replace(/\D.*$/, "") ||
    String(row.RouteNo ?? "")
  );
}

/**
 * What the network's shape tells us about a sighting: which way a stop faces, and which way a tram
 * approaching it is pointing.
 *
 * Extracted from the sweep so a REPLAY of archived boards derives both the same way (see
 * app/api/history-sweep.ts) — two readings of the same board must not disagree about direction just
 * because one came off the wire and the other off disk.
 */
export function sweepGeometry(
  directions: TramRouteDirection[],
  points: Map<number, TramStopPoint>,
) {
  // Which directions each stop serves, so a sighting can be given one. A stop on both is ambiguous.
  const stopDirections = new Map<number, Set<boolean>>();
  for (const direction of directions)
    for (const stopNo of direction.stopNos) {
      let set = stopDirections.get(stopNo);
      if (!set) stopDirections.set(stopNo, (set = new Set()));
      set.add(direction.up);
    }

  // route|direction → its stops in order, for the bearing below.
  const orderByDirection = new Map<string, number[]>(
    directions.map((direction) => [
      `${direction.routeNo}|${direction.up ? 1 : 0}`,
      direction.stopNos,
    ]),
  );
  // Heading along the segment the tram is on: it is approaching `stopNo`, so that's the leg into it
  // (previous → next). At the first stop of a run there's no such leg yet, so take the one it's about
  // to start.
  //
  // A "has it already passed this stop?" variant (about a third of predictions are in the past, so the
  // leg out would arguably be the right one) was measured against the feed's real GPS bearings on the
  // same trams at the same instant and was indistinguishable — p50 7deg either way, 16/20 within
  // 45deg — so this keeps the simpler rule.
  const headingAt = (
    routeNo: string,
    up: boolean | null,
    stopNo: number,
  ): number | null => {
    if (up === null) return null; // ambiguous direction — a bearing would be a coin flip
    const order = orderByDirection.get(`${routeNo}|${up ? 1 : 0}`);
    if (!order) return null;
    const index = order.indexOf(stopNo);
    if (index < 0) return null;
    const from = points.get(order[index - 1] ?? -1) ?? points.get(stopNo);
    const to =
      index > 0 ? points.get(stopNo) : points.get(order[index + 1] ?? -1);
    if (!from || !to || (from.lat === to.lat && from.lon === to.lon))
      return null;
    // Normalised to GTFS-RT's 0-360 clockwise-from-north; the helper returns -180..180.
    const degrees = bearingBetween(
      { latitude: from.lat, longitude: from.lon },
      { latitude: to.lat, longitude: to.lon },
    );
    return Math.round(((degrees % 360) + 360) % 360);
  };

  /** The single direction this stop serves, or null where it serves both (CBD/Docklands loops). */
  const directionAt = (stopNo: number): boolean | null => {
    const here = stopDirections.get(stopNo);
    return here && here.size === 1 ? [...here][0] : null;
  };

  return { stopDirections, directionAt, headingAt };
}

// Per-tram tracking state, kept BETWEEN sweeps — the whole point of interpolation is that it accumulates.
// Module-level rather than cached: it's derived state we own, not a copy of an upstream response, and it
// has to survive the sweep's own 30s cache expiry.
const tracks = processShared(
  NAMESPACE,
  "tracks",
  () => new Map<number, TramTrack>(),
);

/** Every stop TramTracker has predicted for a tram's CURRENT run, kept for the life of that run.
 *
 *  A prediction is a moving snapshot: the per-tram endpoint returns only the stops still ahead, and a
 *  board only names a tram until it has been. So a stop the tram has already passed drops out of both,
 *  and the last thing TramTracker said about it is lost — the reason a selected tram's timeline could
 *  show times ahead of it and nothing behind.
 *
 *  This accumulates instead of replacing. A stop is added when first predicted, UPDATED while TramTracker
 *  keeps saying something about it, and then left exactly as it was once it falls out of the feed. The
 *  whole map is dropped when the tram starts a different run, since the next run's stops are its own.
 *
 *  Keyed by run, not by tram, so a tram that changes service is not mistaken for one continuing: `key` is
 *  the assigned trip where there is one, and the route/direction/capture otherwise. */
type RunEstimates = {
  /** True when this history began because the run CHANGED under a tram we were already watching, so its
   *  earliest stop is the start of the run. False when the tram was first seen mid-run (or the process
   *  had just started), where the earliest stop is only where we happened to pick it up.
   *
   *  The distinction is what lets the stop-pattern match anchor the START of a run and not just its end.
   *  Anchoring on a stop that merely happens to be where we started watching would match a tram to a
   *  short working it isn't running. */
  fromRunStart: boolean;
  key: string;
  lastAt: number;
  /** The run's own identity — route, direction and the plan capture behind it — as distinct from `key`,
   *  which follows the assigned trip. Two keys with the same `runShape` are the same journey under a
   *  different name, so the history carries across instead of being rebuilt. */
  runShape: string;
  /** stop_id → the last time TramTracker gave for it, and whether that came from a board or the plan. */
  stops: Map<string, { estimated: string; fromBoard: boolean }>;
};
const runEstimates = processShared(
  NAMESPACE,
  "runEstimates",
  () => new Map<number, RunEstimates>(),
);

/** Fleet number → the run we last saw it on, kept far longer than the estimates themselves.
 *
 *  Only the KEY, so it costs nothing to hold. Its job is to remember that we have seen a tram at all,
 *  because that is what makes a later run change detectable — and the estimates can't carry that: they age
 *  out after TRACK_TTL_MS, and a tram sitting at a terminus between runs routinely goes quiet for longer
 *  than that. When it returned we treated it as a tram we had never seen, so `fromRunStart` came back
 *  false and its pattern went unscored for the whole of the next run. Tram 6093 was on route 58's full
 *  53-stop pattern for exactly that reason, while its own stops scored that pattern 3 against 26 for the
 *  works working it was actually driving.
 *
 *  Bounded at an hour: long enough to cover any turnaround, short enough that a tram back from the depot
 *  is treated as new rather than as having "changed run" from this morning. */
const RUN_KEY_MEMORY_MS = 60 * 60_000;

/** How far into a trip the earliest stop we hold may sit and still count as the run's beginning. Two,
 *  because TramTracker not predicting the very first call of a run it is otherwise describing from the
 *  start is ordinary, and dropping one scheduled row is not what the flag guards against. */
const RUN_START_SLACK_STOPS = 2;
const lastRunKeys = processShared(
  NAMESPACE,
  "lastRunKeys",
  () => new Map<number, { at: number; key: string }>(),
);

/** Advance one tram's interpolated position to `now`, from the plan and progress the last sweep left
 *  behind. Pure motion — no upstream calls, and no re-timing, which needs a fresh sighting and so only
 *  happens inside a sweep. Cheap enough to run on every GTFS-R poll (see refreshTramPositions). */
function advanceTram(
  tram: TramSighting,
  track: TramTrack,
  points: Map<number, TramStopPoint>,
  now: number,
): void {
  // Which leg the tram is on comes from the PLAN's own times, not from whichever stop the sweep happened
  // to sample. The board only visits a subset of stops, so the stop it sees a tram heading for can sit
  // several stops beyond the real one — anchoring to it drew trams ahead of themselves (6059 was shown
  // between Flagstaff and Melbourne Central while approaching Docklands Stadium). The plan already knows
  // when each stop is due, so the clock answers it exactly.
  const leg = currentLeg(track.plan, track.offsetMs, now);
  if (!leg) return; // plan exhausted; refreshed on the next sweep by needPlan
  const nextEta = leg.next.eta + track.offsetMs;

  // Where the timeline says it is — dwell at the stop behind, run, arrive (see legProgress).
  const target = leg.prev
    ? legProgress(leg.prev, leg.next, track.offsetMs, now)
    : 0; // no stop behind yet: the tram is AT the next one, not between two
  if (leg.next.stopNo === track.nextStopNo) {
    // MONOTONIC within a leg. The timeline is a pure function of a revisable ETA, so it can fall — push
    // the ETA out by a minute and it drops back toward the stop behind. Publishing that would draw the
    // tram reversing, which is worse than one not moving, so within a leg progress only ever rises. It is
    // this clamp that holds the guarantee the old creep got from its shape.
    track.progress = Math.max(track.progress, target);
  } else {
    // A new leg starts wherever the timeline puts it, which is the point of the timeline: a tram that
    // left the previous stop when that stop was due is already part-way along, not at zero.
    track.legsSeen++;
    track.nextStopNo = leg.next.stopNo;
    track.progress = target;
  }
  track.prevStopNo = leg.prev?.stopNo ?? null;
  // A stop behind the tram means the plan itself now says it has departed, so whatever the capture said
  // about a layover is spent. This is the only thing that clears the flag — a tram that keeps its plan
  // is never recaptured, so it would otherwise stay "at layover" for the entire run.
  if (track.prevStopNo != null) track.atLayover = false;
  tram.atLayover = track.atLayover;
  track.lastAt = now;
  track.lastEta = nextEta;
  writePosition(tram, track, points);
}

/** Nudge a run's clock from the tram's own REPORTED position.
 *
 *  The sweep interpolates between two predicted times; GTFS-R reports where the tram actually is. The gap
 *  between them, measured ALONG the run rather than as the crow flies, is drift — the same quantity
 *  planOffset takes from a board sighting, in metres instead of seconds — so it is converted through the
 *  leg's own pace and folded into the same `offsetMs` (see positionDrift). One drift, one place: the
 *  timeline, the leg logic and the marker all move together because they all read that number.
 *
 *  Worth it because the error is DRIFT, not noise: on archived fixes, successive along-track residuals
 *  for a tram correlate 0.80 at 45s apart, and carrying one forward cut the median error from 122 m to
 *  76 m. It reaches about 38% of placed trams — that is how many have a GTFS-R fix at all (58% have
 *  none), of which 92% are fresh.
 *
 *  THE FIX HAS TO BE ONE WE TRUST, and the tests are the map's own (see the distrust rules in maps.tsx),
 *  because a fix on the wrong leg is not a late fix — it is the wrong tram's worth of data:
 *
 *   · STALE — older than VEHICLES.staleSeconds. Median age is 27s, so this rejects little.
 *   · WRONG LEG — its heading opposes the direction we have the tram travelling. The route 30 case:
 *     the trip id agrees, both legs run the same streets, so the gap is metres while the tram is
 *     pointing the other way. Only applied when a heading is actually present.
 *   · OFF THE RUN — the fix doesn't project near the tram's own stop chain, so it isn't on this journey.
 *   · TOO BIG TO BE DRIFT — positionDrift refuses a residual beyond DRIFT_MAX_METRES. */
/** The along-track disagreement between where we SAID this tram was and where the feed reports it was,
 *  measured at the fix's own instant — plus how old that fix is, which is how much of the disagreement
 *  is worth believing (see driftGain).
 *
 *  Null when no trustworthy comparison is available at all, with the reason counted. Every one of those
 *  is a reason to say nothing rather than a reason to doubt the estimate: two of them (wrongLeg,
 *  sideways) are the FIX failing its own tests, and the rest are simply an absence of evidence. */
function measureResidual(
  tram: TramSighting,
  track: TramTrack,
  now: number,
): { age: number; residual: number } | null {
  const fix = getTramFix(String(tram.vehicleNo));
  if (!fix?.at) {
    cycleStats.driftSkipped.noFix++;
    return null;
  }
  const age = (now - fix.at) / 1000;
  if (age < 0 || age > VEHICLES.staleSeconds) {
    cycleStats.driftSkipped.stale++;
    return null;
  }
  // A heading that opposes ours condemns the entry outright — the route 30 case. Absent leaves the test
  // unused; the tram feed states no heading of its own, so this is deriveBearings' value.
  if (
    fix.bearing != null &&
    tram.bearing != null &&
    bearingDiff(fix.bearing, tram.bearing) > VEHICLES.reversedBearingDegrees
  ) {
    cycleStats.driftSkipped.wrongLeg++;
    return null;
  }
  // Compare against what we PUBLISHED at the fix's own instant, not against where we are now — otherwise
  // the difference is mostly the feed's lag (median 27s, p90 106s) rather than our error.
  //
  // From a trail rather than by re-deriving: a captured plan holds only the stops AHEAD, so asking
  // currentLeg where we were a minute ago returns a leg with no previous stop and the whole measurement
  // is skipped. That is not a corner case — it was EVERY tram, which is how this first shipped correcting
  // nothing at all.
  const past = trailAt(tram.vehicleNo, fix.at);
  if (!past) {
    cycleStats.driftSkipped.noTrail++;
    return null;
  }
  // Along-track, projected onto the direction we had the tram travelling then: a fix a few metres to the
  // side of the track must not read as being early or late.
  const { along: residual, across: sideways } = alongAcross(past, fix);
  // Off the run: a fix that far to the SIDE is describing another street, so what it says about progress
  // along this one isn't a measurement of it.
  if (sideways > MAX_FIX_OFFSET_METRES) {
    cycleStats.driftSkipped.sideways++;
    return null;
  }
  return { age, residual };
}

/** Re-time the plan from a reported position, and decide whether that position condemns the plan
 *  outright.
 *
 *  Two outcomes from one measurement, at opposite ends of its scale:
 *
 *   · a SMALL disagreement is drift — the run is a few seconds early or late — and converts into the
 *     plan's clock through the leg's own pace (positionDrift).
 *   · a LARGE one isn't drift at all, so there is nothing to convert. It goes to nextDispute instead,
 *     which demotes the estimate once the fix has said so twice running; the map then draws the reported
 *     position for this tram rather than ours.
 *
 *  And no measurement at all clears any dispute — see nextDispute for why that matters. */
function applyPositionDrift(
  tram: TramSighting,
  track: TramTrack,
  points: Map<number, TramStopPoint>,
  now: number,
): void {
  const measured = measureResidual(tram, track, now);
  // Whether the feed's position for this tram is worth believing — see TramSighting.fixTrusted. Every
  // gate in measureResidual had to pass, AND the two then had to agree to within two stops: a residual
  // past DRIFT_MAX_METRES is the dispute below, and a fix that condemns our estimate is not corroboration
  // of it. Recorded for every tram each cycle, so it is never a stale verdict.
  tram.fixTrusted =
    !!measured && Math.abs(measured.residual) <= DRIFT_MAX_METRES;
  const dispute = nextDispute(measured?.residual ?? null, track.disputeStrikes);
  track.disputeStrikes = dispute.strikes;
  track.disputed = dispute.disputed;
  if (dispute.disputed) cycleStats.driftDisputed++;
  if (!measured) return;

  // Convert through the CURRENT leg's pace — how far it is against how long it is meant to take.
  const from = track.prevStopNo != null ? points.get(track.prevStopNo) : null;
  const to = points.get(track.nextStopNo);
  if (!from || !to) return;
  const leg = currentLeg(track.plan, track.offsetMs, now);
  if (!leg?.prev) return;
  const legMs =
    motionMs(leg.next, track.offsetMs) - motionMs(leg.prev, track.offsetMs);
  // How much of the residual to believe, from how old the fix that measured it is — see driftGain.
  const correction = positionDrift(
    measured.residual,
    haversine(from, to),
    legMs,
    driftGain(measured.age, VEHICLES.staleSeconds) * DRIFT_GAIN_SCALE,
  );
  // Beyond DRIFT_MAX_METRES there is no correction to make: that residual is the dispute above, not a
  // few seconds of lateness.
  if (correction == null) {
    cycleStats.driftSkipped.tooBig++;
    return;
  }
  track.offsetMs += correction;
  cycleStats.driftApplied.push(correction);
}

/** Scales the age-dependent gain (see driftGain), for a kill switch and for A/B runs — this is a feedback
 *  loop on live positions, so it needs to be turn-off-able without a deploy. `TRAM_DRIFT_GAIN=0` disables
 *  the correction outright while leaving every gate and measurement in place; 1 is the curve as measured.
 *  It scales rather than replaces, because the gain is no longer one number to replace. */
const DRIFT_GAIN_SCALE = Number(process.env.TRAM_DRIFT_GAIN ?? 1);
/** Corrections applied this cycle, and why the rest were declined — for the sweep's log line. A feedback
 *  loop that silently does nothing is worse than no loop, so every rejection is counted. Cleared at the
 *  start of each cycle. */
const cycleStats = processShared(NAMESPACE, "cycleStats", () => ({
  driftApplied: [] as number[],
  /** Trams whose estimate a trusted fix has condemned twice running — see nextDispute. */
  driftDisputed: 0,
  driftSkipped: {
    noFix: 0,
    stale: 0,
    wrongLeg: 0,
    noTrail: 0,
    sideways: 0,
    tooBig: 0,
  },
  /** Matches dropped as not-yet-started this cycle, for the log line. */
  unstartedTrips: 0,
}));
/** The last few positions we PUBLISHED for each tram, so a fix can be compared against what we were
 *  saying at the time it was taken. Bounded per tram and pruned with the tracks. */
const trails = processShared(
  NAMESPACE,
  "trails",
  () =>
    new Map<
      number,
      { at: number; bearing: number; lat: number; lon: number }[]
    >(),
);
const TRAIL_LENGTH = 16;
/** How close a trail entry must be to the fix's instant to stand in for it. A tram covers ~60 m in 15s at
 *  its measured average, well inside the error being corrected. */
const TRAIL_TOLERANCE_MS = 15_000;

function recordTrail(tram: TramSighting, now: number): void {
  if (tram.lat == null || tram.lon == null || tram.bearing == null) return;
  const trail = trails.get(tram.vehicleNo) ?? [];
  trail.push({ at: now, lat: tram.lat, lon: tram.lon, bearing: tram.bearing });
  if (trail.length > TRAIL_LENGTH) trail.shift();
  trails.set(tram.vehicleNo, trail);
}

function trailAt(
  vehicleNo: number,
  at: number,
): { bearing: number; lat: number; lon: number } | null {
  const trail = trails.get(vehicleNo);
  if (!trail?.length) return null;
  let best = trail[0];
  for (const entry of trail)
    if (Math.abs(entry.at - at) < Math.abs(best.at - at)) best = entry;
  return Math.abs(best.at - at) <= TRAIL_TOLERANCE_MS ? best : null;
}

/** Re-exported for the callers that had it from here. The tests it belongs to are written out in
 *  fixCorroborates, which this module's own staged version (measureResidual) mirrors so it can count
 *  which test each fix failed. */
export { MAX_FIX_OFFSET_METRES } from "@/app/lib/tram-progress";

/** The motion clock of a plan stop, shifted by the run's drift (mirrors legProgress's own reading). */
const motionMs = (stop: PlanStop, offsetMs: number) =>
  (stop.motionEta ?? stop.eta) + offsetMs;

/** Copy the track's leg and progress onto the tram as coordinates, a bearing and the reported next stop.
 *  Split out so the hold-position path above can reuse it without re-deriving a leg. */
function writePosition(
  tram: TramSighting,
  track: TramTrack,
  points: Map<number, TramStopPoint>,
): void {
  // Report the leg, not the sampled sighting: the tram's TRUE next stop and its adjusted arrival.
  const from =
    track.prevStopNo != null ? points.get(track.prevStopNo) : undefined;
  const to = points.get(track.nextStopNo);
  // Whether the map should prefer the reported position over this one — see nextDispute. Written here
  // because this is where the estimate is published, and the two travel together.
  tram.disputed = track.disputed || undefined;
  tram.nextStopNo = track.nextStopNo;
  tram.nextStopName = to?.name ?? "";
  tram.predicted =
    track.lastEta != null ? new Date(track.lastEta).toISOString() : null;
  // Sanity-check the leg before drawing along it. Adjacent tram stops are a few hundred metres apart, so
  // a far longer one means the pair isn't really a leg — a stale plan, a bad coordinate, or a tram that
  // changed run between sweeps. Interpolating across that would put the marker somewhere it has never
  // been, so fall back to the next stop.
  const usable = !!from && !!to && haversine(from, to) <= MAX_LEG_METRES;
  tram.prevStopNo = usable ? track.prevStopNo : null;
  tram.prevStopName = usable ? (from?.name ?? "") : "";
  tram.progress = usable ? track.progress : 0;
  if (to) {
    // No leg to walk, but the marker still belongs ON the line. A stop's own coordinate is its platform,
    // 2-6 m off the running line, so a tram sitting at one was drawn beside the track rather than on it —
    // and that is not a rare state: 72 of 127 trams were in it, every tram the sweep has only just
    // sighted, before there is a previous stop to measure a leg from.
    //
    // The BEARING is left alone here. The tangent would be the line's direction at this foot, which is
    // ambiguous where a shape passes the same place twice in opposite directions (route 58's Peel St,
    // route 30's loop, the City Circle); headingAt derives it from the route's stop ORDER, which isn't.
    const foot = footOnShape(tram.shapeId, track.nextStopNo, to);
    tram.lat = foot?.latitude ?? to.lat;
    tram.lon = foot?.longitude ?? to.lon;
  }
  if (usable && from && to) {
    // ALONG THE LINE where the line can explain the leg, across the gap where it can't.
    //
    // The chord is wrong wherever the track isn't straight: it cuts the corner at Haymarket, crosses
    // Royal Park rather than following Royal Park station's curve, and on the Bourke St hook puts the
    // marker inside the block. The tram runs on a polyline the store already holds, so the same fraction
    // of the leg is walked along that instead — and the polyline's own tangent is then the bearing,
    // exactly, rather than the chord's average of a curve.
    const placed = placeOnShape(tram.shapeId, {
      from,
      fromStopNo: track.prevStopNo!,
      to,
      toStopNo: track.nextStopNo,
      progress: track.progress,
    });
    if (placed) {
      tram.lat = placed.latitude;
      tram.lon = placed.longitude;
      tram.bearing = placed.bearing;
    } else {
      // The shape couldn't explain this LEG — the two stops aren't consecutive on it, which is what a
      // tram standing at the start of its next run looks like: 6055 at Central Pier carried the leg it
      // arrived on, from a stop the outbound shape never touches. The chord is then the honest answer
      // about how far along it is, but it is still drawn between two stop RECORDS, so at progress 1 it
      // lands on the platform rather than the track — undoing the foot placed above. Put the chord's
      // point back on the line where the line reaches it.
      //
      // The BEARING stays the chord's, for the reason the foot above keeps its own: a tangent is
      // ambiguous wherever a shape passes the same place twice.
      const at = interpolate(from, to, track.progress);
      const snapped = snapToShape(tram.shapeId, {
        latitude: at.lat,
        longitude: at.lon,
      });
      tram.lat = snapped?.latitude ?? at.lat;
      tram.lon = snapped?.longitude ?? at.lon;
      tram.bearing =
        ((Math.round(
          bearingBetween(
            { latitude: from.lat, longitude: from.lon },
            { latitude: to.lat, longitude: to.lon },
          ),
        ) %
          360) +
          360) %
        360;
    }
  }
}

/** Fleet number → the trip it's running, assigned across the whole fleet so the mapping is one-to-one.
 *  Read by getTramTrackerRun so a single tram's lookup agrees with the fleet-wide view instead of
 *  re-deciding on its own. */
const tripAssignments = processShared(
  NAMESPACE,
  "tripAssignments",
  () => new Map<string, { shapeId: string | null; tripId: string }>(),
);

/** The trip currently assigned to a tram, or null if the sweep hasn't placed it. */
export function assignedTramTrip(
  vehicleNo: string,
): { shapeId: string | null; tripId: string } | null {
  return tripAssignments.get(vehicleNo) ?? null;
}

/** Fleet number → the last thing the BOARDS showed this tram running, and when. Kept outside the sweep's
 *  30s cache, like `tracks`, so a lookup between sweeps still has an answer — and kept INDEFINITELY,
 *  overwritten only by a newer sighting. The last word TramTracker said about a tram is better than no
 *  word: dropping it falls back to guessing a variant off the GTFS shape, which is what had tram 6051
 *  rendering "96d" in the panel and "96a" on the map at the same moment.
 *
 *  Served to the client as `TramSweep.remembered`, so every surface reads the SAME last-known value
 *  rather than each deciding for itself — the disagreement above was one store having a longer memory
 *  than the other, not a difference of opinion.
 *
 *  Bounded by the fleet: one entry per tram seen since the process started, a few hundred at most. */
const sightedHeadboards = processShared(
  NAMESPACE,
  "sightedHeadboards",
  () =>
    new Map<
      string,
      {
        at: number;
        destination: string;
        headboard: string;
        routeId: string | null;
        routeNo: string;
      }
    >(),
);

/** Fleet number → what TramTracker last SAID about a tram it would not place.
 *
 *  The mirror of `sightedHeadboards`: that one remembers what a BOARD showed, this one remembers what the
 *  per-tram endpoint said when its answer couldn't become a plan — an EMPTY run, or one the currency rule
 *  refused (runIsStale). Overwritten by a newer answer, and DELETED the moment the tram is placed for
 *  real, since a tram we can place has no need of a stand-in.
 *
 *  Bounded by the fleet, like its mirror. */
/** How far into the future a matched trip's departure may sit and still be taken as the run the tram is
 *  on. Minutes, not seconds: a tram rolling up to its origin a little early is on that run, while the
 *  case this rejects — the plan having moved on to the next run — was 6 to 19 minutes out. */
const UNSTARTED_TRIP_SLACK_MS = 5 * 60_000;

// (The count of matches dropped as not-yet-started lives in cycleStats, with the rest of the log line.)

const unplacedRuns = processShared(
  NAMESPACE,
  "unplacedRuns",
  () => new Map<string, UnplacedTram>(),
);

/** How long an unconfirmed identity may stand. Generous, because the thing it guards against is an
 *  upstream wobble rather than a wrong answer — a tram TramTracker declines to describe for half an hour
 *  is not one we should still be naming a route for. */
const UNPLACED_MAX_AGE_MS = 30 * 60_000;

/** What the boards say a tram is displaying, or null if the sweep hasn't seen it.
 *
 *  Read by getTramTrackerRun, because the per-tram run endpoint's own HeadBoardRouteNo can't be trusted
 *  on its own: sampled live against the boards over 40 trams, 36 agreed and all 4 misses were the run
 *  endpoint's — it reported "69" for three route-6 trams that the boards, their destination
 *  ("Holmes & Moreland Rds") and GTFS's real 6a variant all agree were running 6a, and "1" for a route-6
 *  tram between runs. "69" isn't a route, and its numeric base survives the suffix strip, so the panel
 *  rendered a bare "6" while the map — fed the board's value — correctly showed 6a. */
/** The trip and shape the LAST sweep settled on for a tram, or null when it wasn't in that sweep.
 *
 *  `tripId` is null there when the sweep deliberately declined one: a pattern matched, but nothing
 *  scheduled fitted the run inside the match horizon, so the shape is kept and the trip is not (see the
 *  `Number.isFinite(deltaMs)` rule in the settlement). That verdict has to reach the client intact —
 *  matchVariantByTramRun answers the per-tram endpoint with a REPRESENTATIVE trip of the variant, which
 *  is the right way to recover a shape and the wrong thing to print a timetable from. Tram 6018 on 86a
 *  was unscheduled at 20:16 and the panel showed it running the 05:12, because that is the representative
 *  trip of 3-86-vpt-8.5.R. */
/** Everything the last sweep knows about one tram, or null when it knows none.
 *
 *  The sweep asks TramTracker about every roster number every cycle, so for any tram that is running it
 *  already holds — at most SWEEP_TTL_MS old — the same answer a fresh per-tram call would return. This
 *  is what lets a click be served without one (see app/api/tramtracker/run). */
/** Is TramTracker answering at all — did the last sweep place any trams?
 *
 *  The question every GTFS-R tram estimate has to ask first. TramTracker is the source for trams when it
 *  is up, and that has to mean ALL of them, not just the ones it happens to have placed: on a section
 *  closed for works it reports no trams precisely because none are running, while GTFS-R goes on
 *  publishing the timetable and its vehicles. Placing those is not filling a gap in TramTracker's
 *  coverage, it is contradicting TramTracker's answer — route 58's northern end, drawn full of trams
 *  that were not there.
 *
 *  So the schedule pass declines trams outright while this is true, and falls back to them when it is
 *  not (TramTracker down, or before the first sweep). */
export function tramTrackerLive(): boolean {
  return (cycle.lastSweep?.trams.length ?? 0) > 0;
}

export function sweptTram(vehicleNo: string): TramSighting | null {
  return (
    cycle.lastSweep?.trams.find(
      (candidate) => String(candidate.vehicleNo) === String(vehicleNo),
    ) ?? null
  );
}

export function sweptTramHeadboard(vehicleNo: string): string | null {
  return sightedHeadboards.get(vehicleNo)?.headboard ?? null;
}

// The tram's own stop list for its current run, fetched ONCE per run and then reused. It's what makes a
// previous stop knowable: the stop before the current one in the tram's PLAN, not in the route's full
// list, so a run that skips stops isn't anchored to one it never called at.
//
// Fetched per tram, which is why it's once: at ~240 running trams that's an extra call each on the first
// sweep, then only for trams newly seen or that have changed run.
//
// Returns TramTracker's own `AtLayover` with the plan, since it comes back on the same response — see
// TramSighting.atLayover for what it means and why it's worth carrying.
async function capturePlan(vehicleNo: number): Promise<{
  atLayover: boolean;
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  headBoardRouteNo: string;
  // The run's own account of what this tram is doing. Redundant when a board named it too, and the only
  // source when none did — which is the case the full sweep exists to cover.
  routeNo: string;
  /** The notice text behind `hasSpecialEvent` — see TramSighting.specialEventMessage. */
  specialEventMessage: string | null;
  stops: PlanStop[];
  up: boolean;
} | null> {
  try {
    const run = await ttGetNextPredictedArrivalTimeAtStopsForTramNo(vehicleNo);
    const stops: PlanStop[] = [];
    // Corrected to the right DAY as it's parsed. This endpoint composes its dates from a time-of-day and
    // picks tomorrow once the clock passes midnight (see sameDayAs), so after midnight a whole plan comes
    // back 24h out. The positions and the accumulated estimates survived it by accident — both add
    // `offsetMs`, which planOffset had quietly measured as about minus a day — but the stop boards use
    // the RAW plan time deliberately, so they inherited it: at 00:26 tram 235's call at Batman Park was
    // published for 00:35 TOMORROW. It read fine on a board that only prints HH:MM, and broke everything
    // that compares instants — it couldn't pair with its own schedule row, 24h away.
    const now = Date.now();
    for (const stop of run?.NextPredictedStopsDetails ?? []) {
      const eta = sameDayAs(
        parseDotNetDate(stop.PredictedArrivalDateTime),
        now,
      );
      // The per-stop TIME is the point of capturing the plan, not just the order: it's what makes the
      // tram's current leg derivable from the clock instead of from wherever the board sweep saw it.
      if (typeof stop.StopNo === "number" && eta)
        stops.push({ stopNo: stop.StopNo, eta: Date.parse(eta) });
    }
    // The SAME currency rule the per-tram path applies (see runIsStale). Without it the sweep published
    // trams off runs that endpoint rejects: at 20:29, 6080/6046/6015/6042 were each being drawn frozen at
    // a stop their run had left hours earlier, because the roster pass asks every number — including
    // stabled trams, whose answer is their last run or their next shift. A board-sighted tram loses
    // nothing: with no plan it stays placed by the sighting, as it was before the roster pass existed.
    const stale = runIsStale(
      stops.map((stop) => stop.eta),
      Date.now(),
    );
    // Not placeable — either a STALE run, or an EMPTY one: TramTracker names the route and describes no
    // stops at all, which is what it does for every City Circle tram and what it was doing for G-class
    // 7006 on route 59. Keep the IDENTITY either way. The roster pass has already paid for the call, it
    // is the only cheap answer to "what is this tram?" for a tram no board names, and without it the
    // fleet panel's own per-tram call is the ONLY surface that knows — which is exactly how 7006 came to
    // read "route 59" in the panel and "N/A" in the search row beside it.
    if ((stale || stops.length === 0) && run?.RouteNo) {
      unplacedRuns.set(String(vehicleNo), {
        vehicleNo,
        routeNo: String(run.RouteNo),
        headBoardRouteNo: String(run.HeadBoardRouteNo ?? ""),
        up: run.Up == null ? null : run.Up === true,
        routeId: null, // resolved below, where the number→route_id map is in scope
        // A stale run dates itself by its own last stop; an empty one carries no times at all.
        endedAt: stops.length
          ? new Date(Math.max(...stops.map((stop) => stop.eta))).toISOString()
          : null,
        seenAt: new Date(now).toISOString(),
      });
    } else {
      // TRAMTRACKER ANSWERED AND NAMES NOTHING, so whatever it said last time is no longer its answer.
      //
      // Without this the map was only ever added to: `unplacedRuns` is module state, pruned for the
      // trams that get PLACED and for nothing else, so an identity recorded once outlived the claim
      // behind it for as long as the process ran. The roster pass asks every number every cycle and most
      // of those answers are empty — a stabled tram's call returns its last run or its next shift — so
      // the list filled up with trams that had finished hours earlier. Measured at 01:18 with 86 trams
      // placed: 257 unplaced claims published, and of 20 sampled, TramTracker still named a route for
      // exactly none. That is how 5123 came to read "route 30" and 5103 "96" long after either ran.
      //
      // Safe to delete here because reaching this line means the call SUCCEEDED: ttGet throws on a bad
      // status and on an error envelope, and the catch below returns before this. Not being able to ask
      // is not an answer, and leaves the previous claim standing.
      unplacedRuns.delete(String(vehicleNo));
    }
    if (stale) return null;
    return stops.length
      ? {
          // De-quantised here, once, so the plan the track keeps already carries motion times: a pair of
          // stops sharing a stated minute is a real 30s leg rather than a teleport (see dequantisePlan).
          stops: dequantisePlan(stops),
          atLayover: run?.AtLayover === true,
          routeNo: String(run?.RouteNo ?? ""),
          headBoardRouteNo: String(run?.HeadBoardRouteNo ?? ""),
          up: run?.Up === true,
          hasDisruption: run?.HasDisruption === true,
          hasSpecialEvent: run?.HasSpecialEvent === true,
          specialEventMessage: run?.SpecialEventMessage?.trim() || null,
        }
      : null;
  } catch {
    return null;
  }
}

const cycle = processShared(NAMESPACE, "cycle", () => ({
  // Coalesce concurrent sweeps: a page load can fire several requests at once, and each would otherwise
  // launch its own 1014-call fan-out. Shared, so the poller and the routes join the same cycle too.
  pending: null as Promise<TramSweep> | null,
  /** The last completed sweep, kept past the cache's TTL so an expired one can still be SERVED while the
   *  next runs. Without it every 30s one unlucky request blocked for the ~15s a sweep takes, and the
   *  interpolated positions — which need no sweep at all — were frozen for the duration. That showed up
   *  as the tram estimates stalling for 20s+ at a time while the reported vehicles kept moving. */
  lastSweep: null as TramSweep | null,
}));

/** How often the interpolated positions are recomputed. Every client polling in between gets the same
 *  batch — one computation per interval, shared, rather than one per request.
 *
 *  15s, half the sweep's own interval: the recompute costs no upstream call (it is arithmetic over the
 *  fleet against the clock), so the only thing a longer interval buys is a staler marker. */
export const POSITION_REFRESH_MS = 15_000;
/** Shortest gap between two recomputes — the same shape of floor as MIN_SWEEP_GAP_MS, so both halves of
 *  the cycle are gated the same way: a BEAT (the timer above, or the sweep's TTL) plus a floor that stops
 *  anything arriving off-beat from repeating the work too soon.
 *
 *  It replaced a `POSITION_REFRESH_MS - 3_000` tolerance, which existed because the client asks when the
 *  batch it holds turns REFRESH_MS old by ITS clock: a round trip or a little skew had it arriving
 *  marginally early, getting back the batch it already had, and re-asking seconds later — requests in
 *  pairs (31s, 5s, 31s, 5s…), 3.1/min instead of 2, each a ~560KB response. A floor this much lower fixes
 *  that more directly: an early caller gets a recompute rather than a repeat. The work is arithmetic over
 *  the fleet with no upstream call, so running it on demand costs nothing worth saving. */
const MIN_RECOMPUTE_GAP_MS = 5_000;
const recompute = processShared(NAMESPACE, "recompute", () => ({
  positionsComputedAt: 0,
  /** When a REQUEST last asked for the sweep — the poller's own ticks deliberately don't count (see
   *  keepSwept). The recompute timer below stops rescheduling once nobody is watching, so an idle server
   *  does no interpolation work. */
  lastRequestAt: 0,
  timer: null as ReturnType<typeof setTimeout> | null,
}));
/** Keep recomputing while anyone is still asking. */
const RECOMPUTE_IDLE_MS = 2 * 60_000;

/** Run the interpolation on its OWN timer rather than only when a request happens to arrive.
 *
 *  A request-driven recompute is at the mercy of the sweep: a cycle does a few seconds of synchronous work
 *  (the fleet-wide trip assignment) during which nothing else on this thread runs, so a poll landing in
 *  that window served the batch it already had and the next one was another interval away — the marker
 *  visibly waited for the sweep to finish. On a timer the recompute happens as soon as the loop is free,
 *  and the request path below still calls it as a safety net (it is a no-op inside the interval).
 *
 *  Re-armed from the END of a sweep, because a sweep writes every position itself: the next recompute is
 *  then POSITION_REFRESH_MS after that, not after whatever the previous timer had queued. */
function scheduleRecompute(): void {
  if (recompute.timer) clearTimeout(recompute.timer);
  recompute.timer = setTimeout(() => {
    recompute.timer = null;
    if (Date.now() - recompute.lastRequestAt > RECOMPUTE_IDLE_MS) return; // nobody watching — stop the loop
    refreshTramPositions();
    scheduleRecompute();
  }, POSITION_REFRESH_MS);
  // Unref'd: a ref'd interval timer keeps the event loop alive, which is what stops a script that has
  // touched this module from ever exiting (see the note on memory-cache in build-tram-tracks).
  recompute.timer.unref?.();
}

/** Re-interpolate every tracked tram to NOW, in place, on the sweep being served, at most every
 *  POSITION_REFRESH_MS. Returns without touching anything when the current batch is still current, so
 *  concurrent client polls all receive the identical positions.
 *
 *  Motion is decoupled from the sweep. The sweep reads ~330 boards so it can only run every
 *  SWEEP_TTL_MS, but advancing a position needs no upstream call at all — the plan already says when each
 *  stop is due. Without this a tram's marker froze for up to 30s and then jumped, while the reported
 *  vehicles beside it moved.
 *
 *  DRIVEN BY READS (and the timer above while anyone is reading), not by the GTFS-R poller. That was
 *  once forced: the poller runs in a SEPARATE module context (instrumentation.ts), measured reporting
 *  `tracks=0` while the route handlers reported `tracks=119` at the same moment. The sweep's state is now
 *  pinned per process (see NAMESPACE), so a hook there WOULD see it — but it would also interpolate on an
 *  empty server around the clock. Staying read-driven is now a choice: no work when nobody is watching.
 *
 *  `sweptAt` deliberately does NOT move: it records when the boards were last read, which is what these
 *  positions are extrapolated FROM, and a marker claiming to be seconds old when its observation is 30s
 *  old would overstate what we know. `positionsAt` records the extrapolation instead.
 *
 *  A no-op until the first sweep has populated the cache, and cheap either way: arithmetic over ~330
 *  trams, no I/O. */
export function refreshTramPositions(): void {
  // Nothing to advance with the source switched off, and this runs on every read of the live endpoint.
  if (!TRAMTRACKER_ENABLED) return;
  // Refreshed within the floor? Nothing to do — see MIN_RECOMPUTE_GAP_MS. The BEAT is the timer's
  // POSITION_REFRESH_MS; this only decides what an off-beat caller gets.
  if (Date.now() - recompute.positionsComputedAt < MIN_RECOMPUTE_GAP_MS) return;
  // `lastSweep`, NOT the cache entry — they hold the same object but expire differently, and reading the
  // cache here froze every tram for the last stretch of each cycle. The entry lives SWEEP_TTL_MS (30s)
  // while a cycle runs longer than that: the next sweep only starts when a request finds the entry gone,
  // then takes ~10s to poll its boards. Between those two moments this returned early and did nothing,
  // while sweepLiveTrams carried on serving `lastSweep` — so positions and `positionsAt` both stalled,
  // then jumped when the sweep landed. Measured live at 21s between refreshes against a 15s interval.
  // `lastSweep` is whatever the endpoint is actually serving, which is the thing whose positions need to
  // be current.
  const sweep = cycle.lastSweep;
  const directory = sweepCache.get(DIRECTORY_KEY) as TramDirectory | null;
  if (!sweep || !directory) return;
  const now = Date.now();
  for (const tram of sweep.trams) {
    const track = tracks.get(tram.vehicleNo);
    if (track) advanceTram(tram, track, directory.points, now);
    // Recomputed here, not fixed at sweep time: a tram waiting at 20:01 for a 20:14 departure becomes a
    // running tram at 20:09 without the boards being re-read. See awaitingRunStart.
    tram.awaitingRun = awaitingRunStart(tram.estimates, tram.predicted, now);
    recordTrail(tram, now);
  }
  sweep.positionsAt = new Date(now).toISOString();
  recompute.positionsComputedAt = now;
}

/** Keep sweeping whether or not anyone is watching.
 *
 *  A sweep is the most expensive thing this server does — ~1000 TramTracker calls — and it used to
 *  happen only because a client asked, which meant the first person to open the map waited the whole
 *  cycle for it: measured cold, `/api/tramtracker/live` took 11.8s, all of it the sweep it had just
 *  started. Warm, the same request is served from the last snapshot in 10ms.
 *
 *  The cadence is SWEEP_TTL_MS, the same window the cache uses, so a warm tick lands about when the
 *  entry expires rather than recomputing something still current. sweepLiveTrams itself decides what
 *  that tick costs: a fresh entry is returned as-is, a stale one is served while the next sweep runs
 *  behind it, and concurrent callers coalesce onto the one cycle.
 *
 *  Started from instrumentation.ts at boot, beside the vehicle-position poller it mirrors.
 *
 *  Each tick goes through `sweepEngine`, not this copy's keepSwept. register() runs once, so the copy
 *  that started this loop is the one loaded at boot; after an edit the routes load a newer copy, and a
 *  loop calling its own function would go on running the old cycle code against the shared state. */
export function startSweepPolling(): void {
  if (!TRAMTRACKER_ENABLED) {
    console.info(
      getTimestamp(),
      "tram sweep: disabled (TRAMTRACKER_ENABLED) — no boards or runs will be fetched.",
    );
    return;
  }
  console.info(
    getTimestamp(),
    `tram sweep: polling every ${SWEEP_TTL_MS}ms so the fleet is known before it is asked for.`,
  );
  pollForever(
    "tram sweep",
    SWEEP_TTL_MS,
    () => sweepEngine.current?.keepSwept() ?? keepSwept(),
    1_000,
  );
}

/** An answer shaped like a sweep that read nothing. A fresh object each time: callers interpolate
 *  positions in place, and a shared one would accumulate their writes. `sweptAt` is now rather than
 *  the epoch, because consumers measure staleness against it and an ancient stamp would read as a
 *  failed sweep rather than a switched-off one. */
function emptySweep(): TramSweep {
  return {
    durationMs: 0,
    remembered: [],
    stopsFailed: 0,
    stopsPolled: 0,
    sweptAt: new Date().toISOString(),
    trams: [],
    unplaced: [],
  };
}

/** Every tram currently running, from a stop-board sweep. Cached for SWEEP_TTL_MS.
 *
 *  The REQUEST path: it marks someone as watching, which keeps the position recompute running, then
 *  serves whatever keepSwept has. */
export async function sweepLiveTrams(): Promise<TramSweep> {
  // Switched off at the source — see TRAMTRACKER_ENABLED. Returning here rather than at each of the
  // six call sites is what makes the guarantee checkable: no board is read, no run is fetched.
  if (!TRAMTRACKER_ENABLED) return emptySweep();
  recompute.lastRequestAt = Date.now();
  if (!recompute.timer) scheduleRecompute();
  return keepSwept();
}

/** The current sweep, starting the next one if it is due — without counting as a request.
 *
 *  This is what the poller calls. Its ticks must not refresh `lastRequestAt`: the recompute timer stops
 *  once nobody has asked for two minutes, and a poller that counted as asking would keep it running on an
 *  empty server forever (which is what the poller's own copy did before the state was shared). */
async function keepSwept(): Promise<TramSweep> {
  if (!TRAMTRACKER_ENABLED) return emptySweep();
  const hit = sweepCache.get(SWEEP_KEY) as TramSweep | null;
  if (hit) return hit;
  // Stale-while-revalidate: hand back the previous sweep at once and let the new one run behind it. The
  // boards it reads are 30s old at worst, and the positions served with them are recomputed on read
  // regardless — so waiting on ~1000 upstream calls would buy a fresher STOP list at the cost of freezing
  // the thing that actually moves.
  if (cycle.lastSweep) {
    if (!cycle.pending) void startSweep();
    return cycle.lastSweep;
  }
  if (cycle.pending) return cycle.pending;
  return startSweep();
}

/** The newest copy's cycle code, for the poller to call (see startSweepPolling). Assigned on every
 *  evaluation of this module rather than initialised once, so the latest copy always wins; the state it
 *  works on is the shared state either way. */
const sweepEngine = processShared(NAMESPACE, "engine", () => ({
  current: null as { keepSwept: () => Promise<TramSweep> } | null,
}));
sweepEngine.current = { keepSwept };

/** A multi-hour outage would otherwise write one "TramTracker is refusing us" line per sweep, so the
 *  message repeats at this interval. Entering and leaving the outage is always logged. */
const UNAVAILABLE_LOG_EVERY_MS = 10 * 60_000;
const outage = processShared(NAMESPACE, "outage", () => ({
  since: null as number | null,
  loggedAt: 0,
}));

/** The cycle TramTracker wouldn't let us run: no trams seen, `remembered` still carrying what the boards
 *  last said. Shaped like a sweep whose every board failed — which is what it is, only detected before
 *  the calls instead of by making them. Cached and kept like any other sweep so the endpoint serves it
 *  rather than erroring, and so the next cycle starts on the usual beat. */
function unavailableSweep(reason: string, started: number): TramSweep {
  const now = Date.now();
  outage.since ??= now;
  if (now - outage.loggedAt >= UNAVAILABLE_LOG_EVERY_MS) {
    outage.loggedAt = now;
    const minutes = Math.round((now - outage.since) / 60_000);
    console.warn(
      getTimestamp(),
      `tram sweep: skipped, TramTracker is not answering us — ${reason}` +
        (minutes > 0 ? ` (${minutes}m so far)` : ""),
    );
  }
  const sweep: TramSweep = {
    trams: [],
    unplaced: [],
    stopsPolled: 0,
    stopsFailed: 0,
    sweptAt: new Date().toISOString(),
    positionsAt: new Date().toISOString(),
    remembered: [...sightedHeadboards].map(([vehicleNo, entry]) => ({
      vehicleNo: Number(vehicleNo),
      routeNo: entry.routeNo,
      headBoardRouteNo: entry.headboard,
      destination: entry.destination,
      routeId: entry.routeId,
      sightedAt: new Date(entry.at).toISOString(),
    })),
    durationMs: Date.now() - started,
  };
  sweepCache.put(
    SWEEP_KEY,
    sweep,
    Math.max(SWEEP_TTL_MS - (Date.now() - started), MIN_SWEEP_GAP_MS),
  );
  cycle.lastSweep = sweep;
  return sweep;
}

function startSweep(): Promise<TramSweep> {
  // Already sweeping? JOIN it rather than starting another. This is what stops cycles piling up now the
  // TTL runs from the start: every caller that arrives mid-cycle — a request finding the entry expired,
  // or the stale-while-revalidate kick below — gets the one in flight, so there is never more than a
  // single cycle of upstream calls outstanding however often it is asked.
  if (cycle.pending) return cycle.pending;

  const run = (async (): Promise<TramSweep> => {
    const started = Date.now();
    // Where the cycle's time goes, split at the two upstream fan-outs. A sweep's total says nothing
    // about who it costs: the board and plan halves are `await`s, and the event loop serves every other
    // request straight through them, while what follows is one uninterrupted synchronous run — matching
    // every tram against its route's variants over synchronous node:sqlite. Measured against a request
    // probe, that tail is the only thing on this server that stalls anything: five sweeps, five stalls
    // of 150-270ms landing on the exact second each one finished, against a 4ms median.
    let phaseAt = started;
    const phases: Record<string, number> = {};
    const mark = (name: string) => {
      const now = Date.now();
      phases[name] = now - phaseAt;
      phaseAt = now;
    };
    // Health check BEFORE the fan-out. A cycle is ~380 board calls plus one per tram needing a plan,
    // and when TramTracker refuses us every one of them still went to the wire to be refused on its own
    // — while getTramDirectory threw, which 500ed /api/tramtracker/live. One token check answers it up
    // front, and costs nothing at all while the token we hold is still valid.
    const health = await tramTrackerReachable();
    if (!health.ok) return unavailableSweep(health.reason, started);
    if (outage.since !== null) {
      console.info(
        getTimestamp(),
        `tram sweep: TramTracker is answering again after ${Math.round(
          (Date.now() - outage.since) / 60_000,
        )}m.`,
      );
      outage.since = null;
      outage.loggedAt = 0;
    }

    cycleStats.driftApplied = [];
    cycleStats.driftDisputed = 0;
    cycleStats.driftSkipped = {
      noFix: 0,
      stale: 0,
      wrongLeg: 0,
      noTrail: 0,
      sideways: 0,
      tooBig: 0,
    };
    const { directions, points } = await getTramDirectory();
    const { stopDirections, headingAt } = sweepGeometry(directions, points);

    // TramTracker reports route NUMBERS; the map needs a GTFS route_id to attribute a tram to a route.
    const routeIdByNumber = getRouteIdByNumber(RouteType.Tram);
    const routeNoOf = sweepRouteNo;
    // The hand-maintained list, not a rule (see app/lib/tram-stops.ts). Deduped because the groups
    // are allowed to overlap — a StopNo can be an origin AND next to a crossover, and polling it twice
    // would just cost a call.
    const stops = FULL_SWEEP
      ? [...points.keys()].sort((a, b) => a - b)
      : [...new Set(TRAM_SWEEP_STOPS)];
    let stopsFailed = 0;
    // Spread, not pooled — see BOARD_SPREAD_MS. The pool is still right for the run calls below, which
    // go to ws3 and have no such limiter in front of them.
    const boards = await spread(stops, BOARD_SPREAD_MS, async (stopNo) => {
      try {
        return await ttGetNextPredictedRoutesCollection(stopNo);
      } catch {
        stopsFailed++;
        return [];
      }
    });

    // Hand the raw boards to whatever else needs them before they're reduced to sightings — a rider
    // clicking one of these stops gets this reading instead of asking TramTracker the same question
    // again. Published as soon as they're read, not at the end of the sweep, so the trip matching and
    // plan captures below (a few seconds) don't age the boards before anyone can use them.
    putSweptBoards(
      new Map(boards.map((rows, index) => [stops[index], rows ?? []])),
      Date.now(),
    );

    const trams = new Map<number, TramSighting>();
    // Every sighting, not just the soonest: the later ones are the tram's later RUNS (see
    // TramSighting.upcoming), which are otherwise thrown away.
    const allSightings = new Map<
      number,
      {
        at: number;
        dest: string;
        head: string;
        routeNo: string;
        stopNo: number;
      }[]
    >();
    boards.forEach((rows, index) => {
      const stopNo = stops[index];
      const directionsHere = stopDirections.get(stopNo);
      const up =
        directionsHere && directionsHere.size === 1
          ? [...directionsHere][0]
          : null;
      for (const row of rows ?? []) {
        // 0 / -1 mean a scheduled departure with no tram assigned yet — not a sighting.
        if (!row.VehicleNo || row.VehicleNo < 0) continue;
        const predicted = parseDotNetDate(row.PredictedArrivalDateTime);
        const point = points.get(stopNo);
        if (predicted) {
          if (!allSightings.has(row.VehicleNo))
            allSightings.set(row.VehicleNo, []);
          allSightings.get(row.VehicleNo)!.push({
            stopNo,
            routeNo: routeNoOf(row),
            head: row.HeadBoardRouteNo,
            dest: row.Destination,
            at: Date.parse(predicted),
          });
        }
        const existing = trams.get(row.VehicleNo);
        if (!existing) {
          const routeNo = routeNoOf(row);
          trams.set(row.VehicleNo, {
            vehicleNo: row.VehicleNo,
            routeNo,
            headBoardRouteNo: row.HeadBoardRouteNo,
            destination: row.Destination,
            up,
            lowFloor: row.IsLowFloorTram,
            airConditioned: row.AirConditioned,
            hasDisruption: row.HasDisruption,
            hasSpecialEvent: row.HasSpecialEvent,
            specialEventMessage: row.SpecialEventMessage?.trim() || null,
            nextStopNo: stopNo,
            nextStopName: point?.name ?? "",
            predicted,
            lat: point?.lat ?? null,
            lon: point?.lon ?? null,
            prevStopNo: null,
            prevStopName: "",
            progress: 0,
            tripId: null,
            shapeId: null,
            tripMatch: null,
            tripServiceDate: null,
            estimates: [],
            upcoming: [],
            routeId: routeIdByNumber.get(routeNo) ?? null,
            bearing: headingAt(routeNo, up, stopNo),
            // Set below, once the whole fleet's trips are settled — the flag is about a disagreement
            // with the trip this sweep is about to assign.
            feedTripReplaced: false,
            // Set from the tram's track once its plan is captured, below.
            atLayover: false,
            // Both set with the positions below, which is where the clock lives.
            awaitingRun: false,
            // Set with the trip match below, once the run history is consulted.
            runStartKnown: false,
            // Set once plans are captured, below.
            planKnown: false,
            sightings: 1,
          });
          continue;
        }
        existing.sightings++;
        // Keep the SOONEST sighting: that's the next stop the tram reaches, so it pins it as tightly as
        // the data allows. A later sighting further along its route says less about where it is now.
        if (
          predicted &&
          (!existing.predicted || predicted < existing.predicted)
        ) {
          // Everything derived from the sighting moves together — route included. Leaving routeNo on the
          // first sighting while the headboard advanced is what put a route-72 tram on route 16.
          const routeNo = routeNoOf(row);
          existing.nextStopNo = stopNo;
          existing.nextStopName = point?.name ?? "";
          existing.lat = point?.lat ?? null;
          existing.lon = point?.lon ?? null;
          existing.bearing = headingAt(routeNo, up ?? existing.up, stopNo);
          existing.predicted = predicted;
          existing.destination = row.Destination;
          existing.routeNo = routeNo;
          existing.headBoardRouteNo = row.HeadBoardRouteNo;
          existing.routeId = routeIdByNumber.get(routeNo) ?? null;
          if (up !== null) existing.up = up;
        } else if (existing.up === null && up !== null) {
          existing.up = up;
        }
      }
    });

    mark("boards");

    // ── Position between stops ────────────────────────────────────────────────
    // Everything above puts each tram ON its next stop. Now place it along the leg it's actually on.
    const now = Date.now();
    for (const [vehicleNo, track] of tracks)
      if (now - track.lastAt > TRACK_TTL_MS) tracks.delete(vehicleNo);
    // Same TTL for the run history: a tram unseen this long has finished whatever it was doing.
    for (const [vehicleNo, entry] of runEstimates)
      if (now - entry.lastAt > TRACK_TTL_MS) runEstimates.delete(vehicleNo);
    for (const [vehicleNo, entry] of lastRunKeys)
      if (now - entry.at > RUN_KEY_MEMORY_MS) lastRunKeys.delete(vehicleNo);

    // Which trams NEED a plan this cycle: new, changed run, or at a stop their plan doesn't contain (it
    // has gone somewhere the captured plan didn't predict, so the plan is stale). Every roster number is
    // captured below regardless — this only decides what gets captured FIRST, so these rules are now
    // about ordering rather than about spending calls. Kept in full because they are also the record of
    // what makes a plan stale, which the splice depends on.
    const inPlan = (track: TramTrack, stopNo: number) =>
      track.plan.some((stop) => stop.stopNo === stopNo);
    const needPlan = [...trams.values()].filter((tram) => {
      const track = tracks.get(tram.vehicleNo);
      // Recapture when the plan no longer explains the tram, OR when its headboard says it has changed
      // run. The headboard trigger looks wasteful — measured, it captures only ~6% of the new route,
      // because TramTracker flips the board while the tram is still finishing the old run. It earns its
      // place anyway: that throwaway capture forces a re-sync at the boundary, and the follow-up lands at
      // the true start of the new run (92% of the route). Dropping it left the stale plan in place —
      // its stops still match on shared corridors, so the failure comes late — and capture completeness
      // across the fleet fell from ~80% to 47%.
      return (
        !track ||
        track.routeNo !== tram.routeNo ||
        track.up !== tram.up ||
        !inPlan(track, tram.nextStopNo) ||
        // The plan has run out — every stop in it is behind us, so it no longer says where the tram is.
        !currentLeg(track.plan, track.offsetMs, now)
      );
    });
    // Every number in the roster, every cycle — the board pass cannot discover a tram no board mentions
    // (~3-4 a cycle), and those are only reachable here. It costs re-capturing plans that hadn't
    // changed, which the splice below already handles, and it buys plan freshness as a side effect: a
    // plan is never an old splice carried for a whole run.
    //
    // needPlan FIRST, the rest after. The two passes are sequential inside one SWEEP_TTL_MS window and
    // the upstream is not reliably fast — the same 626 calls measured 7.5s, 44.6s and 66.9s on different
    // days — so the order is what makes a slow cycle degrade gracefully instead of arbitrarily: the
    // trams whose plan no longer explains them are refreshed before the ones already accounted for.
    const priority = new Set(needPlan.map((tram) => tram.vehicleNo));
    const planTargets = [
      ...priority,
      ...tramFleetNumbers().filter((vehicleNo) => !priority.has(vehicleNo)),
    ];
    mark("tracks");
    const captured = await pool(planTargets, CONCURRENCY, (vehicleNo) =>
      capturePlan(vehicleNo),
    );
    mark("plans");
    // A number that answered with an EMPTY run captures as null (see capturePlan), so this is "trams
    // TramTracker described", not "calls that succeeded" — the gap between it and planTargets is the
    // roster's dead weight, which is what a cheaper cadence for the tail would be trading against.
    const planned = captured.filter(Boolean).length;
    captured.forEach((capture, index) => {
      const vehicleNo = planTargets[index];
      if (!capture) return;
      // A tram only the run endpoint knows about, assembled from that run alone. It carries no board
      // fields — no destination, no low-floor or air-conditioning flags, and `sightings: 0`, which is
      // what marks it as never having been seen on a board rather than seen once. Its position comes
      // from the plan like everyone else's: the first stop ahead, at the time predicted for it.
      const tram =
        trams.get(vehicleNo) ??
        (() => {
          const first = capture.stops[0];
          const point = points.get(first.stopNo);
          const fresh: TramSighting = {
            vehicleNo,
            routeNo: capture.routeNo,
            headBoardRouteNo: capture.headBoardRouteNo,
            destination: "",
            up: capture.up,
            lowFloor: false,
            airConditioned: false,
            hasDisruption: capture.hasDisruption,
            hasSpecialEvent: capture.hasSpecialEvent,
            specialEventMessage: capture.specialEventMessage,
            nextStopNo: first.stopNo,
            nextStopName: point?.name ?? "",
            predicted: new Date(first.eta).toISOString(),
            lat: point?.lat ?? null,
            lon: point?.lon ?? null,
            prevStopNo: null,
            prevStopName: "",
            progress: 0,
            tripId: null,
            shapeId: null,
            tripMatch: null,
            tripServiceDate: null,
            estimates: [],
            upcoming: [],
            routeId: routeIdByNumber.get(capture.routeNo) ?? null,
            bearing: headingAt(capture.routeNo, capture.up, first.stopNo),
            feedTripReplaced: false,
            atLayover: capture.atLayover,
            awaitingRun: false,
            runStartKnown: false,
            planKnown: true,
            sightings: 0,
          };
          trams.set(vehicleNo, fresh);
          return fresh;
        })();
      const fresh = capture.stops;
      const existing = tracks.get(tram.vehicleNo);
      // Recapturing MID-RUN would otherwise throw away the part of the plan the tram has already
      // covered: the endpoint only ever returns stops still ahead, so a second capture is a strictly
      // shorter tail. Both are TramTracker's own account of the same run, so where the new plan starts
      // inside the old one they splice — no inference, just not discarding what we were already told.
      // A different run (or no overlap to join on) replaces outright; there's nothing truthful to keep.
      // The RUN's own direction wins over the boards'. TramTracker states `Up` for the tram; a board
      // states the direction of the STOP, which the sweep then attributes to whoever is due there — and
      // at a terminus loop that inference goes wrong. Tram 6001 was published `up: false` while its own
      // run said `Up: true`, and because route 86 serves New Quay Prom and Waterfront City in direction 1
      // ONLY, the served-set filter then dropped two of its three plan stops as belonging to another
      // route+direction. It was left with a single estimate, which starved its trip match and its
      // timeline. Only meaningful because the capture succeeded: an empty run reports `Up: false` for a
      // tram it knows nothing about, and capturePlan returns null for those.
      tram.up = capture.up;
      tram.bearing = headingAt(tram.routeNo, capture.up, tram.nextStopNo);
      const sameRun =
        existing &&
        existing.routeNo === tram.routeNo &&
        existing.up === (tram.up ?? false);
      // Join on the first stop the two plans SHARE, not on the fresh plan's first stop. TramTracker
      // re-plans mid-run (a diversion, a stop dropped), so the new tail often doesn't begin at a stop the
      // old plan listed — matching only on fresh[0] failed there and threw the earlier stops away, which
      // is how a 14-stop plan became a 6-stop one.
      const freshStops = new Set(fresh.map((stop) => stop.stopNo));
      // A plan that begins BEHIND where the tram had got to is the next run, not this one continuing.
      //
      // On a route whose pattern is a loop this is the only thing that separates the two: route 30's
      // outbound pattern runs out along La Trobe St, back along Bourke St and into Docklands, so the next
      // lap's stops are all present in the current lap's plan and every one of them is a candidate join.
      // Splicing there stitched two laps into one plan — tram 6077 held Docklands Stadium and Central Pier
      // at 03:06 followed by Spencer St/La Trobe at 03:17, eleven minutes later and eighteen stops back —
      // and because route, direction and capture were then all unchanged, the run key held too and the
      // accumulated history merged the laps. That is what drew the near-vertical line from stop 19 to
      // stop 1 on the debug chart, and it breaks the matcher the same way a stale estimate does: the stop
      // list is no longer in order, so no variant can contain it.
      const atIdx = existing
        ? existing.plan.findIndex((stop) => stop.stopNo === existing.nextStopNo)
        : -1;
      const firstFreshIdx = existing
        ? existing.plan.findIndex((stop) => stop.stopNo === fresh[0].stopNo)
        : -1;
      // Only when the fresh plan's own first stop is placeable in the old one: a re-plan mid-run (a
      // diversion, a stop dropped) often starts somewhere the old plan never listed, and that still joins
      // on the first stop the two share.
      const restarted =
        atIdx >= 0 && firstFreshIdx >= 0 && firstFreshIdx < atIdx;
      const joinAt =
        sameRun && !restarted
          ? existing.plan.findIndex((stop) => freshStops.has(stop.stopNo))
          : -1;
      const plan =
        joinAt > 0 ? [...existing!.plan.slice(0, joinAt), ...fresh] : fresh;
      const continued = joinAt > 0;
      tracks.set(tram.vehicleNo, {
        plan,
        // The EARLIEST capture, since that's how far back the plan actually reaches.
        planCapturedAt: continued
          ? existing!.planCapturedAt
          : new Date(now).toISOString(),
        routeNo: tram.routeNo,
        up: tram.up ?? false,
        offsetMs: continued ? existing!.offsetMs : 0,
        // A continued run keeps where it had got to; a new one starts clean.
        prevStopNo: continued ? existing!.prevStopNo : null,
        nextStopNo: continued ? existing!.nextStopNo : plan[0].stopNo,
        progress: continued ? existing!.progress : 0,
        lastAt: now,
        lastEta: continued ? existing!.lastEta : plan[0].eta,
        legsSeen: continued ? existing!.legsSeen : 0,
        // A continued run keeps any dispute it had accrued; a fresh plan has nothing to condemn yet —
        // and a re-plan is itself the likeliest cure for the disagreement that caused one.
        disputeStrikes: continued ? existing!.disputeStrikes : 0,
        disputed: continued ? existing!.disputed : false,
        // The freshest word on it. Cleared again by advanceTram the moment the plan says the tram has
        // left its first stop, so a departed tram doesn't stay flagged until its next recapture.
        atLayover: capture.atLayover,
      });
    });

    // ── A BOARD SIGHTING IS A LEG, NOT A STOP ─────────────────────────────────
    //
    // Only TramTracker's per-tram run endpoint returns a plan, and the web controllers have no
    // equivalent (see app/api/tramtracker/ashx), so while ws3 refuses us every tram arrives here with a
    // board sighting and nothing else. A sighting alone places the tram ON the stop it is due at, at
    // progress 0, and there it stays until the next sweep moves it to the next stop — a fleet of markers
    // parked on stop icons, hopping between them once a minute.
    //
    // But a sighting says more than that. It names the stop the tram is due at AND when, the
    // route-direction chain names the stop before it, so the leg is known; the only unknown is how far
    // along, and that is arithmetic. The leg's own length at the fleet's measured pace says how long it
    // takes to run; the time still to go says how much of it is left.
    //
    // Expressed as a two-stop PLAN rather than a position, so everything downstream is unchanged: the
    // same currentLeg/legProgress that interpolate a ws3 plan interpolate this one, the same
    // applyPositionDrift nudges it from a GTFS-R fix, and refreshTramPositions keeps advancing it
    // between sweeps instead of freezing it until the next board.
    const chain = new Map<string, number[]>();
    for (const direction of directions)
      chain.set(
        `${direction.routeNo}|${direction.up ? 1 : 0}`,
        direction.stopNos,
      );
    for (const tram of trams.values()) {
      if (tracks.has(tram.vehicleNo) || !tram.predicted) continue;
      const eta = Date.parse(tram.predicted);
      if (!Number.isFinite(eta)) continue;
      const stopNos = chain.get(`${tram.routeNo}|${tram.up ? 1 : 0}`);
      const index = stopNos?.indexOf(tram.nextStopNo) ?? -1;
      if (!stopNos || index <= 0) continue; // nothing in front of it on this chain to run from
      // BACKWARDS FROM THE SIGHTING, not just one leg. The board's stop is the next SWEPT one, which the
      // curated list leaves up to seven stops beyond the tram's real next stop — so a two-stop plan puts
      // the tram on the last leg of a run it has not reached, and the clock finds it nowhere on that leg.
      // Measured: 68 of 359 trams interpolated that way, the other 291 still pinned to a stop. Walking
      // back until the accrued time covers the wait gives the clock a leg it can actually land in.
      const plan: { eta: number; stopNo: number }[] = [
        { stopNo: tram.nextStopNo, eta },
      ];
      let accrued = 0;
      for (let step = index - 1; step >= 0; step--) {
        const to = points.get(stopNos[step + 1]);
        const from = points.get(stopNos[step]);
        if (!from || !to) break;
        const metres = haversine(from, to);
        if (metres > MAX_LEG_METRES) break; // not really adjacent — see MAX_LEG_METRES
        accrued += (metres / LEG_SPEED_MS) * 1000 + DWELL_MS;
        plan.unshift({ stopNo: stopNos[step], eta: eta - accrued });
        // Far enough back to be behind the tram: once the walk reaches a time already past, the leg the
        // clock wants is inside the plan. One more stop for slack, then stop — a longer tail is a
        // fabrication about where it has BEEN, which nothing asks us for.
        if (eta - accrued < now) break;
      }
      // ...and FORWARD past the sighting, so the clock has a leg ahead between sweeps.
      //
      // Motion is decoupled from the sweep on purpose (see refreshTramPositions): positions are
      // re-interpolated every POSITION_REFRESH_MS from the plan alone. A plan that ends at the sighted
      // stop gives that machinery nothing to advance along the moment the tram reaches it, so the marker
      // freezes until the next sweep — a minute of stillness, where a captured ws3 plan would have run
      // on for the rest of the journey. Far enough ahead to outlast a cycle, and no further: every stop
      // here is arithmetic, and the next sighting replaces the lot.
      let ahead = 0;
      for (let step = index + 1; step < stopNos.length; step++) {
        const from = points.get(stopNos[step - 1]);
        const to = points.get(stopNos[step]);
        if (!from || !to) break;
        const metres = haversine(from, to);
        if (metres > MAX_LEG_METRES) break;
        ahead += (metres / LEG_SPEED_MS) * 1000 + DWELL_MS;
        plan.push({ stopNo: stopNos[step], eta: eta + ahead });
        if (ahead > SWEEP_TTL_MS * 2) break;
      }
      if (plan.length < 2) continue;
      const sightingIndex = plan.findIndex(
        (stop) => stop.stopNo === tram.nextStopNo,
      );
      const prevStopNo = plan[Math.max(0, sightingIndex - 1)].stopNo;
      tracks.set(tram.vehicleNo, {
        plan,
        synthetic: true,
        planCapturedAt: new Date(now).toISOString(),
        routeNo: tram.routeNo,
        up: tram.up ?? false,
        offsetMs: 0,
        prevStopNo,
        nextStopNo: tram.nextStopNo,
        progress: 0,
        lastAt: now,
        lastEta: eta,
        legsSeen: 0,
        disputeStrikes: 0,
        disputed: false,
        atLayover: false,
      });
    }

    for (const tram of trams.values()) {
      const track = tracks.get(tram.vehicleNo);
      if (!track) continue;

      // Re-time the plan from this sweep's sighting. The board saw the tram due at some stop further
      // along; the gap between that and the plan's own prediction for the SAME stop is how far the run
      // has drifted, and applying it shifts every remaining leg — one observation re-times the lot.
      const observed = tram.predicted ? Date.parse(tram.predicted) : null;
      if (observed != null) {
        const drift = planOffset(track.plan, tram.nextStopNo, observed);
        if (drift != null) track.offsetMs = drift;
      }

      // ...and then from the reported POSITION, where there is one we trust. A second, independent
      // measurement of the same drift — see applyPositionDrift.
      applyPositionDrift(tram, track, points, now);

      advanceTram(tram, track, points, now);
    }

    mark("splice");

    // ── One trip per tram ─────────────────────────────────────────────────────
    // Trip matching is per tram, and a tram on its own has no way of knowing another has already claimed
    // the trip it likes best. Live, that had 16 trips each claimed by two trams — 32 of 204. A trip is
    // run by exactly one vehicle, so at least one of each pair was wrong.
    //
    // Resolving it needs the whole fleet at once, which is what the sweep has. Every tram offers its
    // ranked candidates; the closest fit anywhere in the fleet is settled first, and a tram whose best
    // trip has gone takes its next. Greedy on the global ordering rather than per tram, so a tram that
    // fits a trip to the second loses it to one that fits to the second.
    const offers: {
      candidates: number;
      deltaMs: number;
      marginMs: number | null;
      planStops: number;
      rank: number;
      score: number | null;
      scoreAhead: number | null;
      scoreBehind: number | null;
      serviceDate: string | null;
      shapeId: string | null;
      // Carried through so an assignment can report the evidence behind it (see TramSighting.tripMatch).
      tier: "today" | "catalogue";
      tripId: string;
      vehicleNo: number;
    }[] = [];
    // FIRST, every tram's stop list; the matching needs the whole fleet's before it can start. Which
    // parts of a route are running is a question only the fleet can answer — one tram's silence about a
    // stop is indistinguishable from our having found it further along — and matchTramTrip uses the
    // answer to choose the line it draws (see `servedNow` there).
    const listed: {
      planStops: { estimated: string; stopId: string }[];
      tram: TramSighting;
      ttStops: { estimated: string; stopId: string }[];
    }[] = [];
    for (const tram of trams.values()) {
      const track = tracks.get(tram.vehicleNo);
      // Every tram, before the plan gate below drops the ones without one: whether TramTracker describes
      // this tram's run at all is what tells the client if its estimates are a pattern or just times.
      // "TramTracker described this tram's run" — which a synthesised plan did not.
      tram.planKnown = !track?.synthetic && (track?.plan.length ?? 0) > 0;
      if (!track || track.plan.length < 3) continue;
      // The plan doubles as the match input: it's this tram's own stops with predicted times, which is
      // exactly what the matcher wants. Its StopNos have to cross the bridge first though — everything
      // downstream of TramTracker matches on GTFS stop_ids.
      const gtfsIds = await gtfsStopIdsForStopNos(
        track.plan.map((stop) => stop.stopNo),
      );
      const planStops = track.plan.flatMap((stop, index) =>
        gtfsIds[index]
          ? [
              {
                stopId: gtfsIds[index]!,
                estimated: new Date(stop.eta + track.offsetMs).toISOString(),
              },
            ]
          : [],
      );
      if (planStops.length < 3) continue;
      // Reported, not acted on: the variant score runs regardless (see matchTramTrip), and this says how
      // much the result is worth — a run seen from its start is scored on its whole stop list, one picked
      // up mid-journey only on the part we caught.
      const history = runEstimates.get(tram.vehicleNo);
      // `fromRunStart` is decided when the history is CREATED — we watched the run change, so the earliest
      // stop we go on to hold is the run's first. It can stop being true afterwards: stops get dropped as
      // not belonging to the route+direction, and a history created late in a run holds only what is
      // ahead. The timeline drops the scheduled pattern's earlier rows on the strength of this flag, so a
      // claim we can't support hides the leg the tram has already run — tram 6001 showed one stop out of
      // a whole 86 route. So it also has to be EARNED: we must actually hold a stop the tram has passed.
      const passed = [...(history?.stops ?? [])].some(
        ([, entry]) => Date.parse(entry.estimated) < now,
      );
      tram.runStartKnown = !!history?.fromRunStart && passed;
      // Matched against every stop TramTracker has named for this run, not just the ones ahead. The plan
      // only ever looks FORWARD, and the score penalises a variant for stops the tram doesn't call at — so
      // scoring on the plan alone counted the stops BEHIND the tram against its own pattern, and handed
      // the match to whichever variant happened to begin near where the tram had got to. Route 58 trams
      // whose runs began at Victoria St/Peel St came out on pattern 1814, which starts at City Rd/Kings
      // Way, several stops ahead of them. The accumulated history supplies the stops already passed.
      const known = new Map<string, string>();
      for (const [stopId, entry] of history?.stops ?? [])
        known.set(stopId, entry.estimated);
      for (const stop of planStops) known.set(stop.stopId, stop.estimated);
      const ttStops = [...known]
        .map(([stopId, estimated]) => ({ stopId, estimated }))
        .sort((a, b) => a.estimated.localeCompare(b.estimated));
      listed.push({ tram, ttStops, planStops });
    }

    // What each route+direction is ACTUALLY running: every stop any of its trams is predicted at. A
    // stop missing from this is one no tram is going to — route 58's West Coburg end under the Peel St
    // works — as opposed to one we simply haven't watched this tram reach.
    //
    // Thinly-run legs are left out entirely rather than guessed at: with one or two trams on a leg, a
    // stop's absence says more about the sample than the service, and matchTramTrip then falls back to
    // letting the line follow the trip.
    const servedByLeg = new Map<string, Set<string>>();
    const tramsByLeg = new Map<string, number>();
    for (const entry of listed) {
      const key = `${entry.tram.routeId}|${entry.tram.up ? 1 : 0}`;
      const served = servedByLeg.get(key) ?? new Set<string>();
      for (const stop of entry.ttStops) served.add(stop.stopId);
      servedByLeg.set(key, served);
      tramsByLeg.set(key, (tramsByLeg.get(key) ?? 0) + 1);
    }

    for (const { tram, ttStops, planStops } of listed) {
      const leg = `${tram.routeId}|${tram.up ? 1 : 0}`;
      const servedNow =
        (tramsByLeg.get(leg) ?? 0) >= MIN_LEG_TRAMS
          ? servedByLeg.get(leg)
          : undefined;
      // Falls back to the plan alone when the fuller list matches nothing: one stray stop in the history —
      // a transposed pair, a stop TramTracker mentioned once — would otherwise fail containment and cost
      // the tram its trip entirely, which is worse than matching on less evidence.
      const match =
        matchTramTrip(tram.routeId, tram.up ?? false, ttStops, { servedNow }) ??
        matchTramTrip(tram.routeId, tram.up ?? false, planStops, { servedNow });
      if (!match) continue;
      // How decisive this tram's own ranking was, carried on every offer it makes: the gap between its
      // best and second-best fit. Near zero means two trips fitted almost equally well.
      const marginMs =
        match.candidates.length > 1
          ? match.candidates[1].deltaMs - match.candidates[0].deltaMs
          : null;
      match.candidates
        .slice(0, MAX_TRIP_CANDIDATES)
        .forEach((candidate, index) =>
          offers.push({
            vehicleNo: tram.vehicleNo,
            shapeId: match.shapeId,
            score: match.score,
            scoreAhead: match.scoreAhead,
            scoreBehind: match.scoreBehind,
            tripId: candidate.tripId,
            deltaMs: candidate.deltaMs,
            serviceDate: candidate.serviceDate,
            tier: match.tier,
            planStops: match.planStops,
            candidates: match.candidates.length,
            rank: index + 1,
            marginMs,
          }),
        );
    }
    offers.sort((a, b) => a.deltaMs - b.deltaMs);
    const takenTrip = new Set<string>();
    const assigned = new Map<number, (typeof offers)[number]>();
    for (const offer of offers) {
      if (assigned.has(offer.vehicleNo) || takenTrip.has(offer.tripId))
        continue;
      assigned.set(offer.vehicleNo, offer);
      takenTrip.add(offer.tripId);
    }
    tripAssignments.clear();
    cycleStats.unstartedTrips = 0;
    for (const [vehicleNo, at] of assigned) {
      // An infinite delta is matchTramTrip's representative-trip fallback: nothing scheduled fitted, so
      // it handed back the index's trip for the PATTERN. Its own comment says the times "aren't this
      // run's", and nothing downstream used to honour that — the trip was assigned like any other and
      // the panel printed its timetable. Tram 2072 drew a 05:47-06:26 morning run while it was out at
      // 22:01, because that was the representative trip for its pattern.
      //
      // So the shape is kept and the TRIP is not. The client already does the right thing with a tram
      // that has a shape and no trip: usingRepTrip draws the route's representative pattern with every
      // row untimed (see index.tsx), which is the same pattern this fallback was reaching for, minus the
      // claim that its clock belongs to this tram. The trip is not published to tripAssignments either,
      // so the GTFS-R rewrite does not put it on the vehicle feed.
      const fits = Number.isFinite(at.deltaMs);
      // A tram's shape and its trip must describe the same variant, or everything downstream disagrees
      // about which one it is on — see coherentShapeForTrip. Only consulted where a trip is actually
      // assigned; without one the scored shape stands alone, which is the whole point of the fallback.
      const shapeId = fits
        ? coherentShapeForTrip(at.shapeId, at.tripId)
        : at.shapeId;
      if (fits)
        tripAssignments.set(String(vehicleNo), {
          tripId: at.tripId,
          shapeId,
        });
      const tram = trams.get(vehicleNo);
      if (tram) {
        tram.tripId = fits ? at.tripId : null;
        tram.tripServiceDate = fits ? at.serviceDate : null;
        tram.shapeId = shapeId;
        tram.tripMatch = {
          via: "stop pattern",
          planStops: at.planStops,
          score: at.score,
          scoreAhead: at.scoreAhead,
          scoreBehind: at.scoreBehind,
          tier: at.tier,
          deltaMs: at.deltaMs,
          candidates: at.candidates,
          rank: at.rank,
          marginMs: at.marginMs,
        };
      }
    }

    // ── Trams TramTracker publishes no plan for ───────────────────────────────
    // The pattern match above needs the tram's own stop list, and for some routes there isn't one:
    // GetNextPredictedArrivalTimeAtStopsForTramNo returns ZERO stops for every City Circle tram, running
    // or not, while the stop boards list them normally. Those trams reached here with no trip at all — so
    // no shape, no scheduled times on the timeline — even though the departures board beside them had
    // already resolved the very same service from its own schedule. Clicking the tram and clicking its
    // departure showed two different things about one vehicle.
    //
    // Resolve them the way that board does: the stop the tram is heading for and the minute it's due
    // there identify the service, since a route calls at a stop once per run. Weaker evidence than a whole
    // stop pattern, so it's strictly a fallback — only trams the pattern match couldn't place — and it
    // goes through the same settlement, closest fit first with each trip handed out once, so the fleet
    // keeps its one-trip-per-tram invariant across both tiers.
    // RANKED, like the pattern tier above. One candidate per tram meant a tram whose best trip was taken
    // by a closer fit got nothing — and with nothing it has no shape, no timeline, no Services list, and
    // no trip order to cut its estimates at when a loop wraps. That is the whole of the City Circle's
    // experience of this tier: measured, 2 of 5 of its trams lost their only candidate that way.
    const byStopTime: {
      candidates: number;
      marginMs: number | null;
      match: ReturnType<typeof matchTramServiceTrips>[number];
      rank: number;
      vehicleNo: number;
    }[] = [];
    const unplaced = [...trams.values()].filter(
      (tram) =>
        !tram.tripId && tram.routeId && tram.nextStopNo && tram.predicted,
    );
    const unplacedStops = await gtfsStopIdsForStopNos(
      unplaced.map((tram) => tram.nextStopNo!),
    );
    unplaced.forEach((tram, index) => {
      const gtfsStopId = unplacedStops[index];
      if (!gtfsStopId) return;
      const matches = matchTramServiceTrips(
        tram.routeId!,
        gtfsStopId,
        tram.predicted!,
        { limit: MAX_TRIP_CANDIDATES },
      );
      // How decisive this tram's own ranking was — near zero means two trips fitted almost equally and
      // the winner was close to arbitrary. Same field, same meaning, as the pattern tier.
      const marginMs =
        matches.length > 1 ? matches[1].deltaMs - matches[0].deltaMs : null;
      matches.forEach((match, rank) =>
        byStopTime.push({
          vehicleNo: tram.vehicleNo,
          match,
          rank: rank + 1,
          marginMs,
          candidates: matches.length,
        }),
      );
    });
    byStopTime.sort((a, b) => a.match.deltaMs - b.match.deltaMs);
    for (const offer of byStopTime) {
      const { vehicleNo, match } = offer;
      if (takenTrip.has(match.tripId)) continue;
      const tram = trams.get(vehicleNo);
      if (!tram || tram.tripId) continue;
      takenTrip.add(match.tripId);
      tripAssignments.set(String(vehicleNo), {
        tripId: match.tripId,
        shapeId: match.shapeId ?? null,
      });
      tram.tripId = match.tripId;
      tram.tripServiceDate = match.serviceDate;
      tram.shapeId = match.shapeId;
      tram.tripMatch = {
        via: "stop + time",
        deltaMs: match.deltaMs,
        planStops: null,
        score: null,
        scoreAhead: null,
        scoreBehind: null,
        tier: null,
        candidates: offer.candidates,
        rank: offer.rank,
        marginMs: offer.marginMs,
      };
    }

    // ── Later runs ────────────────────────────────────────────────────────────
    // Split each tram's sightings into runs, on either of two boundaries.
    //
    // DESTINATION CHANGE. Consecutive sightings share a destination while the tram is on one run, so a
    // change of destination starts the next — and its first sighting is roughly where that run begins.
    //
    // END OF THE ASSIGNED TRIP. The destination rule alone can't see a boundary the destination doesn't
    // announce, and the clearest case is a loop: every City Circle sighting says "City Circle", so laps
    // ran together into one endless run and the tram showed no upcoming service at all. Once a tram has
    // a trip, that trip's own stop order says where the run ends — a sighting that lands off the trip, or
    // back at a stop already passed, is the next run. Applied to every trip, not just loops: a linear
    // run's sightings go off-trip the same way once it turns around, and the boundary is the same fact.
    //
    // Without a trip there is nothing to order against, so those trams keep the destination rule alone.
    const upcomingOffers: {
      match: NonNullable<ReturnType<typeof matchTramServiceTrip>>;
      run: TramService;
    }[] = [];
    // Every tram, not just the ones a board named. A tram found only through its own run — which the
    // full sweep surfaces and no board mentions, tram 6002 running a 42-stop route 86 with three other
    // trams on every board it was due at — has no sightings to split into runs, but it does have a plan,
    // and the plan is what the history is mostly made of for everyone else anyway: TramTracker's own
    // per-stop times for the run. Keying this loop on sightings left those trams positioned but mute,
    // with no estimates, no stop pattern to match on and so no trip. With none, the run-splitting below
    // simply finds no boundaries and `upcoming` comes back empty, which is the truth about them.
    for (const tram of trams.values()) {
      const vehicleNo = tram.vehicleNo;
      const sightings = allSightings.get(vehicleNo) ?? [];
      // Bridged up front: the run boundaries need every sighting's position on the trip, not just the
      // current run's.
      const sightingStops = await gtfsStopIdsForStopNos(
        sightings.map((sighting) => sighting.stopNo),
      );
      const tripOrder = tram.tripId ? stopOrderForTrip(tram.tripId) : null;
      const positionOnTrip = new Map(
        sightings.map((sighting, index) => {
          const stopId = sightingStops[index];
          return [sighting, stopId ? tripOrder?.get(stopId) : undefined];
        }),
      );
      // Where one run ends and the next begins — see splitSightingsIntoRuns. `currentRun` is every board
      // that named the tram for the run it is on NOW: each a real TramTracker prediction for it at that
      // stop, which is exactly what the per-tram run endpoint would have returned had it described this
      // tram at all.
      const { runStarts, currentRun } = splitSightingsIntoRuns(
        sightings,
        tripOrder ? (sighting) => positionOnTrip.get(sighting) : null,
      );
      const runs: TramService[] = runStarts.map((sighting) => ({
        routeNo: sighting.routeNo,
        headBoardRouteNo: sighting.head,
        destination: sighting.dest,
        stopNo: sighting.stopNo,
        stopName: points.get(sighting.stopNo)?.name ?? "",
        at: new Date(sighting.at).toISOString(),
        tripId: null,
        shapeId: null,
        directionId: null,
        serviceDate: null,
      }));
      const currentRunSightings = currentRun.map((sighting) => ({
        stopNo: sighting.stopNo,
        at: sighting.at,
      }));
      // The current run's sightings as per-stop estimates. The run boundary above has already cut them
      // to the run the tram is actually on, so this only has to bridge and de-duplicate.
      const seenStops = new Set<string>();
      const currentStops = await gtfsStopIdsForStopNos(
        currentRunSightings.map((sighting) => sighting.stopNo),
      );
      // Which run these belong to. The trip is the stable identity where the tram has one; without it,
      // the route, direction and the capture the plan came from are what change when the run does.
      const track = tracks.get(vehicleNo);
      const runKey =
        tram.tripId ??
        `${tram.routeNo}|${tram.up ?? "?"}|${track?.planCapturedAt ?? ""}`;
      // What the run IS, independent of which trip we currently think it is. A trip can change under a
      // tram without the tram doing anything: the fleet-wide settlement is greedy and re-runs every
      // sweep, so a tram whose evidence fits two trips almost equally can flip between them — and on the
      // City Circle, where every lap is the same journey to the same destination, that is routine.
      // Treating a re-decision as a new run threw the accumulated history away and left the tram with
      // only the stops ahead of it, which is exactly the half the boards can rebuild and the half we
      // didn't need. Measured across one sweep: City Circle tram 983 went from 23 stops to 13, and two
      // ordinary trams lost theirs the same way, all three on a trip change alone.
      const runShape = `${tram.routeNo}|${tram.up ?? "?"}|${track?.planCapturedAt ?? ""}`;
      let history = runEstimates.get(vehicleNo);
      // Same journey, different trip id: keep every stop and just adopt the new key. A genuine run change
      // moves the route, the direction or the plan capture with it, and still resets below.
      if (history && history.key !== runKey && history.runShape === runShape)
        history.key = runKey;
      if (!history || history.key !== runKey) {
        // A different run — the previous one is over, and its stops say nothing about this one. Whether we
        // WATCHED that change is the useful part: a history replacing another one starts at the run's
        // first stop, while the first history for a tram starts wherever we found it.
        history = {
          key: runKey,
          runShape,
          // Three ways to know the estimates start at the run's beginning. We watched the previous run end
          // (`history`); the tram is at a layover right now, so its captured plan covers the run from its
          // first stop by construction; or we remember it on a DIFFERENT run from before, which is the
          // same fact as the first but survives the tram going quiet at a turnaround (see lastRunKeys).
          fromRunStart:
            !!history ||
            !!track?.atLayover ||
            (lastRunKeys.get(vehicleNo)?.key ?? runKey) !== runKey,
          stops: new Map(),
          lastAt: now,
        };
        runEstimates.set(vehicleNo, history);
      }
      history.lastAt = now;
      lastRunKeys.set(vehicleNo, { key: runKey, at: now });

      // The plan first: TramTracker's own per-stop times for the run, RE-TIMED to this sweep's sighting,
      // then boards overwrite where they have something, being the fresher word on the same stop.
      //
      // The offset is the difference between what the plan predicted for the stop the tram was just
      // sighted at and when the board now says it's due there — the same correction the position and the
      // trip match already run on. A plan is a snapshot, and a tram sitting at a layover has its
      // departure pushed back again on every board read while its captured plan keeps the old times: tram
      // 131 held a plan from 15:25:06 against a board saying 15:35, so its whole run displayed ten
      // minutes early. Board-derived estimates stay raw by contrast — those are observations of a time
      // TramTracker stated, not projections from an older capture.
      // Stops this route+direction doesn't serve are not part of this run, whichever source named them.
      // A turnback carries a GTFS record per direction and TramTracker a board for each, so both name the
      // tram standing there — route 19's Brunswick Rd/Sydney Rd #19 is stop 16728 (StopNo 2419, outbound)
      // and stop 17327 (StopNo 1419, inbound) — and we would keep a prediction against both. Only one is
      // on the run, and the timetable says which: no inbound variant serves the outbound record. Kept out
      // of the history entirely, so the trip match, the stop timeline and the map all see one stop rather
      // than each deciding for itself. Tram 5021 listed Brunswick Rd twice in its timeline for want of
      // this, and its outbound record made every inbound variant fail containment, costing it the match.
      //
      // A stop no variant serves AT ALL is what this drops; one served by another variant of the same
      // route (a diversion the tram's own pattern lacks) survives and can still be inserted downstream.
      const served = tram.routeId
        ? tramRouteStops(tram.routeId, tram.up == null ? null : tram.up ? 1 : 0)
        : null;
      const onThisRun = (stopId: string) =>
        !served || served.size === 0 || served.has(stopId);
      // A SYNTHESISED plan is not TramTracker speaking — see TramTrack.synthetic. Its times place the
      // tram along a leg; they are not predictions and must not be published as any. Everything below
      // would otherwise write them into this run's per-stop estimates, where the timeline presents them
      // as TramTracker's own, and a tram would appear to have been predicted at every stop of a chain
      // it was merely walked back along.
      if (track && !track.synthetic) {
        const planStops = await gtfsStopIdsForStopNos(
          track.plan.map((stop) => stop.stopNo),
        );
        // Only the part of the plan that is still THIS run. Past the turnaround the plan describes the
        // tram's next run, and on a route that returns the way it came those are the same stops — whose
        // entries would overwrite this run's times with the next one's. See runPlanEnd for tram 2116,
        // where it put the next run's 21:08 and 21:09 on the first two stops of a run seven minutes down.
        const planEnd = runPlanEnd(
          planStops.map((stopId) =>
            stopId ? tripOrder?.get(stopId) : undefined,
          ),
        );
        track.plan.slice(0, planEnd).forEach((stop, index) => {
          const stopId = planStops[index];
          if (!stopId || !onThisRun(stopId)) return;
          const existing = history!.stops.get(stopId);
          if (existing?.fromBoard) return; // a board reading outranks a captured plan
          history!.stops.set(stopId, {
            estimated: new Date(stop.eta + track.offsetMs).toISOString(),
            fromBoard: false,
          });
        });
      }
      for (const [index, sighting] of currentRunSightings.entries()) {
        const stopId = currentStops[index];
        if (!stopId || seenStops.has(stopId) || !onThisRun(stopId)) continue;
        seenStops.add(stopId);
        history.stops.set(stopId, {
          estimated: new Date(sighting.at).toISOString(),
          fromBoard: true,
        });
      }
      // Resolve each later run to a real trip, so clicking it opens a scheduled stop timeline rather
      // than a bare label. Needs the GTFS stop id, so the sighted StopNo crosses the bridge first.
      // Offered, not assigned, here — see the settlement below.
      //
      // Done BEFORE the estimates below, which need to know where this tram's next run starts.
      const later = runs.slice(1);
      const gtfsStops = await gtfsStopIdsForStopNos(
        later.map((run) => run.stopNo),
      );
      // This tram's offers, kept separately as well as appended: upcomingOffers is fleet-wide, and
      // bounding one tram's run by another tram's next trip would cut it anywhere at all.
      const ownOffers: typeof upcomingOffers = [];
      later.forEach((run, index) => {
        const gtfsStopId = gtfsStops[index];
        const runRouteId = routeIdByNumber.get(run.routeNo);
        if (!gtfsStopId || !runRouteId) return;
        const match = matchTramServiceTrip(runRouteId, gtfsStopId, run.at);
        if (match) ownOffers.push({ run, match });
      });
      upcomingOffers.push(...ownOffers);
      tram.upcoming = later;

      // The stops of the runs THIS tram is due to make next. Built from the matched trips rather than the
      // sighted stop alone: a sighting names ONE stop, and cutting there would keep whatever of the next
      // run preceded it — on route 30 that leaves most of the return leg still appended. The trip names
      // the whole leg, so the cut lands on its first stop. See currentRunEstimates.
      const laterRunStops = new Set<string>();
      for (const { match } of ownOffers)
        for (const stopId of stopOrderForTrip(match.tripId).keys())
          laterRunStops.add(stopId);

      // Published as ONE run's worth. The accumulated stops can span a lap boundary on a route whose
      // runs share a pattern — the City Circle, where nothing but the trip id distinguishes one lap from
      // the next, so the history never resets — and the next lap's stops then sit among this lap's, at
      // the same minute and under the loop's second record for the same place. Attributed by walking the
      // assigned trip: see currentRunEstimates. Without a trip there is nothing to walk, so the list
      // stands as it is.
      const timeOrdered = [...history.stops]
        .map(([stopId, entry]) => ({ stopId, estimated: entry.estimated }))
        .sort((a, b) => a.estimated.localeCompare(b.estimated));
      tram.estimates = tripOrder
        ? currentRunEstimates(
            timeOrdered,
            (stopId) => tripOrder.get(stopId),
            laterRunStops,
          )
        : timeOrdered;

      // ...and now CHECK the claim that those estimates begin where the run does, instead of inferring
      // it. `fromRunStart` above is an inference from run-key memory — we remember this tram on another
      // run recently, so this must be one we watched begin — and it is wrong whenever a tram goes quiet
      // and comes back MID-RUN. Tram 6023 claimed it with its earliest held stop 15th of 38: the run
      // began at Blyth St at 07:45, the boards only named it at Spring St at 08:00, and the timeline
      // then dropped fourteen scheduled rows and presented Spring St as where the run started. Measured
      // across the fleet, 14 of 131 claims were wrong that way, the worst holding nothing before stop 27
      // of 53.
      //
      // The assigned trip's own stop order settles it: if the earliest stop we hold is not at the run's
      // beginning, we did not see it begin, whatever the run keys say. Two stops of slack, because
      // TramTracker does not always predict the first call of a run it is otherwise describing whole.
      if (tram.runStartKnown && tripOrder) {
        const earliest = Math.min(
          ...tram.estimates.map(
            (stop) => tripOrder.get(stop.stopId) ?? Number.POSITIVE_INFINITY,
          ),
        );
        tram.runStartKnown = earliest <= RUN_START_SLACK_STOPS;
      }
    }

    // ── One trip per upcoming run ─────────────────────────────────────────────
    // Each later run is matched on its own — route + stop + clock — with no idea what the rest of the
    // fleet has claimed, so two runs could resolve to the same trip. Live, that put tram 5002's next run
    // on trip 03-1--88-T5-142612101 while tram 2130 was already running it: 5002's headboard said "1d to
    // Holmes & Moreland Rds", a short working, and the nearest scheduled route-1 call at that stop and
    // minute belonged to 2130's full East Coburg service.
    //
    // Same settlement as the current runs above: every offer ranked by how closely it fits, closest
    // first, each trip handed out once. Current assignments are seeded as already taken — those come
    // from the fleet-wide stop-pattern match, which is the stronger evidence. A run that loses its trip
    // keeps a null one and stays unclickable, rather than pointing at another tram's service.
    const takenUpcoming = new Set(
      [...tripAssignments.values()].map((assignment) => assignment.tripId),
    );
    upcomingOffers.sort((a, b) => a.match.deltaMs - b.match.deltaMs);
    for (const { run, match } of upcomingOffers) {
      if (takenUpcoming.has(match.tripId)) continue;
      takenUpcoming.add(match.tripId);
      run.tripId = match.tripId;
      run.shapeId = match.shapeId;
      run.directionId = match.directionId;
      run.serviceDate = match.serviceDate;
    }

    // GTFS stop_id → TramTracker StopNo, for the projection below. The plan store is keyed by StopNo,
    // but a trip's stops are GTFS ids.
    const stopNoByGtfs = new Map<string, number>();
    for (const [stopNo, gtfsId] of Object.entries(TRAM_STOP_MAP))
      if (gtfsId && !stopNoByGtfs.has(gtfsId))
        stopNoByGtfs.set(gtfsId, Number(stopNo));

    mark("match");

    // ── The fleet's plans, inverted by stop ───────────────────────────────────
    // Each track holds the tram's whole remaining run with a predicted time per stop. Turned inside out
    // — stop → trams due there — that answers the stop-board question for the 1200-odd stops the sweep
    // never polls, and adds depth at the ones it does. Built here — after the re-timing AND after the
    // fleet-wide trip settlement below — so every call carries this sweep's drift correction and the
    // trip the tram was actually assigned. Built before the settlement, `tram.tripId` was still null on
    // every call, which cost the stop board the one field that tells a terminating call from a passing
    // one (see PlanCall.tripId): tram 235's 12a kept reading as a departure at its own last stop.
    // See tram-boards.ts for what the plan-derived board is measured to be worth.
    const calls = new Map<number, PlanCall[]>();
    for (const [vehicleNo, track] of tracks) {
      const tram = trams.get(vehicleNo);
      if (!tram) continue; // tracked but not sighted this sweep — its plan may be stale
      for (const stop of track.plan) {
        // RAW, not re-timed. `offsetMs` is a motion correction: it shifts the whole plan so the marker
        // sits where the clock says the tram has got to between sweeps. A board is a different claim —
        // it reports what TramTracker predicted, and a rider comparing our board against the real one
        // should see the same minute. Baking the drift in made every row differ from the source by the
        // size of the correction (measured p50 12s), for no gain: the number displayed is TramTracker's
        // to state, and it restates it on the next sweep anyway.
        const predicted = new Date(stop.eta).toISOString();
        calls.set(stop.stopNo, [
          ...(calls.get(stop.stopNo) ?? []),
          {
            vehicleNo,
            routeNo: tram.headBoardRouteNo || tram.routeNo,
            destination: tram.destination,
            predicted,
            tripId: tram.tripId,
            isLowFloor: tram.lowFloor,
            airConditioned: tram.airConditioned,
            source: "run",
          },
        ]);
      }
    }

    // ── Later runs, projected across their stops ──────────────────────────────
    // A tram's plan covers the run it is ON, so a stop 20 minutes out is mostly listing trams still
    // finishing the opposite direction — measured, reproduction of a real board fell from ~92% inside 10
    // minutes to 36% past 30. Those trams are not unknown to us: a board named the vehicle for the later
    // run, and the settlement above resolved it to a GTFS trip. Anchor that trip's schedule to the one
    // stop TramTracker actually predicted and every other stop follows.
    //
    // Weaker than a plan and labelled as such (source "upcoming"): the vehicle and the anchor are
    // observed, the rest is the timetable shifted onto them. It says "this tram, roughly then", not
    // "TramTracker predicts this".
    for (const tram of trams.values()) {
      for (const run of tram.upcoming) {
        if (!run.tripId || !run.serviceDate) continue;
        const times = stopTimesForTrip(run.tripId);
        if (times.length === 0) continue;
        const anchorGtfs = (await gtfsStopIdsForStopNos([run.stopNo]))[0];
        const anchor = anchorGtfs
          ? times.find((entry) => entry.stopId === anchorGtfs)
          : undefined;
        const anchorIso = anchor
          ? gtfsLocalToUtcIso(run.serviceDate, anchor.time)
          : null;
        // No anchor ⇒ the sighting isn't on the trip we matched, so there's nothing honest to shift by.
        if (!anchorIso) continue;
        const offsetMs = Date.parse(run.at) - Date.parse(anchorIso);
        for (const entry of times) {
          const iso = gtfsLocalToUtcIso(run.serviceDate, entry.time);
          if (!iso) continue;
          const stopNo = stopNoByGtfs.get(entry.stopId);
          if (stopNo == null) continue;
          calls.set(stopNo, [
            ...(calls.get(stopNo) ?? []),
            {
              vehicleNo: tram.vehicleNo,
              routeNo: run.headBoardRouteNo || run.routeNo,
              destination: run.destination,
              predicted: new Date(Date.parse(iso) + offsetMs).toISOString(),
              tripId: run.tripId,
              isLowFloor: tram.lowFloor,
              airConditioned: tram.airConditioned,
              source: "upcoming",
            },
          ]);
        }
      }
    }
    for (const list of calls.values())
      list.sort((a, b) => a.predicted.localeCompare(b.predicted));
    putPlanCalls(calls, Date.now());

    for (const tram of trams.values())
      if (tram.headBoardRouteNo)
        sightedHeadboards.set(String(tram.vehicleNo), {
          headboard: tram.headBoardRouteNo,
          routeNo: tram.routeNo,
          destination: tram.destination,
          routeId: tram.routeId,
          at: Date.now(),
        });

    // Which trams the vehicle-positions merge had to correct. Read here rather than pushed, so the sweep
    // stays the one thing that builds a sighting.
    for (const tram of trams.values())
      tram.feedTripReplaced = tripWasReplaced(String(tram.vehicleNo));

    // Re-write the positions now the SHAPES are known.
    //
    // advanceTram ran before the trip assignment, where `shapeId` is still null — so its positions came
    // off the chord between the two stops even for a tram whose line we were about to identify, and the
    // marker only snapped onto the track at the next position refresh, 15-30s later. This repeats the
    // copy (not the clock: the track's progress is untouched, so nothing moves) with the shape in hand,
    // which is what lets the FIRST response of a sweep already draw along the line.
    for (const tram of trams.values()) {
      const track = tracks.get(tram.vehicleNo);
      if (track) {
        writePosition(tram, track, points);
        // The sweep's own positions belong in the trail too, not just the recompute's: a fix taken during
        // a cycle has to have something to be compared against.
        recordTrail(tram, Date.now());
        continue;
      }
      // No track at all: a tram this sweep has only just sighted, whose position is therefore the stop
      // the board named it at. Snap that onto the line too, rather than leaving it beside the track for
      // the one cycle before it gets a track of its own.
      const at = points.get(tram.nextStopNo);
      const foot = at ? footOnShape(tram.shapeId, tram.nextStopNo, at) : null;
      if (foot) {
        tram.lat = foot.latitude;
        tram.lon = foot.longitude;
      }
    }

    // Seeded here so the very first response carries it; refreshTramPositions keeps it current after.
    for (const tram of trams.values())
      tram.awaitingRun = awaitingRunStart(tram.estimates, tram.predicted, now);

    // A TRIP THAT HAS NOT STARTED IS NOT THE TRIP THIS TRAM IS ON.
    //
    // TramTracker's per-tram plan looks forward, and near the end of a run it switches to the NEXT one
    // before the tram has finished the current one. The matcher then does its job correctly on what it
    // was given and returns that next run's trip — a perfect fit, delta 0.0 — while the tram's own
    // estimates and position still describe the run it is completing. Everything keyed off `tripId`
    // then points at the wrong service: the Services list stamps this tram onto a row for a departure
    // that has not happened, so one tram appears as the live vehicle on a future scheduled trip while
    // its actual run is listed separately. Tram 3016 on route 109 read that way at 01:18 — drawn
    // inbound to Port Melbourne, due at Beacon Cove 01:29, and matched to the 01:44 Box Hill departure.
    //
    // A tram at a LAYOVER, or one AWAITING its run, is the legitimate form of the same state: it is
    // parked at the origin and its next run is the only run it has, which is what those flags are for
    // and what the map and panel already act on. So the guard is only about the case they exclude — a
    // tram still working through an earlier run.
    //
    // The shape is kept, as it is for a match with no scheduled trip at all: the pattern is right, only
    // the claim about WHICH service is dropped. The run then reads as unscheduled, which is the honest
    // answer — we know the tram is running and cannot say what.
    const claiming = [...trams.values()].filter(
      (tram) => tram.tripId && !tram.atLayover && !tram.awaitingRun,
    );
    if (claiming.length > 0) {
      let dropped = 0;
      for (const tram of claiming) {
        if (!tripStartsAfter(tram.tripId!, now, UNSTARTED_TRIP_SLACK_MS))
          continue;
        tram.tripId = null;
        // Out of the feed rewrite too, or the vehicle-positions pass would put the same future trip on
        // the tram's GTFS-R entry and the client would read it back from there.
        tripAssignments.delete(String(tram.vehicleNo));
        dropped++;
      }
      if (dropped > 0) cycleStats.unstartedTrips = dropped;
    }

    // A tram we placed this cycle needs no stand-in, whatever an earlier cycle recorded.
    for (const tram of trams.values())
      unplacedRuns.delete(String(tram.vehicleNo));
    // A claim nobody has re-confirmed in UNPLACED_MAX_AGE_MS is dropped whether or not we managed to ask
    // again. Deleting on a successful empty answer (see capturePlan) covers the ordinary case; this
    // covers the tram whose call keeps failing, which would otherwise carry its last claim for as long
    // as the process ran — the same fault in a slower form.
    const cutoff = Date.now() - UNPLACED_MAX_AGE_MS;
    for (const [key, entry] of unplacedRuns)
      if (Date.parse(entry.seenAt) < cutoff) unplacedRuns.delete(key);
    for (const entry of unplacedRuns.values())
      entry.routeId = routeIdByNumber.get(entry.routeNo) ?? null;

    const sweep: TramSweep = {
      trams: [...trams.values()].sort((a, b) => a.vehicleNo - b.vehicleNo),
      unplaced: [...unplacedRuns.values()].sort(
        (a, b) => a.vehicleNo - b.vehicleNo,
      ),
      stopsPolled: stops.length,
      stopsFailed,
      sweptAt: new Date().toISOString(),
      // The sweep advanced every tram itself, just above — so its positions ARE current as of now, and
      // saying so keeps the field populated. Without it a fresh sweep served a null `positionsAt` until
      // the refresh throttle next came round, up to POSITION_REFRESH_MS later, and the client's own
      // cadence keys off that field.
      positionsAt: new Date().toISOString(),
      // Trams the boards named EARLIER but not this sweep — their last known identity, so a client keeps
      // rendering what TramTracker last said instead of falling back to a shape-derived guess. Identity
      // only: no position, so nothing draws a marker for a tram we can no longer place.
      remembered: [...sightedHeadboards]
        .filter(([vehicleNo]) => !trams.has(Number(vehicleNo)))
        .map(([vehicleNo, entry]) => ({
          vehicleNo: Number(vehicleNo),
          routeNo: entry.routeNo,
          headBoardRouteNo: entry.headboard,
          destination: entry.destination,
          routeId: entry.routeId,
          sightedAt: new Date(entry.at).toISOString(),
        })),
      durationMs: Date.now() - started,
    };
    mark("publish");
    // TTL measured from when the cycle STARTED, not from now. Keyed off completion the period was
    // SWEEP_TTL_MS *plus* however long the cycle took — measured 37-40s against a 30s TTL — so the beat
    // drifted with upstream latency instead of being a beat. Clamped by MIN_SWEEP_GAP_MS for an overrun,
    // and memory-cache rejects a non-positive timeout outright.
    sweepCache.put(
      SWEEP_KEY,
      sweep,
      Math.max(SWEEP_TTL_MS - (Date.now() - started), MIN_SWEEP_GAP_MS),
    );
    cycle.lastSweep = sweep;
    // The sweep has just written every position, so this IS a recompute: stamp it and restart the clock
    // from here rather than leaving the previous timer to fire moments later.
    recompute.positionsComputedAt = Date.now();
    scheduleRecompute();
    console.info(
      getTimestamp(),
      `tram sweep: ${sweep.trams.length} trams from ${stops.length} stops (${stopsFailed} failed) + ` +
        `${planTargets.length} runs (${planned} captured, ${needPlan.length} needed one), ` +
        (cycleStats.unstartedTrips > 0
          ? `${cycleStats.unstartedTrips} matched to a trip that hadn't started, `
          : "") +
        `${cycleStats.driftApplied.length} re-timed from a reported position` +
        (cycleStats.driftApplied.length
          ? ` (median ${Math.round(
              [...cycleStats.driftApplied].sort((a, b) => a - b)[
                Math.floor(cycleStats.driftApplied.length / 2)
              ] / 1000,
            )}s)`
          : "") +
        (cycleStats.driftDisputed
          ? `, ${cycleStats.driftDisputed} estimate(s) disputed`
          : "") +
        ` [skipped ${Object.entries(cycleStats.driftSkipped)
          .filter(([, count]) => count > 0)
          .map(([reason, count]) => `${reason} ${count}`)
          .join(", ")}]` +
        ` in ${sweep.durationMs}ms` +
        // Upstream halves marked (io) — everything else held the loop.
        ` [${Object.entries(phases)
          .map(
            ([name, ms]) =>
              `${name} ${ms}ms${name === "boards" || name === "plans" ? " io" : ""}`,
          )
          .join(", ")}]`,
    );
    return sweep;
  })().finally(() => {
    cycle.pending = null;
  });

  cycle.pending = run;
  return run;
}
