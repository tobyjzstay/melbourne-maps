import { bearing as bearingBetween } from "@/app/lib/geo";
import {
  advanceProgress,
  currentLeg,
  ETA_PADDING_MS,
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
import { getTimestamp } from "@/app/lib/timestamp";
import cache from "memory-cache";
import { RouteType } from "@/types/gtfs";
import { TramService, TramSighting, TramSweep } from "@/types/tram-sweep";
import { gtfsLocalToUtcIso } from "@/app/lib/gtfs";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stop-map";
import { TRAM_SWEEP_STOPS } from "@/app/lib/tram-sweep-stops";
import {
  getRouteIdByNumber,
  getStopCoords,
  matchTramServiceTrip,
  matchTramServiceTrips,
  matchTramTrip,
  stopOrderForTrip,
  stopTimesForTrip,
} from "./util";
import {
  parseDotNetDate,
  gtfsStopIdsForStopNos,
  ttGetNextPredictedArrivalTimeAtStopsForTramNo,
  ttGetNextPredictedRoutesCollection,
  ttGetRouteStopsByRoute,
  ttGetRouteSummaries,
} from "./tramtracker";

// A live picture of every tram running, built WITHOUT GTFS-R.
//
// TramTracker has no bulk "all trams" call — the stop departure board is the only endpoint that reports
// a VehicleNo, so the fleet has to be enumerated by asking stops. Sweeping every stop works (1639 calls)
// but is wasteful: a tram is visible from any stop ahead of it, so a fraction of the network sees
// essentially all of it. Sampled against a full sweep, every 8th stop along each route-direction found
// 147-148 of 148 trams from 273 calls, and held at 100% when re-tested 90s later.
//
// A greedy "fewest stops that saw every tram" set is deliberately NOT used: 36 stops covered 100% of the
// snapshot they were computed from, then decayed to 93% ninety seconds later as trams moved. The
// geometric rule has no such drift because it doesn't depend on where anything happens to be.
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
const DIRECTORY_TTL_MS = 24 * 60 * 60 * 1000;
/** One poll's worth. Long enough that a page's parallel requests share a sweep, short enough to stay live. */
// One window shared with the departures board — see BOARD_TTL_MS.
const SWEEP_TTL_MS = BOARD_TTL_MS;
/** How many ranked trips each tram offers when the fleet-wide assignment is resolved. Two is enough to
 *  break the observed collisions without letting a tram drift onto a trip that barely fits. */
const MAX_TRIP_CANDIDATES = 3;
/** Longest believable gap between two adjacent tram stops. Beyond this the pair isn't really a leg. */
const MAX_LEG_METRES = 1500;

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
export type TramRouteDirection = {
  routeNo: string;
  up: boolean;
  stopNos: number[];
};

/** Where each stop is — the GTFS coordinate, bridged from the StopNo (see getTramDirectory for why not
 *  TramTracker's own). `name` is still TramTracker's, which is what its boards and run responses say. */
export type TramStopPoint = { lat: number; lon: number; name: string };

type TramDirectory = {
  directions: TramRouteDirection[];
  points: Map<number, TramStopPoint>;
};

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
  const hit = cache.get(DIRECTORY_KEY) as TramDirectory | null;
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
    { routeNo: string; up: boolean; rows: { seq: number; stopNo: number }[] }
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
  cache.put(DIRECTORY_KEY, directory, DIRECTORY_TTL_MS);
  return directory;
}

/** Just the route-directions, for callers that don't need coordinates. */
export async function getTramRouteDirections(): Promise<TramRouteDirection[]> {
  return (await getTramDirectory()).directions;
}

