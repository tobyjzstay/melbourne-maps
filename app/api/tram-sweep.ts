import { registerCache } from "@/app/api/memory-report";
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

// ONE sweep per server process. Turbopack loads this module separately for the poller (instrumentation.ts)
// and the route handlers, and with module-level state they ran as two engines, each feeding half the app
// (the routes served boards 197-364 s old). So every piece of mutable state is pinned per process (see
// processShared). Bump the version when the shape of anything stored changes: a copy evaluated after an
// edit adopts the objects already pinned.
const NAMESPACE = "tram-sweep:v1";
/** Not memory-cache's default instance, which is per module copy. */
const sweepCache = processShared(
  NAMESPACE,
  "cache",
  () => new cache.Cache<string, unknown>(),
);

// A live picture of every tram running, built without GTFS-R, from two passes:
//
//   BOARDS — the curated stop list (TRAM_SWEEP_STOPS). The only source of a tram's destination (which is
//     what splits its sightings into runs) and its low-floor/air-con flags, and the only way to place a tram
//     the per-tram endpoint won't describe: every City Circle tram, and ~8 others a cycle.
//   RUNS — every number in the fleet roster (626), for each tram's own stops and times, which place it
//     between stops and find the trams no board mentions.
//
// Measured on a paired scan (15 Sep 2026, 372 trams): curated boards alone placed 98.9%, all 1658 stops
// 99.7%, the roster alone 98.1%, both 100%. The roster's calls buy a small margin, kept because those trams
// otherwise get nothing and the same pass keeps every plan fresh. The stop list is keyed to the network's
// structure (origins, crossovers, termini, the City Circle loop): a greedy minimal set decayed from 100% to
// 93% within ninety seconds. Measure any change with `pnpm compare:tram-stops`.

/** GetRouteSummaries omits the City Circle, whose trams were then only found where the loop shares a stop
 *  with another route. */
const UNLISTED_ROUTES = ["35"];

const CONCURRENCY = 8;

/** TRAM_SWEEP_FULL=1 reads boards at every stop (1270 extra calls for the last ~0.3%), as the in-app
 *  fidelity ceiling to measure the curated list against. Not a default. */
const FULL_SWEEP = process.env.TRAM_SWEEP_FULL === "1";

/** The enumeration the vehicle search validates ids against, so the roster doesn't depend on a tram being
 *  out today. */
const tramFleetNumbers = once((): number[] =>
  getFleetRoster()
    .filter((entry) => entry.routeType === RouteType.Tram)
    .map((entry) => Number(entry.id))
    .sort((a, b) => a - b),
);
const DIRECTORY_TTL_MS = 24 * 60 * 60 * 1000;
/** The sweep's beat, shared with the departures board (see BOARD_TTL_MS). A slow upstream can stretch a
 *  cycle past it, which stale-while-revalidate makes survivable. */
const SWEEP_TTL_MS = BOARD_TTL_MS;
/** The board pass is spread over this window (~8 calls a second) rather than fired as a 64/s burst, which
 *  the web controllers' firewall blocked a third of. Four fifths of the cycle, leaving the rest for the run
 *  calls and matching. */
const BOARD_SPREAD_MS = SWEEP_TTL_MS * 0.8;
/** Shortest gap between a cycle's end and the next start. The TTL runs from a cycle's start, so an
 *  overrunning cycle (the 626 roster calls took 7.5 s, 44.6 s and 66.9 s on different days) would
 *  otherwise restart at once and sweep continuously. */
const MIN_SWEEP_GAP_MS = 5_000;
const PARTIAL_DIRECTORY_TTL_MS = 5 * 60_000;
/** A failed cycle waits a beat, doubling per consecutive failure up to this. */
const MAX_FAILURE_BACKOFF_MS = 10 * 60_000;
/** Ranked trips each tram offers the fleet-wide assignment: enough to break collisions without a tram
 *  drifting onto a trip that barely fits. */
const MAX_TRIP_CANDIDATES = 3;
/** Door-to-door tram pace, used only to turn a board sighting into a leg position. 15 km/h is the middle of
 *  what the archive measured (13.9 AM peak, 17.4 interpeak), and it only has to divide one leg. */
const LEG_SPEED_MS = 15_000 / 3_600;

/** Trams a route+direction needs out before their silence about a stop counts as evidence that nothing
 *  runs there (see `servedNow` in matchTramTrip). */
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

type TramRouteDirection = {
  routeNo: string;
  stopNos: number[];
  up: boolean;
};

/** GTFS coordinates (see getTramDirectory for why not TramTracker's); `name` is TramTracker's, as its
 *  boards say it. */
type TramStopPoint = { lat: number; lon: number; name: string };

type TramDirectory = {
  directions: TramRouteDirection[];
  points: Map<number, TramStopPoint>;
};

/** Like pool, but call i starts at i × windowMs / items.length, so requests leave evenly instead of in a
 *  burst. */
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

/** Every route-direction's stops in order: 23 GetRouteStopsByRoute calls return both directions with
 *  StopSequence. Cached for a day; includes UNLISTED_ROUTES. */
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
  let failedRoutes = 0;
  const perRoute = await pool(routeNos, CONCURRENCY, async (routeNo) => {
    try {
      return await ttGetRouteStopsByRoute(routeNo);
    } catch (error) {
      failedRoutes++;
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
  // GTFS coordinates, not TramTracker's: its tail is bad (63 stops over 50 m out, and StopNos 4350, 4250
  // and 2299 have lost the latitude's minus sign), and GTFS is where the map draws its stop markers.
  // TramTracker's own is the fallback for the 20 StopNos with no bridge entry.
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
  // A directory missing routes is retried soon rather than kept for the day.
  sweepCache.put(
    DIRECTORY_KEY,
    directory,
    failedRoutes ? PARTIAL_DIRECTORY_TTL_MS : DIRECTORY_TTL_MS,
  );
  return directory;
}

/** The route a board row says the tram is running: HeadBoardRouteNo ("72a"), what the tram displays, over
 *  RouteNo, which lags a mid-shift change. An unresolvable number gives no route, so the tram isn't drawn
 *  rather than drawn wrong. */
export function sweepRouteNo(row: {
  HeadBoardRouteNo: string;
  RouteNo: string;
}): string {
  return (
    String(row.HeadBoardRouteNo ?? "").replace(/\D.*$/, "") ||
    String(row.RouteNo ?? "")
  );
}

/** Which way each stop faces and which way an approaching tram points. Shared with the archive replay
 *  (app/api/history-sweep.ts) so both read a board's direction the same way. */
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

  const orderByDirection = new Map<string, number[]>(
    directions.map((direction) => [
      `${direction.routeNo}|${direction.up ? 1 : 0}`,
      direction.stopNos,
    ]),
  );
  // The heading of the leg into the stop the tram is approaching (at a run's first stop, the leg out). A
  // "has it passed the stop?" variant measured no better against real GPS bearings (p50 7°), so the simpler
  // rule stays.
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

// Per-tram tracking state, kept between sweeps: interpolation accumulates.
const tracks = processShared(
  NAMESPACE,
  "tracks",
  () => new Map<number, TramTrack>(),
);

/** Every stop TramTracker has predicted for a tram's current run, kept for the run's life: both endpoints
 *  drop a stop once the tram has passed it, which left a timeline with nothing behind the tram. Keyed by
 *  run (the assigned trip, else route/direction/capture), so a tram that changes service starts afresh. */
type RunEstimates = {
  /** True when the history began because the run changed under a tram we were watching, so its earliest
   *  stop is the run's start; false when first seen mid-run. Lets the pattern match anchor a run's start,
   *  not just its end. */
  fromRunStart: boolean;
  key: string;
  lastAt: number;
  /** The run's identity apart from `key`, which follows the assigned trip: the same runShape under a new
   *  key is the same journey, so the history carries across. */
  runShape: string;
  /** stop_id → the last time TramTracker gave for it, and whether that came from a board or the plan. */
  stops: Map<string, { estimated: string; fromBoard: boolean }>;
};
const runEstimates = processShared(
  NAMESPACE,
  "runEstimates",
  () => new Map<number, RunEstimates>(),
);

/** How long a tram's last run key is remembered — far longer than its estimates (TRACK_TTL_MS), because a
 *  tram quiet at a terminus between runs was otherwise treated as new and its next run went unscored (tram
 *  6093). An hour covers any turnaround without carrying the morning into the evening. */
const RUN_KEY_MEMORY_MS = 60 * 60_000;

/** TramTracker often doesn't predict a run's very first call, so the earliest stop may sit this far in and
 *  still be the run's start. */
const RUN_START_SLACK_STOPS = 2;
const lastRunKeys = processShared(
  NAMESPACE,
  "lastRunKeys",
  () => new Map<number, { at: number; key: string }>(),
);

/** Advances one tram's interpolated position to `now` from the last sweep's plan. Pure motion: re-timing
 *  needs a fresh sighting, so it only happens inside a sweep. */
function advanceTram(
  tram: TramSighting,
  track: TramTrack,
  points: Map<number, TramStopPoint>,
  now: number,
): void {
  // The leg comes from the plan's own times, not from the stop the sweep sampled: boards cover a subset of
  // stops, so that stop can be several beyond the real one (6059 was drawn past Flagstaff while approaching
  // Docklands Stadium).
  const leg = currentLeg(track.plan, track.offsetMs, now);
  if (!leg) return; // plan exhausted; refreshed on the next sweep by needPlan
  const nextEta = leg.next.eta + track.offsetMs;

  const target = leg.prev
    ? legProgress(leg.prev, leg.next, track.offsetMs, now)
    : 0; // no stop behind yet: the tram is AT the next one, not between two
  if (leg.next.stopNo === track.nextStopNo) {
    // Monotonic within a leg: a revised ETA can pull the timeline back, and drawing a tram reversing is
    // worse than holding it still.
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
  // A heading that opposes ours condemns the entry outright (the route 30 case); absent, the test is
  // skipped.
  if (
    fix.bearing != null &&
    tram.bearing != null &&
    bearingDiff(fix.bearing, tram.bearing) > VEHICLES.reversedBearingDegrees
  ) {
    cycleStats.driftSkipped.wrongLeg++;
    return null;
  }
  // Compared against what we PUBLISHED at the fix's instant, not where we are now, which would mostly
  // measure the feed's lag (median 27 s). From the trail, because a captured plan holds only the stops
  // ahead.
  const past = trailAt(tram.vehicleNo, fix.at);
  if (!past) {
    cycleStats.driftSkipped.noTrail++;
    return null;
  }
  // Along-track, so a fix a few metres beside the track doesn't read as early or late.
  const { along: residual, across: sideways } = alongAcross(past, fix);
  // That far to the side, the fix is describing another street.
  if (sideways > MAX_FIX_OFFSET_METRES) {
    cycleStats.driftSkipped.sideways++;
    return null;
  }
  return { age, residual };
}

/** Re-times the plan from a reported position. A small disagreement is drift, converted through the leg's
 *  pace (positionDrift); a large one goes to nextDispute, which after two in a row has the map draw the
 *  reported position instead. No measurement at all clears a dispute. */
function applyPositionDrift(
  tram: TramSighting,
  track: TramTrack,
  points: Map<number, TramStopPoint>,
  now: number,
): void {
  const measured = measureResidual(tram, track, now);
  // Trusted only when every measureResidual gate passed and the two agree to within two stops: a residual
  // past DRIFT_MAX_METRES is a dispute, not corroboration (see TramSighting.fixTrusted).
  tram.fixTrusted =
    !!measured && Math.abs(measured.residual) <= DRIFT_MAX_METRES;
  const dispute = nextDispute(measured?.residual ?? null, track.disputeStrikes);
  track.disputeStrikes = dispute.strikes;
  track.disputed = dispute.disputed;
  if (dispute.disputed) cycleStats.driftDisputed++;
  if (!measured) return;

  const from = track.prevStopNo != null ? points.get(track.prevStopNo) : null;
  const to = points.get(track.nextStopNo);
  if (!from || !to) return;
  const leg = currentLeg(track.plan, track.offsetMs, now);
  if (!leg?.prev) return;
  const legMs =
    motionMs(leg.next, track.offsetMs) - motionMs(leg.prev, track.offsetMs);
  const correction = positionDrift(
    measured.residual,
    haversine(from, to),
    legMs,
    driftGain(measured.age, VEHICLES.staleSeconds) * DRIFT_GAIN_SCALE,
  );
  if (correction == null) {
    cycleStats.driftSkipped.tooBig++;
    return;
  }
  track.offsetMs += correction;
  cycleStats.driftApplied.push(correction);
}

/** Scales driftGain. TRAM_DRIFT_GAIN=0 switches the correction off without a deploy, leaving every gate and
 *  measurement in place. */
const DRIFT_GAIN_SCALE = Number(process.env.TRAM_DRIFT_GAIN ?? 1);
/** This cycle's corrections and why the rest were declined, for the log line — a feedback loop that
 *  silently does nothing is worse than none. Cleared each cycle. */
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
/** The last few positions we published per tram, so a fix is compared with what we said at its instant. */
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

export { MAX_FIX_OFFSET_METRES } from "@/app/lib/tram-progress";

/** A plan stop's motion clock, shifted by the run's drift (as legProgress reads it). */
const motionMs = (stop: PlanStop, offsetMs: number) =>
  (stop.motionEta ?? stop.eta) + offsetMs;

function writePosition(
  tram: TramSighting,
  track: TramTrack,
  points: Map<number, TramStopPoint>,
): void {
  // The leg's true next stop, not the sampled sighting.
  const from =
    track.prevStopNo != null ? points.get(track.prevStopNo) : undefined;
  const to = points.get(track.nextStopNo);
  tram.disputed = track.disputed || undefined;
  tram.nextStopNo = track.nextStopNo;
  tram.nextStopName = to?.name ?? "";
  tram.predicted =
    track.lastEta != null ? new Date(track.lastEta).toISOString() : null;
  // A leg far longer than adjacent stops' few hundred metres is a stale plan, a bad coordinate or a run
  // change; interpolating across it would draw the tram somewhere it has never been.
  const usable = !!from && !!to && haversine(from, to) <= MAX_LEG_METRES;
  tram.prevStopNo = usable ? track.prevStopNo : null;
  tram.prevStopName = usable ? (from?.name ?? "") : "";
  tram.progress = usable ? track.progress : 0;
  if (to) {
    // No leg, but the marker still belongs on the line: a stop's coordinate is its platform, 2-6 m off it,
    // and 72 of 127 trams were in this state. The bearing stays headingAt's, because a tangent is ambiguous
    // where a shape passes the same place twice (route 58's Peel St, the City Circle).
    const foot = footOnShape(tram.shapeId, track.nextStopNo, to);
    tram.lat = foot?.latitude ?? to.lat;
    tram.lon = foot?.longitude ?? to.lon;
  }
  if (usable && from && to) {
    // Along the line where it can explain the leg: the chord cuts corners (Haymarket, Royal Park, the
    // Bourke St hook), and the polyline's own tangent is then the exact bearing.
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
      // The shape can't explain this leg — its stops aren't consecutive on it, as for 6055 at Central Pier
      // starting its next run — so use the chord, snapped back onto the line since at progress 1 it lands
      // on the platform. The bearing stays the chord's.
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

/** Fleet number → its trip, assigned fleet-wide so the mapping is one-to-one; getTramTrackerRun reads it so
 *  a single tram's lookup agrees with the fleet. */
const tripAssignments = processShared(
  NAMESPACE,
  "tripAssignments",
  () => new Map<string, { shapeId: string | null; tripId: string }>(),
);

export function assignedTramTrip(
  vehicleNo: string,
): { shapeId: string | null; tripId: string } | null {
  return tripAssignments.get(vehicleNo) ?? null;
}

/** Fleet number → the last thing the boards showed it running, kept indefinitely: the last word beats
 *  guessing a variant off the GTFS shape (tram 6051 read "96d" in the panel and "96a" on the map). Served
 *  as TramSweep.remembered, so every surface reads the same value. */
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

/** A matched trip departing up to this far ahead is still the tram's run (it may reach its origin early);
 *  a plan that had moved on to the next run was 6-19 minutes out. */
const UNSTARTED_TRIP_SLACK_MS = 5 * 60_000;

/** Fleet number → what TramTracker last said about a tram it wouldn't place (an empty or stale run).
 *  Deleted as soon as the tram is placed. */

const unplacedRuns = processShared(
  NAMESPACE,
  "unplacedRuns",
  () => new Map<string, UnplacedTram>(),
);

/** Generous, since this guards against an upstream wobble — but a tram undescribed for half an hour
 *  shouldn't still be named. */
const UNPLACED_MAX_AGE_MS = 30 * 60_000;

/** Whether TramTracker is answering: did the last sweep place any trams? When it is, it speaks for ALL
 *  trams — a section closed for works shows none because none are running, while GTFS-R goes on publishing
 *  the timetable (route 58's northern end was drawn full of trams that weren't there). So the schedule pass
 *  declines trams while this is true. */
export function tramTrackerLive(): boolean {
  return (cycle.lastSweep?.trams.length ?? 0) > 0;
}

/** Everything the last sweep knows about a tram. It asks about every roster number each cycle, so this is
 *  a fresh per-tram answer at most SWEEP_TTL_MS old. */
export function sweptTram(vehicleNo: string): TramSighting | null {
  return (
    cycle.lastSweep?.trams.find(
      (candidate) => String(candidate.vehicleNo) === String(vehicleNo),
    ) ?? null
  );
}

/** The boards' headboard for a tram. getTramTrackerRun reads it because the run endpoint's own is
 *  unreliable (it said "69" for three 6a trams). */
export function sweptTramHeadboard(vehicleNo: string): string | null {
  return sightedHeadboards.get(vehicleNo)?.headboard ?? null;
}

// The tram's own stops for its current run, which make its previous stop knowable in a run that skips
// stops. Returns TramTracker's AtLayover too (see TramSighting.atLayover).
async function capturePlan(vehicleNo: number): Promise<{
  atLayover: boolean;
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  headBoardRouteNo: string;
  // The run's own account; the only one when no board named the tram.
  routeNo: string;
  specialEventMessage: string | null;
  stops: PlanStop[];
  up: boolean;
} | null> {
  try {
    const run = await ttGetNextPredictedArrivalTimeAtStopsForTramNo(vehicleNo);
    const stops: PlanStop[] = [];
    // Corrected to the right day (see sameDayAs): after midnight a plan comes back 24 h out, and the stop
    // boards use the raw plan time (tram 235's Batman Park call was published for the next day).
    const now = Date.now();
    for (const stop of run?.NextPredictedStopsDetails ?? []) {
      const eta = sameDayAs(
        parseDotNetDate(stop.PredictedArrivalDateTime),
        now,
      );
      if (typeof stop.StopNo === "number" && eta)
        stops.push({ stopNo: stop.StopNo, eta: Date.parse(eta) });
    }
    // The per-tram path's currency rule (runIsStale): the roster pass also asks stabled trams, whose answer
    // is their last or next shift (6080, 6046, 6015 and 6042 were drawn frozen hours after their runs).
    const stale = runIsStale(
      stops.map((stop) => stop.eta),
      Date.now(),
    );
    // Stale or empty (every City Circle tram, and G-class 7006 on route 59): keep the identity anyway, as
    // the only cheap answer for a tram no board names.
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
      // TramTracker answered and named nothing, so its previous claim no longer stands; otherwise
      // unplacedRuns only ever grew (257 claims published at 01:18, none still true). Reaching here means
      // the call succeeded — a failed call leaves the claim standing.
      unplacedRuns.delete(String(vehicleNo));
    }
    if (stale) return null;
    return stops.length
      ? {
          // De-quantised once, so the track's plan carries motion times (see dequantisePlan).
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
  /** The last completed sweep, served while the next runs, so no request waits on a sweep and positions
   *  keep moving meanwhile. */
  lastSweep: null as TramSweep | null,
  /** Consecutive cycles that threw; optional so an older copy's object still reads as 0. */
  failures: 0 as number | undefined,
}));

/** How often positions are recomputed, shared by every client polling in between. It's arithmetic only, so
 *  a longer interval would buy nothing but a staler marker. */
export const POSITION_REFRESH_MS = 15_000;
/** The floor for an off-beat recompute. A client asking slightly early by its own clock used to get the
 *  batch it already had and ask again seconds later (requests in pairs: 31 s, 5 s); now it gets a
 *  recompute. */
const MIN_RECOMPUTE_GAP_MS = 5_000;
const recompute = processShared(NAMESPACE, "recompute", () => ({
  positionsComputedAt: 0,
  /** When a REQUEST last asked for the sweep — the poller's own ticks deliberately don't count (see
   *  keepSwept). The recompute timer below stops rescheduling once nobody is watching, so an idle server
   *  does no interpolation work. */
  lastRequestAt: 0,
  timer: null as ReturnType<typeof setTimeout> | null,
}));
const RECOMPUTE_IDLE_MS = 2 * 60_000;

/** Interpolates on its own timer rather than on requests: a sweep's synchronous trip assignment blocks the
 *  thread, and a poll landing then got the batch it already had. Re-armed from the end of a sweep, which
 *  writes every position itself. */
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

/** Re-interpolates every tracked tram to now on the sweep being served, at most every POSITION_REFRESH_MS,
 *  so concurrent polls get identical positions. Advancing needs no upstream call (the plan says when each
 *  stop is due), so markers move between sweeps. Driven by reads, and the timer while anyone is reading, so
 *  an idle server does no work. `sweptAt` stays as when the boards were read; `positionsAt` records the
 *  extrapolation. */
export function refreshTramPositions(): void {
  if (!TRAMTRACKER_ENABLED) return;
  if (Date.now() - recompute.positionsComputedAt < MIN_RECOMPUTE_GAP_MS) return;
  // lastSweep, not the cache entry: they expire differently, and reading the cache froze every tram from
  // the entry's expiry until the next sweep landed.
  const sweep = cycle.lastSweep;
  const directory = sweepCache.get(DIRECTORY_KEY) as TramDirectory | null;
  if (!sweep || !directory) return;
  const now = Date.now();
  for (const tram of sweep.trams) {
    const track = tracks.get(tram.vehicleNo);
    if (track) advanceTram(tram, track, directory.points, now);
    // Recomputed here rather than at sweep time, so a waiting tram becomes a running one without the boards
    // being re-read (see awaitingRunStart).
    tram.awaitingRun = awaitingRunStart(tram.estimates, tram.predicted, now);
    recordTrail(tram, now);
  }
  sweep.positionsAt = new Date(now).toISOString();
  recompute.positionsComputedAt = now;
}

/** Keeps sweeping whether or not anyone is watching: on demand, the first visitor waited for a whole sweep
 *  (11.8 s cold, against 10 ms warm). Each tick goes through sweepEngine, because register() runs once and
 *  this loop would otherwise keep running boot-time code after an edit. */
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

/** A fresh object each time, since callers interpolate in place. `sweptAt` is now, so it reads as switched
 *  off rather than failed. */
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

/** The request path: marks someone as watching, which keeps the position recompute running, then serves
 *  keepSwept's answer. */
export async function sweepLiveTrams(): Promise<TramSweep> {
  // Returning here rather than at each call site is what makes "no TramTracker calls" checkable.
  if (!TRAMTRACKER_ENABLED) return emptySweep();
  recompute.lastRequestAt = Date.now();
  if (!recompute.timer) scheduleRecompute();
  return keepSwept();
}

/** The current sweep, starting the next if it's due, without counting as a request. The poller calls this;
 *  counting its ticks would keep the recompute timer running on an empty server. */
async function keepSwept(): Promise<TramSweep> {
  if (!TRAMTRACKER_ENABLED) return emptySweep();
  const hit = sweepCache.get(SWEEP_KEY) as TramSweep | null;
  if (hit) return hit;
  // Stale-while-revalidate: serve the previous sweep and run the next behind it, since waiting on ~1000
  // calls would freeze the positions, which move regardless.
  if (cycle.lastSweep) {
    if (!cycle.pending) void startSweep();
    return cycle.lastSweep;
  }
  if (cycle.pending) return cycle.pending;
  return startSweep();
}

/** The newest copy's cycle code, for the poller (see startSweepPolling). Assigned on every evaluation, so
 *  the latest copy wins. */
const sweepEngine = processShared(NAMESPACE, "engine", () => ({
  current: null as { keepSwept: () => Promise<TramSweep> } | null,
}));
sweepEngine.current = { keepSwept };

/** Repeats the outage log line at this interval rather than every sweep; entering and leaving are always
 *  logged. */
const UNAVAILABLE_LOG_EVERY_MS = 10 * 60_000;
const outage = processShared(NAMESPACE, "outage", () => ({
  since: null as number | null,
  loggedAt: 0,
}));

/** A sweep that read nothing because TramTracker is refusing us, with `remembered` still carrying what the
 *  boards last said. Cached like any other, so the endpoint serves it and the next cycle keeps the beat. */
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
  // Join a cycle in flight, so there's never more than one cycle of upstream calls outstanding.
  if (cycle.pending) return cycle.pending;

  const run = (async (): Promise<TramSweep> => {
    const started = Date.now();
    // Phase timings for the log line. The board and plan halves are awaits the event loop serves through;
    // the synchronous matching after them is the only part that stalls other requests (150-270 ms a sweep).
    let phaseAt = started;
    const phases: Record<string, number> = {};
    const mark = (name: string) => {
      const now = Date.now();
      phases[name] = now - phaseAt;
      phaseAt = now;
    };
    // Health check before the fan-out; otherwise every call went to the wire to be refused one at a time.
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

    const routeIdByNumber = getRouteIdByNumber(RouteType.Tram);
    const routeNoOf = sweepRouteNo;
    // Deduped, since the hand-maintained groups may overlap (see app/lib/tram-stops.ts).
    const stops = FULL_SWEEP
      ? [...points.keys()].sort((a, b) => a - b)
      : [...new Set(TRAM_SWEEP_STOPS)];
    let stopsFailed = 0;
    // Spread, not pooled (see BOARD_SPREAD_MS).
    const boards = await spread(stops, BOARD_SPREAD_MS, async (stopNo) => {
      try {
        return await ttGetNextPredictedRoutesCollection(stopNo);
      } catch {
        stopsFailed++;
        return [];
      }
    });

    // Published as soon as they're read, so a rider clicking a swept stop gets this reading without the
    // matching below ageing it.
    putSweptBoards(
      new Map(boards.map((rows, index) => [stops[index], rows ?? []])),
      Date.now(),
    );

    const trams = new Map<number, TramSighting>();
    // Every sighting, not just the soonest: the later ones are the tram's later runs.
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
            feedTripReplaced: false,
            atLayover: false,
            awaitingRun: false,
            runStartKnown: false,
            planKnown: false,
            sightings: 1,
          });
          continue;
        }
        existing.sightings++;
        // The soonest sighting pins where the tram is now.
        if (
          predicted &&
          (!existing.predicted || predicted < existing.predicted)
        ) {
          // Everything derived from the sighting moves together; leaving routeNo behind put a route-72 tram
          // on route 16.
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
    for (const [vehicleNo, entry] of runEstimates)
      if (now - entry.lastAt > TRACK_TTL_MS) runEstimates.delete(vehicleNo);
    for (const [vehicleNo, entry] of lastRunKeys)
      if (now - entry.at > RUN_KEY_MEMORY_MS) lastRunKeys.delete(vehicleNo);

    // Trams whose plan is stale: new, changed run, at a stop the plan doesn't hold, or run out. Every
    // roster number is captured anyway, so this only orders the captures — and records what makes a plan
    // stale, which the splice depends on.
    const inPlan = (track: TramTrack, stopNo: number) =>
      track.plan.some((stop) => stop.stopNo === stopNo);
    const needPlan = [...trams.values()].filter((tram) => {
      const track = tracks.get(tram.vehicleNo);
      // The headboard trigger captures only ~6% of the new route, since TramTracker flips the board early,
      // but it forces a re-sync at the boundary: without it, fleet capture completeness fell from ~80% to
      // 47%.
      return (
        !track ||
        track.routeNo !== tram.routeNo ||
        track.up !== tram.up ||
        !inPlan(track, tram.nextStopNo) ||
        !currentLeg(track.plan, track.offsetMs, now)
      );
    });
    // Every roster number, every cycle: the only way to reach trams no board mentions, and it keeps every
    // plan fresh. needPlan first, so a slow cycle refreshes the stale plans before the rest.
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
    // Empty runs capture as null, so this counts trams TramTracker described.
    const planned = captured.filter(Boolean).length;
    captured.forEach((capture, index) => {
      const vehicleNo = planTargets[index];
      if (!capture) return;
      // A tram only the run endpoint knows: no board fields, and `sightings: 0` marks it as never seen on a
      // board.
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
      // A mid-run recapture is a strictly shorter tail, so it splices into the old plan where the two
      // overlap rather than discarding what we were told; a different run, or no overlap, replaces
      // outright. The run's own direction beats the boards', which attribute a stop's direction to whoever
      // is due there and go wrong at terminus loops (tram 6001 on route 86 lost two of its three plan stops
      // that way).
      tram.up = capture.up;
      tram.bearing = headingAt(tram.routeNo, capture.up, tram.nextStopNo);
      const sameRun =
        existing &&
        existing.routeNo === tram.routeNo &&
        existing.up === (tram.up ?? false);
      // Join on the first stop the plans share, not the fresh plan's first: a re-plan often starts at a
      // stop the old plan never listed, which turned a 14-stop plan into a 6-stop one.
      const freshStops = new Set(fresh.map((stop) => stop.stopNo));
      // A plan beginning behind where the tram had got to is the next lap, not this run continuing. On a
      // loop pattern (route 30's) every next-lap stop is in the current plan, and splicing there stitched
      // two laps together (tram 6077), which broke the matcher's stop order.
      const atIdx = existing
        ? existing.plan.findIndex((stop) => stop.stopNo === existing.nextStopNo)
        : -1;
      const firstFreshIdx = existing
        ? existing.plan.findIndex((stop) => stop.stopNo === fresh[0].stopNo)
        : -1;
      // Only when the fresh plan's first stop is in the old one; a mid-run re-plan still joins on the first
      // shared stop.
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
        prevStopNo: continued ? existing!.prevStopNo : null,
        nextStopNo: continued ? existing!.nextStopNo : plan[0].stopNo,
        progress: continued ? existing!.progress : 0,
        lastAt: now,
        lastEta: continued ? existing!.lastEta : plan[0].eta,
        legsSeen: continued ? existing!.legsSeen : 0,
        // A fresh plan has nothing to condemn yet, and a re-plan is the likeliest cure for a dispute.
        disputeStrikes: continued ? existing!.disputeStrikes : 0,
        disputed: continued ? existing!.disputed : false,
        // Cleared by advanceTram once the tram leaves its first stop.
        atLayover: capture.atLayover,
      });
    });

    // ── A BOARD SIGHTING IS A LEG, NOT A STOP ─────────────────────────────────
    // A tram with only a board sighting (no plan; the ashx controllers have no per-tram run) would sit on
    // its stop at progress 0 until the next sweep. But the sighting names the stop and when, and the route
    // chain names the stop before it, so the leg is known and the progress is arithmetic: the leg's length
    // at the fleet's pace against the time still to go. Expressed as a two-stop plan, so the same
    // interpolation, drift correction and refresh apply.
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
      // Walked back from the sighting, not one leg: the board's stop is the next SWEPT one, up to seven
      // stops past the tram's real next stop, so a two-stop plan put 68 of 359 trams on a leg they hadn't
      // reached.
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
        // Once the walk reaches a time already past, the leg the clock wants is inside the plan; one more
        // stop for slack.
        if (eta - accrued < now) break;
      }
      // ...and forward past the sighting, so the clock has a leg ahead between sweeps instead of freezing
      // at the sighted stop. Every stop here is arithmetic, and the next sighting replaces the lot.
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

      // Re-time from this sweep's sighting: the gap between the board's time at a stop and the plan's own
      // prediction there is the run's drift, applied to every remaining leg.
      const observed = tram.predicted ? Date.parse(tram.predicted) : null;
      if (observed != null) {
        const drift = planOffset(track.plan, tram.nextStopNo, observed);
        if (drift != null) track.offsetMs = drift;
      }

      // ...then from the reported position, where trusted: a second, independent measure of the same drift.
      applyPositionDrift(tram, track, points, now);

      advanceTram(tram, track, points, now);
    }

    mark("splice");

    // ── One trip per tram ─────────────────────────────────────────────────────
    // Matched alone, 16 trips were each claimed by two trams. So every tram offers its ranked candidates,
    // the closest fit anywhere in the fleet settles first, and a tram whose best trip has gone takes its
    // next.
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
      tier: "today" | "catalogue";
      tripId: string;
      vehicleNo: number;
    }[] = [];
    // First, every tram's stop list: which parts of a route are running is a fleet question (see servedNow
    // in matchTramTrip).
    const listed: {
      planStops: { estimated: string; stopId: string }[];
      tram: TramSighting;
      ttStops: { estimated: string; stopId: string }[];
    }[] = [];
    for (const tram of trams.values()) {
      const track = tracks.get(tram.vehicleNo);
      // Before the plan gate drops trams without one: whether TramTracker described the run (a synthesised
      // plan didn't) tells the client whether its estimates are a pattern or just times.
      tram.planKnown = !track?.synthetic && (track?.plan.length ?? 0) > 0;
      if (!track || track.plan.length < 3) continue;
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
      // Reported, not acted on: it says how much the score is worth, since a run seen from its start is
      // scored on its whole stop list.
      const history = runEstimates.get(tram.vehicleNo);
      // fromRunStart must also be earned by holding a stop the tram has passed: stops get dropped and a
      // late history holds only what's ahead, and an unsupported claim hid the run so far (tram 6001 showed
      // one stop of a whole route 86).
      const passed = [...(history?.stops ?? [])].some(
        ([, entry]) => Date.parse(entry.estimated) < now,
      );
      tram.runStartKnown = !!history?.fromRunStart && passed;
      // Matched on every stop TramTracker has named for the run, not just the plan's stops ahead: the score
      // penalises a variant's missing stops, so plan-only matching gave route 58 trams a pattern starting
      // several stops ahead of them.
      const known = new Map<string, string>();
      for (const [stopId, entry] of history?.stops ?? [])
        known.set(stopId, entry.estimated);
      for (const stop of planStops) known.set(stop.stopId, stop.estimated);
      const ttStops = [...known]
        .map(([stopId, estimated]) => ({ stopId, estimated }))
        .sort((a, b) => a.estimated.localeCompare(b.estimated));
      listed.push({ tram, ttStops, planStops });
    }

    // Every stop each route+direction's trams are predicted at; one missing is a stop no tram is going to
    // (route 58's West Coburg end under the works). Thinly run legs are left out (see MIN_LEG_TRAMS).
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
      // Falls back to the plan alone when the fuller list matches nothing, since one stray history stop
      // would otherwise cost the tram its trip.
      const match =
        matchTramTrip(tram.routeId, tram.up ?? false, ttStops, { servedNow }) ??
        matchTramTrip(tram.routeId, tram.up ?? false, planStops, { servedNow });
      if (!match) continue;
      // The gap between its best and second-best fit; near zero means two trips fitted almost equally.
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
      // An infinite delta is the representative-trip fallback: the pattern is right but its times aren't
      // this run's (tram 2072 showed a 05:47 morning run at 22:01). So the shape is kept and the trip
      // dropped; the client then draws the pattern untimed, and tripAssignments doesn't put it on the
      // vehicle feed.
      const fits = Number.isFinite(at.deltaMs);
      // Shape and trip must describe the same variant (see coherentShapeForTrip); without a trip the scored
      // shape stands.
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
    // Every City Circle tram's run comes back empty, so the pattern match has nothing. Those trams are
    // resolved the way the departures board does it: the stop a tram is heading for and the minute it's due
    // identify the service. A weaker fallback through the same settlement (one trip per tram), and ranked,
    // because with one candidate each, 2 of 5 City Circle trams lost theirs to a closer fit.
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
    // Each tram's sightings are split into runs (see splitSightingsIntoRuns).
    const upcomingOffers: {
      match: NonNullable<ReturnType<typeof matchTramServiceTrip>>;
      run: TramService;
    }[] = [];
    // Every tram, not just the board-sighted ones: a tram found only through its own run (6002 on route 86)
    // still has a plan to build estimates and a match from.
    for (const tram of trams.values()) {
      const vehicleNo = tram.vehicleNo;
      const sightings = allSightings.get(vehicleNo) ?? [];
      // Bridged up front: the run boundaries need every sighting's position on the trip.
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
      // `currentRun` is every board that named the tram for the run it is on now.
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
      const seenStops = new Set<string>();
      const currentStops = await gtfsStopIdsForStopNos(
        currentRunSightings.map((sighting) => sighting.stopNo),
      );
      const track = tracks.get(vehicleNo);
      const runKey =
        tram.tripId ??
        `${tram.routeNo}|${tram.up ?? "?"}|${track?.planCapturedAt ?? ""}`;
      // The run's identity regardless of trip: the fleet-wide settlement can flip a tram between two
      // near-equal trips (routinely on the City Circle), and treating that as a new run threw its history
      // away (tram 983 went from 23 stops to 13).
      const runShape = `${tram.routeNo}|${tram.up ?? "?"}|${track?.planCapturedAt ?? ""}`;
      let history = runEstimates.get(vehicleNo);
      if (history && history.key !== runKey && history.runShape === runShape)
        history.key = runKey;
      if (!history || history.key !== runKey) {
        history = {
          key: runKey,
          runShape,
          // The estimates start at the run's beginning if we watched the previous run end, the tram is at a
          // layover, or we remember it on a different run (see lastRunKeys).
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

      // The plan first, re-timed to this sweep's sighting (a layover tram's departure keeps moving while
      // its captured plan doesn't; tram 131's ran ten minutes early), then boards overwrite with the
      // fresher word. Stops no variant of this route+direction serves are kept out of the history entirely
      // — the turnback twin records, see tramRouteStops — so the match, timeline and map all see one stop.
      // Tram 5021 listed Brunswick Rd twice, and lost its match, for want of this.
      const served = tram.routeId
        ? tramRouteStops(tram.routeId, tram.up == null ? null : tram.up ? 1 : 0)
        : null;
      const onThisRun = (stopId: string) =>
        !served || served.size === 0 || served.has(stopId);
      // A synthesised plan only places the tram along a leg; its times must not be published as
      // TramTracker's predictions.
      if (track && !track.synthetic) {
        const planStops = await gtfsStopIdsForStopNos(
          track.plan.map((stop) => stop.stopNo),
        );
        // Only the part of the plan that's still this run: on an out-and-back route the next run's entries
        // would overwrite this one's (see runPlanEnd, tram 2116).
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
      // Each later run is resolved to a real trip so clicking it opens a timetable: offered here, settled
      // below. Done before the estimates, which need to know where the next run starts.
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

      // ...and now CHECK that claim against the assigned trip's stop order rather than infer it: run-key
      // memory is wrong whenever a tram goes quiet and returns mid-run (tram 6023 claimed it with its
      // earliest stop 15th of 38; 14 of 131 claims were wrong). Two stops of slack, as TramTracker doesn't
      // always predict a run's first call.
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
    // Matched alone, two runs could resolve to one trip (tram 5002's next run landed on the trip tram 2130
    // was running). Same settlement as the current runs, with current assignments seeded as taken since
    // they rest on stronger evidence. A run that loses its trip stays unclickable rather than pointing at
    // another tram's.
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

    // The plan store is keyed by StopNo, but a trip's stops are GTFS ids.
    const stopNoByGtfs = new Map<string, number>();
    for (const [stopNo, gtfsId] of Object.entries(TRAM_STOP_MAP))
      if (gtfsId && !stopNoByGtfs.has(gtfsId))
        stopNoByGtfs.set(gtfsId, Number(stopNo));

    mark("match");

    // ── The fleet's plans, inverted by stop ───────────────────────────────────
    // Stop → trams due there, answering the stop-board question for the 1200-odd stops the sweep never
    // polls (see tram-boards.ts). Built after the re-timing and the trip settlement, so every call carries
    // this sweep's drift and the assigned trip — which says whether a call terminates (tram 235's 12a read
    // as a departure at its own last stop without it).
    const calls = new Map<number, PlanCall[]>();
    for (const [vehicleNo, track] of tracks) {
      const tram = trams.get(vehicleNo);
      if (!tram) continue;
      for (const stop of track.plan) {
        // Raw, not re-timed: offsetMs is a motion correction, while a board reports what TramTracker
        // predicted, and a rider comparing ours with the real one should see the same minute (re-timing
        // shifted rows by p50 12 s).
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
    // A plan covers only the run the tram is on, so reproduction of a real board fell from ~92% within 10
    // minutes to 36% past 30. A later run's matched trip, anchored at the one stop TramTracker predicted,
    // fills that in — labelled "upcoming": the vehicle and anchor are observed, the rest is the timetable.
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
        // No anchor means the sighting isn't on the matched trip, so there's nothing honest to shift by.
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

    for (const tram of trams.values())
      tram.feedTripReplaced = tripWasReplaced(String(tram.vehicleNo));

    // Positions rewritten now the shapes are known: advanceTram ran before the trip assignment, so it drew
    // along the chord until the next refresh. Only the copy repeats, not the clock, so nothing moves.
    for (const tram of trams.values()) {
      const track = tracks.get(tram.vehicleNo);
      if (track) {
        writePosition(tram, track, points);
        // The sweep's own positions go in the trail too, so a fix taken mid-cycle has something to compare
        // against.
        recordTrail(tram, Date.now());
        continue;
      }
      // No track yet: the tram is at the stop the board named, so snap that onto the line too.
      const at = points.get(tram.nextStopNo);
      const foot = at ? footOnShape(tram.shapeId, tram.nextStopNo, at) : null;
      if (foot) {
        tram.lat = foot.latitude;
        tram.lon = foot.longitude;
      }
    }

    for (const tram of trams.values())
      tram.awaitingRun = awaitingRunStart(tram.estimates, tram.predicted, now);

    // A TRIP THAT HAS NOT STARTED IS NOT THE TRIP THIS TRAM IS ON. Near the end of a run TramTracker's plan
    // switches to the next one, and the matcher fits that next trip perfectly while the tram is still
    // finishing the current one — tram 3016, inbound to Port Melbourne at 01:18, was matched to the 01:44
    // Box Hill departure. Trams at a layover or awaiting their run are exempt: their next run is the only
    // one they have. The shape is kept, so the run reads as unscheduled.
    const claiming = [...trams.values()].filter(
      (tram) => tram.tripId && !tram.atLayover && !tram.awaitingRun,
    );
    if (claiming.length > 0) {
      let dropped = 0;
      for (const tram of claiming) {
        if (!tripStartsAfter(tram.tripId!, now, UNSTARTED_TRIP_SLACK_MS))
          continue;
        tram.tripId = null;
        // And out of the feed rewrite, or the GTFS-R entry would carry the future trip back to the client.
        tripAssignments.delete(String(tram.vehicleNo));
        dropped++;
      }
      if (dropped > 0) cycleStats.unstartedTrips = dropped;
    }

    for (const tram of trams.values())
      unplacedRuns.delete(String(tram.vehicleNo));
    // Dropped after UNPLACED_MAX_AGE_MS without re-confirmation, so a tram whose call keeps failing can't
    // carry its last claim for the life of the process.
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
      // The sweep advanced every tram just above, so positions are current now — and the client's cadence
      // keys off this field.
      positionsAt: new Date().toISOString(),
      // Trams the boards named earlier but not this sweep: identity only, so nothing draws a tram we can no
      // longer place.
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
    // TTL from the cycle's start, so the beat doesn't drift with upstream latency; clamped by
    // MIN_SWEEP_GAP_MS for an overrun (memory-cache rejects a non-positive timeout).
    sweepCache.put(
      SWEEP_KEY,
      sweep,
      Math.max(SWEEP_TTL_MS - (Date.now() - started), MIN_SWEEP_GAP_MS),
    );
    cycle.lastSweep = sweep;
    cycle.failures = 0;
    // The sweep just wrote every position, so this is a recompute: restart the clock from here.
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
  })()
    .catch(sweepFailed)
    .finally(() => {
      cycle.pending = null;
    });

  cycle.pending = run;
  return run;
}

/** A cycle that threw: serve the last sweep (or none) until a backoff passes, rather than letting every poll
 *  start another ~1000-call cycle. */
function sweepFailed(error: unknown): TramSweep {
  const failures = (cycle.failures ?? 0) + 1;
  cycle.failures = failures;
  const backoff = Math.min(
    SWEEP_TTL_MS * 2 ** (failures - 1),
    MAX_FAILURE_BACKOFF_MS,
  );
  console.error(
    getTimestamp(),
    `tram sweep: failed (${failures} in a row), next try in ${Math.round(backoff / 1000)}s —`,
    (error as Error)?.message ?? error,
  );
  const sweep = cycle.lastSweep ?? emptySweep();
  sweepCache.put(SWEEP_KEY, sweep, backoff);
  return sweep;
}

// Sizes for /api/debug/memory.
registerCache("tram-sweep", sweepCache);