// Per-tram tracking state, kept BETWEEN sweeps — the whole point of interpolation is that it accumulates.
// Module-level rather than cached: it's derived state we own, not a copy of an upstream response, and it
// has to survive the sweep's own 30s cache expiry.
const tracks = new Map<number, TramTrack>();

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
  key: string;
  /** stop_id → the last time TramTracker gave for it, and whether that came from a board or the plan. */
  stops: Map<string, { estimated: string; fromBoard: boolean }>;
  lastAt: number;
};
const runEstimates = new Map<number, RunEstimates>();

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

  if (leg.next.stopNo === track.nextStopNo) {
    // Same leg: creep toward the stop by the share of the remaining journey that has elapsed. The ETA is
    // padded by half the quantum it was rounded down to — see ETA_PADDING_MS — so the tram approaches at
    // the leg's expected rate instead of arriving early and parking on the stop.
    track.progress = advanceProgress(
      track.progress,
      track.lastAt,
      now,
      nextEta + ETA_PADDING_MS,
    );
  } else {
    // Moved on to a later stop, so it called at the ones between. The new leg doesn't start from
    // zero-now: the tram left the previous stop when that stop was DUE, which can be a while ago.
    // Starting the clock at `now` instead left half the fleet reading exactly 0 progress — parked at
    // stops they had already left.
    track.legsSeen++;
    track.nextStopNo = leg.next.stopNo;
    const leftAt = leg.prev ? leg.prev.eta + track.offsetMs : now;
    track.progress = advanceProgress(
      0,
      Math.min(leftAt, now),
      now,
      nextEta + ETA_PADDING_MS,
    );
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
    tram.lat = to.lat;
    tram.lon = to.lon;
  }
  if (usable && from && to) {
    const at = interpolate(from, to, track.progress);
    tram.lat = at.lat;
    tram.lon = at.lon;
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

/** Fleet number → the trip it's running, assigned across the whole fleet so the mapping is one-to-one.
 *  Read by getTramTrackerRun so a single tram's lookup agrees with the fleet-wide view instead of
 *  re-deciding on its own. */
const tripAssignments = new Map<string, { tripId: string; shapeId: string }>();

/** The trip currently assigned to a tram, or null if the sweep hasn't placed it. */
export function assignedTramTrip(
  vehicleNo: string,
): { tripId: string; shapeId: string } | null {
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
const sightedHeadboards = new Map<
  string,
  {
    headboard: string;
    routeNo: string;
    destination: string;
    routeId: string | null;
    at: number;
  }
>();

/** What the boards say a tram is displaying, or null if the sweep hasn't seen it.
 *
 *  Read by getTramTrackerRun, because the per-tram run endpoint's own HeadBoardRouteNo can't be trusted
 *  on its own: sampled live against the boards over 40 trams, 36 agreed and all 4 misses were the run
 *  endpoint's — it reported "69" for three route-6 trams that the boards, their destination
 *  ("Holmes & Moreland Rds") and GTFS's real 6a variant all agree were running 6a, and "1" for a route-6
 *  tram between runs. "69" isn't a route, and its numeric base survives the suffix strip, so the panel
 *  rendered a bare "6" while the map — fed the board's value — correctly showed 6a. */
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
async function capturePlan(
  vehicleNo: number,
): Promise<{ stops: PlanStop[]; atLayover: boolean } | null> {
  try {
    const run = await ttGetNextPredictedArrivalTimeAtStopsForTramNo(vehicleNo);
    const stops: PlanStop[] = [];
    for (const stop of run?.NextPredictedStopsDetails ?? []) {
      const eta = parseDotNetDate(stop.PredictedArrivalDateTime);
      // The per-stop TIME is the point of capturing the plan, not just the order: it's what makes the
      // tram's current leg derivable from the clock instead of from wherever the board sweep saw it.
      if (typeof stop.StopNo === "number" && eta)
        stops.push({ stopNo: stop.StopNo, eta: Date.parse(eta) });
    }
    return stops.length ? { stops, atLayover: run?.AtLayover === true } : null;
  } catch {
    return null;
  }
}

// Coalesce concurrent sweeps: a page load can fire several requests at once, and each would otherwise
// launch its own 273-call fan-out.
let pending: Promise<TramSweep> | null = null;
/** The last completed sweep, kept past the cache's TTL so an expired one can still be SERVED while the
 *  next runs. Without it every 30s one unlucky request blocked for the ~15s a sweep takes, and the
 *  interpolated positions — which need no sweep at all — were frozen for the duration. That showed up as
 *  the tram estimates stalling for 20s+ at a time while the reported vehicles kept moving. */
let lastSweep: TramSweep | null = null;

/** How often the interpolated positions are recomputed. Every client polling in between gets the same
 *  batch — one computation per interval, shared, rather than one per request. */
export const POSITION_REFRESH_MS = 15_000;
let positionsComputedAt = 0;

/** Re-interpolate every tracked tram to NOW, in place, on the sweep being served, at most every
 *  POSITION_REFRESH_MS. Returns without touching anything when the current batch is still current, so
 *  concurrent client polls all receive the identical positions.
 *
 *  Motion is decoupled from the sweep. The sweep reads ~330 boards so it can only run every
 *  SWEEP_TTL_MS, but advancing a position needs no upstream call at all — the plan already says when each
 *  stop is due. Without this a tram's marker froze for up to 30s and then jumped, while the reported
 *  vehicles beside it moved.
 *
 *  DRIVEN BY READS, NOT BY THE GTFS-R POLLER, and not by choice. The poller is started from
 *  instrumentation.ts, which Next.js loads in a SEPARATE module context: instrumented with a per-instance
 *  id, the poller reports `tracks=0` while the route handlers report `tracks=119` at the same moment. Its
 *  instance can never see the sweep state, so a hook there is a guaranteed no-op. Making the poller drive
 *  this would mean moving `tracks`, `tripAssignments`, `sightedHeadboards` and the cache onto globalThis
 *  — the pattern `startPolling` already uses for its own flag, but a much larger surface of shared
 *  mutable state. The throttle above gives the same observable result: one computation per interval.
 *
 *  `sweptAt` deliberately does NOT move: it records when the boards were last read, which is what these
 *  positions are extrapolated FROM, and a marker claiming to be seconds old when its observation is 30s
 *  old would overstate what we know. `positionsAt` records the extrapolation instead.
 *
 *  A no-op until the first sweep has populated the cache, and cheap either way: arithmetic over ~330
 *  trams, no I/O. */
export function refreshTramPositions(): void {
  if (Date.now() - positionsComputedAt < POSITION_REFRESH_MS) return;
  // `lastSweep`, NOT the cache entry — they hold the same object but expire differently, and reading the
  // cache here froze every tram for the last stretch of each cycle. The entry lives SWEEP_TTL_MS (30s)
  // while a cycle runs longer than that: the next sweep only starts when a request finds the entry gone,
  // then takes ~10s to poll its boards. Between those two moments this returned early and did nothing,
  // while sweepLiveTrams carried on serving `lastSweep` — so positions and `positionsAt` both stalled,
  // then jumped when the sweep landed. Measured live at 21s between refreshes against a 15s interval.
  // `lastSweep` is whatever the endpoint is actually serving, which is the thing whose positions need to
  // be current.
  const sweep = lastSweep;
  const directory = cache.get(DIRECTORY_KEY) as TramDirectory | null;
  if (!sweep || !directory) return;
  const now = Date.now();
  for (const tram of sweep.trams) {
    const track = tracks.get(tram.vehicleNo);
    if (track) advanceTram(tram, track, directory.points, now);
  }
  sweep.positionsAt = new Date(now).toISOString();
  positionsComputedAt = now;
}

/** Every tram currently running, from a stop-board sweep. Cached for SWEEP_TTL_MS. */
export async function sweepLiveTrams(): Promise<TramSweep> {
  const hit = cache.get(SWEEP_KEY) as TramSweep | null;
  if (hit) return hit;
  // Stale-while-revalidate: hand back the previous sweep at once and let the new one run behind it. The
  // boards it reads are 30s old at worst, and the positions served with them are recomputed on read
  // regardless — so waiting on ~330 upstream calls would buy a fresher STOP list at the cost of freezing
  // the thing that actually moves.
  if (lastSweep) {
    if (!pending) void startSweep();
    return lastSweep;
  }
  if (pending) return pending;
  return startSweep();
}

function startSweep(): Promise<TramSweep> {
  if (pending) return pending;

  const run = (async (): Promise<TramSweep> => {
    const started = Date.now();
    const { directions, points } = await getTramDirectory();
    // Which directions each stop serves, so a sighting can be given one. A stop on both is ambiguous.
    const stopDirections = new Map<number, Set<boolean>>();
    for (const direction of directions)
      for (const stopNo of direction.stopNos) {
        let set = stopDirections.get(stopNo);
        if (!set) stopDirections.set(stopNo, (set = new Set()));
        set.add(direction.up);
      }

    // TramTracker reports route NUMBERS; the map needs a GTFS route_id to attribute a tram to a route.
    const routeIdByNumber = getRouteIdByNumber(RouteType.Tram);
    // The route a board row says the tram is RUNNING. HeadBoardRouteNo is what the tram is physically
    // displaying ("72a"); RouteNo is the bare service number TramTracker files the departure under, and
    // the two disagree on a tram that has changed service mid-shift — one board can still call it a 16
    // while its headboard already reads 72a. The headboard is what a rider sees, so it wins; RouteNo is
    // the fallback when there's no headboard, and an unresolvable number falls through to no route at all
    // (the map then can't attribute the tram and won't draw it, which is better than drawing it wrong).
    const routeNoOf = (row: { RouteNo: string; HeadBoardRouteNo: string }) =>
      String(row.HeadBoardRouteNo ?? "").replace(/\D.*$/, "") ||
      String(row.RouteNo ?? "");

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
    // The hand-maintained list, not a rule (see app/lib/tram-sweep-stops.ts). Deduped because the groups
    // are allowed to overlap — a StopNo can be an origin AND next to a crossover, and polling it twice
    // would just cost a call.
    const stops = [...new Set(TRAM_SWEEP_STOPS)];
    let stopsFailed = 0;
    const boards = await pool(stops, CONCURRENCY, async (stopNo) => {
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
        stopNo: number;
        routeNo: string;
        head: string;
        dest: string;
        at: number;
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
            estimates: [],
            upcoming: [],
            routeId: routeIdByNumber.get(routeNo) ?? null,
            bearing: headingAt(routeNo, up, stopNo),
            // Set below, once the whole fleet's trips are settled — the flag is about a disagreement
            // with the trip this sweep is about to assign.
            feedTripReplaced: false,
            // Set from the tram's track once its plan is captured, below.
            atLayover: false,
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

    // ── Position between stops ────────────────────────────────────────────────
    // Everything above puts each tram ON its next stop. Now place it along the leg it's actually on.
    const now = Date.now();
    for (const [vehicleNo, track] of tracks)
      if (now - track.lastAt > TRACK_TTL_MS) tracks.delete(vehicleNo);
    // Same TTL for the run history: a tram unseen this long has finished whatever it was doing.
    for (const [vehicleNo, entry] of runEstimates)
      if (now - entry.lastAt > TRACK_TTL_MS) runEstimates.delete(vehicleNo);

    // A plan is needed when the tram is new, has changed run, or is at a stop its plan doesn't contain
    // (it has gone somewhere the captured plan didn't predict, so the plan is stale).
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
    const captured = await pool(needPlan, CONCURRENCY, (tram) =>
      capturePlan(tram.vehicleNo),
    );
    captured.forEach((capture, index) => {
      const tram = needPlan[index];
      if (!capture) return;
      const fresh = capture.stops;
      const existing = tracks.get(tram.vehicleNo);
      // Recapturing MID-RUN would otherwise throw away the part of the plan the tram has already
      // covered: the endpoint only ever returns stops still ahead, so a second capture is a strictly
      // shorter tail. Both are TramTracker's own account of the same run, so where the new plan starts
      // inside the old one they splice — no inference, just not discarding what we were already told.
      // A different run (or no overlap to join on) replaces outright; there's nothing truthful to keep.
      const sameRun =
        existing &&
        existing.routeNo === tram.routeNo &&
        existing.up === (tram.up ?? false);
      // Join on the first stop the two plans SHARE, not on the fresh plan's first stop. TramTracker
      // re-plans mid-run (a diversion, a stop dropped), so the new tail often doesn't begin at a stop the
      // old plan listed — matching only on fresh[0] failed there and threw the earlier stops away, which
      // is how a 14-stop plan became a 6-stop one.
      const freshStops = new Set(fresh.map((stop) => stop.stopNo));
      const joinAt = sameRun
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
        // The freshest word on it. Cleared again by advanceTram the moment the plan says the tram has
        // left its first stop, so a departed tram doesn't stay flagged until its next recapture.
        atLayover: capture.atLayover,
      });
    });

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

      advanceTram(tram, track, points, now);
    }

    // ── The fleet's plans, inverted by stop ───────────────────────────────────
    // Each track holds the tram's whole remaining run with a predicted time per stop. Turned inside out
    // — stop → trams due there — that answers the stop-board question for the 1200-odd stops the sweep
    // never polls, and adds depth at the ones it does. Built here, after the re-timing above, so every
    // ETA carries this sweep's drift correction. See tram-boards.ts for what it's measured to be worth.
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
            isLowFloor: tram.lowFloor,
            airConditioned: tram.airConditioned,
            source: "run",
          },
        ]);
      }
    }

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
      vehicleNo: number;
      shapeId: string;
      tripId: string;
      deltaMs: number;
      // Carried through so an assignment can report the evidence behind it (see TramSighting.tripMatch).
      tier: "today" | "catalogue";
      planStops: number;
      candidates: number;
      rank: number;
      marginMs: number | null;
    }[] = [];
    for (const tram of trams.values()) {
      const track = tracks.get(tram.vehicleNo);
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
      const match = matchTramTrip(tram.routeId, tram.up ?? false, planStops);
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
            tripId: candidate.tripId,
            deltaMs: candidate.deltaMs,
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
    for (const [vehicleNo, at] of assigned) {
      tripAssignments.set(String(vehicleNo), {
        tripId: at.tripId,
        shapeId: at.shapeId,
      });
      const tram = trams.get(vehicleNo);
      if (tram) {
        tram.tripId = at.tripId;
        tram.shapeId = at.shapeId;
        tram.tripMatch = {
          via: "stop pattern",
          planStops: at.planStops,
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
      vehicleNo: number;
      match: ReturnType<typeof matchTramServiceTrips>[number];
      rank: number;
      marginMs: number | null;
      candidates: number;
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
        shapeId: match.shapeId ?? "",
      });
      tram.tripId = match.tripId;
      tram.shapeId = match.shapeId;
      tram.tripMatch = {
        via: "stop + time",
        deltaMs: match.deltaMs,
        planStops: null,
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
      run: TramService;
      match: NonNullable<ReturnType<typeof matchTramServiceTrip>>;
    }[] = [];
    for (const [vehicleNo, sightings] of allSightings) {
      const tram = trams.get(vehicleNo);
      if (!tram) continue;
      sightings.sort((a, b) => a.at - b.at);
      // Bridged up front: the boundary test needs every sighting's GTFS id, not just the current run's.
      const sightingStops = await gtfsStopIdsForStopNos(
        sightings.map((sighting) => sighting.stopNo),
      );
      const tripOrder = tram.tripId ? stopOrderForTrip(tram.tripId) : null;
      let lastPosition = -1;
      const runs: TramService[] = [];
      // Sightings of the run the tram is on NOW — every board that named it before it changes destination.
      // Each is a real TramTracker prediction for this tram at that stop, which is exactly what the
      // per-tram run endpoint would have returned had it described this tram at all.
      const currentRunSightings: { stopNo: number; at: number }[] = [];
      let lastKey = "";
      for (const [index, sighting] of sightings.entries()) {
        const key = `${sighting.routeNo}|${sighting.dest}`;
        // Where this sighting sits on the assigned trip. Null once the tram is past the end of it (the
        // stop isn't on the trip) or back before a stop already counted — either way the run is over.
        //
        // Only while we are still ON that trip, i.e. inside the first run. The trip order describes ONE
        // run, so once it has ended every later sighting is off it by definition — testing them all made
        // each one look like a fresh boundary and split a single return trip into a run per stop. Tram
        // 6071 came back as seven "Central Pier Docklands" services one stop apart; 37 trams had more
        // than three. Past the first boundary there is no trip to order against, so the destination rule
        // carries on alone.
        let pastEnd = false;
        if (tripOrder && runs.length <= 1) {
          const stopId = sightingStops[index];
          const position = stopId ? tripOrder.get(stopId) : undefined;
          if (position == null || position <= lastPosition) pastEnd = true;
          else lastPosition = position;
        }
        const boundary = key !== lastKey || pastEnd;
        if (runs.length <= 1 && !boundary)
          currentRunSightings.push({
            stopNo: sighting.stopNo,
            at: sighting.at,
          });
        if (!boundary) continue;
        lastKey = key;
        runs.push({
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
        });
      }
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
      let history = runEstimates.get(vehicleNo);
      if (!history || history.key !== runKey) {
        // A different run — the previous one is over, and its stops say nothing about this one.
        history = { key: runKey, stops: new Map(), lastAt: now };
        runEstimates.set(vehicleNo, history);
      }
      history.lastAt = now;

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
      if (track) {
        const planStops = await gtfsStopIdsForStopNos(
          track.plan.map((stop) => stop.stopNo),
        );
        track.plan.forEach((stop, index) => {
          const stopId = planStops[index];
          if (!stopId) return;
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
        if (!stopId || seenStops.has(stopId)) continue;
        seenStops.add(stopId);
        history.stops.set(stopId, {
          estimated: new Date(sighting.at).toISOString(),
          fromBoard: true,
        });
      }
      tram.estimates = [...history.stops]
        .map(([stopId, entry]) => ({ stopId, estimated: entry.estimated }))
        .sort((a, b) => a.estimated.localeCompare(b.estimated));

      // Resolve each later run to a real trip, so clicking it opens a scheduled stop timeline rather
      // than a bare label. Needs the GTFS stop id, so the sighted StopNo crosses the bridge first.
      // Offered, not assigned, here — see the settlement below.
      const later = runs.slice(1);
      const gtfsStops = await gtfsStopIdsForStopNos(
        later.map((run) => run.stopNo),
      );
      later.forEach((run, index) => {
        const gtfsStopId = gtfsStops[index];
        const runRouteId = routeIdByNumber.get(run.routeNo);
        if (!gtfsStopId || !runRouteId) return;
        const match = matchTramServiceTrip(runRouteId, gtfsStopId, run.at);
        if (match) upcomingOffers.push({ run, match });
      });
      tram.upcoming = later;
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

    const sweep: TramSweep = {
      trams: [...trams.values()].sort((a, b) => a.vehicleNo - b.vehicleNo),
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
    cache.put(SWEEP_KEY, sweep, SWEEP_TTL_MS);
    lastSweep = sweep;
    positionsComputedAt = Date.now();
    console.info(
      getTimestamp(),
      `tram sweep: ${sweep.trams.length} trams from ${stops.length} stops (${stopsFailed} failed) in ${sweep.durationMs}ms`,
    );
    return sweep;
  })().finally(() => {
    pending = null;
  });

  pending = run;
  return run;
}
