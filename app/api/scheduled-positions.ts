import { lruGet, lruSet } from "@/app/lib/lru";
import { processShared } from "@/app/lib/process-shared";
import { registerCache, registerMap } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import { pollForever } from "@/app/lib/poll";
import { getBlockTripIds, getTripSchedule, shapePath } from "@/app/api/util";
import { fixCorroborates } from "@/app/lib/tram-progress";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import {
  getAllTripDelays,
  getTripStopDelays,
} from "@/app/api/gtfs/tripupdates/feed";
import { serviceDayOf } from "@/app/api/tram-index";
import {
  bearingAtDistance,
  legAlongPath,
  pointAtDistance,
  projectOnPath,
} from "@/app/lib/along-shape";
import { haversine, type Point as GeoPoint } from "@/app/lib/geo";
import {
  planEnded,
  planPosition,
  schedulePlan,
  scheduleDelayMs,
  type PlannedStop,
} from "@/app/lib/scheduled-position";
import { VEHICLES } from "@/app/constants";
import { getTimestamp } from "@/app/lib/timestamp";
import { cache } from "@/app/api/shared-cache";

/** Where every vehicle should be, recomputed on the tram estimates' beat: the timetable is the plan, and
 *  GTFS-R's delay is how far the run has slipped (the arithmetic is in app/lib/scheduled-position.ts). It
 *  exists because the feed's positions are old — median fix age 31 s for metro, 99 s for V/Line, 459 s for
 *  a bus — and those past VEHICLES.hideSeconds aren't drawn at all. Trams too, as the second of three
 *  sources: where the sweep placed a tram the merge keeps its estimate (median 125 m, against the fix's
 *  318 m); this answers for the rest, which when TramTracker is down is the whole fleet. */

export type ScheduledPosition = {
  /** Placed by carrying the vehicle's own last report forward (see anchor()), not from the timetable
   *  alone. */
  anchored?: boolean;
  /** Null when nothing could say which way it faces — not 0, which is due north; the marker then has no
   *  arrow. */
  bearing: number | null;
  /** The lateness applied, in ms — carried so the placement can be measured against the reported fix
   *  without re-deriving it. Positive is late. */
  delayMs: number;
  latitude: number;
  longitude: number;
  /** A live observation stands behind this placement, which the map draws solid: an anchor still more than
   *  half fix (see ANCHOR_HALF_LIFE), or a tram still reported within VEHICLES.staleSeconds (trams aren't
   *  anchored). Everything else is a ghost. */
  observed?: boolean;
  /** On the trip's own geometry, rather than the chord between its stops (the fallback where the shape
   *  can't be matched). */
  onShape: boolean;
  /** Colours the marker for a trip no vehicle is reporting. */
  routeId: string | null;
  /** The service day (YYYYMMDD) tripPlan read the timetable for: the only way to date a ghost, which has
   *  no feed entity, so the panel can time its stop list. */
  serviceDate: string;
  /** For matching the selected route's variant, which is a shape comparison. */
  shapeId: string | null;
  /** `vehicle` has a reported position, so the client draws this only once that fix is stale; `trip` has
   *  no vehicle reporting at all. */
  source: "trip" | "vehicle";
  tripId: string;
  /** Null for a trip nothing is reporting: there is no vehicle to name. */
  vehicleId: string | null;
};

/** A trip's timetable as instants, its stop coordinates and its shape, read once per trip and service date
 *  rather than per vehicle per cycle. */
type TripPlan = {
  plan: PlannedStop[];
  points: Map<string, { latitude: number; longitude: number }>;
  routeId: string | null;
  shapeId: string | null;
} | null;
const planCache = processShared(
  "scheduled-positions:v1",
  "planCache",
  () => new Map<string, TripPlan>(),
);
/** About twice the working set (~3.5k trips a cycle). Cleared at 20k, it held the day's finished trips
 *  too: ~10k plans an hour after start, a large share of the heap. */
const PLAN_CACHE_LIMIT = 6_000;

/** Exported so a harness builds plans exactly as the passes below do. */
export function tripPlan(tripId: string, serviceDate: string): TripPlan {
  const key = `${tripId}|${serviceDate}`;
  const hit = lruGet(planCache, key);
  if (hit !== undefined) return hit;
  let value: TripPlan = null;
  const schedule = getTripSchedule(tripId);
  if (schedule) {
    const plan = schedulePlan(schedule.stops, serviceDate);
    if (plan.length >= 2)
      value = {
        plan,
        routeId: schedule.routeId,
        shapeId: schedule.shapeId,
        points: new Map(
          schedule.stops.map((stop) => [
            stop.stop_id,
            { latitude: stop.latitude, longitude: stop.longitude },
          ]),
        ),
      };
  }
  lruSet(planCache, key, value, PLAN_CACHE_LIMIT);
  return value;
}

/** How close to an end of its run standing still reads as parked: the stop itself, so a tram held at a
 *  signal one stop out isn't mistaken for a layover. */
const TERMINUS_METRES = 150;

/** How long a tram must have sat in one place before that reads as a LAYOVER rather than a long red
 *  light. Two minutes, which no signal holds a tram for and no scheduled stand approaches. */
const PARKED_MIN_MS = 2 * 60_000;

/** How far a tram may drift and still count as not having moved. The same 50m standingStill uses, but
 *  measured against where it has BEEN PARKED rather than its previous fix — GPS wanders. */
const PARKED_SLACK_METRES = 50;

const parkedAt = processShared(
  "scheduled-positions:v1",
  "parkedAt",
  () =>
    new Map<
      string,
      { latitude: number; longitude: number; since: number; tripId: string }
    >(),
);
const PARKED_LIMIT = 2_000;

/** How long this tram has been in one place, in ms. Anchored to a position rather than the previous fix
 *  (as standingStill is): fixes arrive ~90 s apart against a 15 s recompute, and comparing fixes flickered
 *  the layover verdict (0, 2, 0 on consecutive cycles). */
function parkedFor(
  vehicleId: string,
  tripId: string,
  fix: { latitude: number; longitude: number },
  now: number,
): number {
  const held = parkedAt.get(vehicleId);
  if (
    held &&
    held.tripId === tripId &&
    haversine(held, fix) <= PARKED_SLACK_METRES
  )
    return now - held.since;
  if (parkedAt.size > PARKED_LIMIT) parkedAt.clear();
  parkedAt.set(vehicleId, {
    latitude: fix.latitude,
    longitude: fix.longitude,
    since: now,
    tripId,
  });
  return 0;
}

/** The layover verdict for one vehicle, exported so the archive harness can score it against TramTracker's
 *  AtLayover. Shares parkedAt with the live pass, so a replay must walk its instants in order. */
export function parkedAtTerminus(
  vehicleId: string,
  tripId: string,
  startDate: string,
  fix: { latitude: number; longitude: number },
  now: number,
): boolean {
  const planned = tripPlan(tripId, startDate);
  if (!planned) return false;
  return (
    atTerminus(planned, fix) &&
    parkedFor(vehicleId, tripId, fix, now) >= PARKED_MIN_MS
  );
}

function atTerminus(
  planned: NonNullable<TripPlan>,
  fix: { latitude: number; longitude: number },
): boolean {
  const ends = [planned.plan[0], planned.plan[planned.plan.length - 1]];
  for (const end of ends) {
    const point = end && planned.points.get(end.stopId);
    if (point && haversine(point, fix) <= TERMINUS_METRES) return true;
  }
  return false;
}

/** The stand a schedule doesn't state, per mode (see planPosition). Swept against daytime fixes, median
 *  error by dwell:
 *
 *      dwell        0s     15s     25s     40s     60s     90s
 *      metro      395m    309m    293m    242m   *222m*   248m     n=405
 *      bus        322m    314m    298m   *295m*   294m    292m     n=581
 *      V/Line     738m    671m    638m    611m   *576m*   611m     n=148
 *
 *  Part of the rail figure absorbs the metro feed's whole-minute delays (PTV probably floors them), so it
 *  is tuned rather than reasoned: re-sweep if the feed's resolution improves. Each one is overridable. */
const DWELL_MS = {
  bus: Number(process.env.SCHEDULE_DWELL_BUS_MS ?? 40_000),
  metro: Number(process.env.SCHEDULE_DWELL_METRO_MS ?? 60_000),
  // Not yet swept against placement error: the tram sweep's old figure. The bus row suggests a street mode
  // barely cares.
  tram: Number(process.env.SCHEDULE_DWELL_TRAM_MS ?? 25_000),
  vline: Number(process.env.SCHEDULE_DWELL_VLINE_MS ?? 60_000),
} as const;

/** Which mode a trip belongs to. Melbourne route ids carry it up front — 01 V/Line, 02 metro, 03 tram —
 *  and everything else is a bus. */
function modeOf(routeId: string | null | undefined): keyof typeof DWELL_MS {
  if (routeId?.startsWith("aus:vic:vic-01")) return "vline";
  if (routeId?.startsWith("aus:vic:vic-02")) return "metro";
  if (routeId?.startsWith("aus:vic:vic-03")) return "tram";
  return "bus";
}

/** ANCHORING: how much of the gap between a vehicle's last fix and the schedule's position at that instant
 *  is still worth carrying forward — `g0 · exp(-age / tau)` per mode, fitted to the residual's measured
 *  autocorrelation (836 residuals, as a least-squares gain):
 *
 *      lag          20s    40s    60s    90s   120s   180s   240s
 *      metro       0.41   0.56   0.47   0.25   0.27   0.35   0.13    |r| median 256m
 *      bus                0.83          0.70   0.60   0.48   0.49    |r| median 375m
 *      V/Line             0.98   0.95   0.88   0.94   0.89   0.82    |r| median 556m
 *
 *  V/Line barely decays (its delays come from ~3 published stops); buses decay cleanly (tau 255 s); metro
 *  never reaches 1, since its whole-minute delays are ±500 m of noise, so only about half is taken. A
 *  power curve, which suits the trams' heavy tail, scored no better on placement error here, and worse for
 *  V/Line. Zero past ANCHOR_LIMIT_SECONDS. */
const ANCHOR = {
  bus: { g0: 0.95, tau: 255 },
  metro: { g0: 0.55, tau: 300 },
  // From five days of archived tram residuals (0.84 at 30 s, 0.54 at 300 s): tau 300 splits the two end
  // fits, and a tram's fix is old to begin with (median 98 s).
  tram: { g0: 0.95, tau: 300 },
  vline: { g0: 1.0, tau: 900 },
} as const;

const ANCHOR_LIMIT_SECONDS = 600;

/** tau · ln 2, so it follows the curve. Past it the placement is more timetable than observation, and the
 *  map stops drawing it as observed. */
const ANCHOR_HALF_LIFE = {
  bus: ANCHOR.bus.tau * Math.LN2,
  metro: ANCHOR.metro.tau * Math.LN2,
  tram: ANCHOR.tram.tau * Math.LN2,
  vline: ANCHOR.vline.tau * Math.LN2,
} as const;

/** Past this a residual is another run, lap or vehicle, not lateness. Per mode, since V/Line stops are
 *  tens of kilometres apart. */
const ANCHOR_MAX_METRES = {
  bus: 2_000,
  metro: 2_000,
  tram: 2_000,
  vline: 8_000,
} as const;

/** How far off its own shape a fix may be and still be taken as being about this run. */
const ANCHOR_MAX_OFFSET_METRES = 200;

/** STANDING STILL: slower than this between two reports (50 m over 30 s, about 6 km/h). A speed, because
 *  report intervals vary (19 s metro, 29 s bus), and a distance threshold counted 254 standing vehicles
 *  one cycle and 6 the next. The schedule always believes a vehicle is moving, so a held train got walked
 *  up the route: a stopped vehicle's last fix was a median 0 m (metro) and 6 m (bus) out, the advanced
 *  estimate 443 m and 234 m — in 12% and 21% of observations. */
const STOPPED_SPEED_MS = 50 / 30;
const STOPPED_MIN_GAP_SECONDS = 10;

/** Replaced only when the feed's timestamp advances, so a repeated fix can't overwrite the reference. */
const lastFix = processShared(
  "scheduled-positions:v1",
  "lastFix",
  () => new Map<string, { at: number; latitude: number; longitude: number }>(),
);
const LAST_FIX_LIMIT = 20_000;

/** False with nothing to compare against yet. Records this fix for next time. */
function standingStill(
  vehicleId: string,
  fix: { at: number; latitude: number; longitude: number },
): boolean {
  const previous = lastFix.get(vehicleId);
  if (fix.at > (previous?.at ?? 0)) {
    if (lastFix.size > LAST_FIX_LIMIT) lastFix.clear();
    lastFix.set(vehicleId, fix);
  }
  if (!previous || previous.at >= fix.at) return false;
  const gap = (fix.at - previous.at) / 1000;
  if (gap < STOPPED_MIN_GAP_SECONDS) return false;
  const moved = haversine(
    { latitude: previous.latitude, longitude: previous.longitude },
    { latitude: fix.latitude, longitude: fix.longitude },
  );
  return moved / gap < STOPPED_SPEED_MS;
}

/** Exported for the harnesses and tests: the curve is fitted to live data. */
export function anchorGain(
  mode: keyof typeof ANCHOR,
  ageSeconds: number,
): number {
  if (ageSeconds >= ANCHOR_LIMIT_SECONDS) return 0;
  const { g0, tau } = ANCHOR[mode];
  return g0 * Math.exp(-Math.max(0, ageSeconds) / tau);
}

const chainCache = processShared(
  "scheduled-positions:v1",
  "chainCache",
  () => new Map<string, string[]>(),
);
const CHAIN_CACHE_LIMIT = 20_000;

/** The trips this vehicle is booked to run, cached for the day — block membership doesn't change. */
function blockChain(tripId: string): string[] {
  const hit = chainCache.get(tripId);
  if (hit !== undefined) return hit;
  const chain = getBlockTripIds(tripId);
  if (chainCache.size > CHAIN_CACHE_LIMIT) chainCache.clear();
  chainCache.set(tripId, chain);
  return chain;
}

/** How long past its last scheduled arrival a run is given before the timetable is taken to mean it has
 *  finished. The map's own cutoff for a vehicle that has gone quiet, so the two agree on the allowance. */
const HIDE_MS = VEHICLES.hideSeconds * 1000;

/** Longest leg we will place a vehicle along. Generous, because this is not trams: a V/Line leg can be
 *  tens of kilometres, and rejecting it would leave regional trains unplaced for most of their run. */
const MAX_LEG_METRES = 200_000;

/** Memoised by (shape, stop pair): legAlongPath walks the whole geometry, and the passes ask for the same
 *  legs over and over — 12 s of a 15 s recompute unmemoised. */
const legCache = processShared(
  "scheduled-positions:v1",
  "legCache",
  () => new Map<string, { from: number; metres: number } | null>(),
);
const LEG_CACHE_LIMIT = 50_000;

function legFor(
  planned: NonNullable<TripPlan>,
  shape: { cum: number[]; path: GeoPoint[] },
  fromStopId: string,
  toStopId: string,
): { from: number; metres: number } | null {
  const key = `${planned.shapeId}|${fromStopId}|${toStopId}`;
  const hit = legCache.get(key);
  if (hit !== undefined) return hit;
  const from = planned.points.get(fromStopId);
  const to = planned.points.get(toStopId);
  const leg =
    from && to
      ? legAlongPath(shape.path, shape.cum, from, to, MAX_LEG_METRES)
      : null;
  if (legCache.size > LEG_CACHE_LIMIT) legCache.clear();
  legCache.set(key, leg);
  return leg;
}

function alongAt(
  planned: NonNullable<TripPlan>,
  shape: { cum: number[]; path: GeoPoint[] },
  delayMs: number,
  at: number,
  dwellMs: number,
): number | null {
  const where = planPosition(planned.plan, delayMs, at, dwellMs);
  if (!where) return null;
  const leg = legFor(planned, shape, where.from.stopId, where.to.stopId);
  return leg ? leg.from + leg.metres * where.progress : null;
}

/** ANCHOR AND ADVANCE: the vehicle's last reported position, carried forward by the schedule's progression
 *  since — one subtraction along the shape, scaled by anchorGain. Null when there's nothing trustworthy to
 *  anchor to (no shape, a fix off the run, a disagreement too large, or decayed to nothing); the caller
 *  then draws the timetable position. Exported for the harness. */
export function anchor(
  planned: NonNullable<TripPlan>,
  delayMs: number,
  now: number,
  dwellMs: number,
  mode: keyof typeof ANCHOR,
  fix: { at: number; latitude: number; longitude: number },
  /** The vehicle's own reports say it is standing still, so there is nothing to advance — see
   *  STOPPED_SPEED_MS. Its last position is then the best estimate there is, and by a wide margin. */
  standing = false,
  /** A gain to use instead of the mode's own curve. For the harnesses that compare candidate curves:
   *  scoring them through this one code path is what keeps the comparison about the curve. */
  gainOverride?: number,
): { bearing: number | null; latitude: number; longitude: number } | null {
  const gain = gainOverride ?? anchorGain(mode, (now - fix.at) / 1000);
  if (gain <= 0) return null;
  const shape = planned.shapeId ? shapePath(planned.shapeId) : null;
  if (!shape) return null;
  const scheduledThen = alongAt(planned, shape, delayMs, fix.at, dwellMs);
  const scheduledNow = alongAt(planned, shape, delayMs, now, dwellMs);
  if (scheduledThen == null || scheduledNow == null) return null;
  // Searched forward from well behind where the schedule had it, so a loop or a parallel section can't
  // capture the fix — the same guard legAlongPath uses for a leg's own ends.
  const foot = projectOnPath(
    { latitude: fix.latitude, longitude: fix.longitude },
    shape.path,
    shape.cum,
    Math.max(0, scheduledThen - ANCHOR_MAX_METRES[mode]),
  );
  if (!foot || foot.offset > ANCHOR_MAX_OFFSET_METRES) return null;
  const residual = foot.along - scheduledThen;
  if (Math.abs(residual) > ANCHOR_MAX_METRES[mode]) return null;
  const total = shape.cum[shape.cum.length - 1];
  // Standing: hold it where it says it is. Advancing by the schedule's progression is the one thing that
  // must not happen here, and the observation needs no carrying forward — the vehicle has not moved.
  const along = standing
    ? foot.along
    : Math.min(total, Math.max(0, scheduledNow + residual * gain));
  const point = pointAtDistance(shape.path, shape.cum, along);
  if (!point) return null;
  return {
    // No `?? 0`: a null tangent coerced to 0 pointed the marker due north with a measured heading's
    // confidence.
    bearing: bearingAtDistance(shape.path, shape.cum, along),
    latitude: point.latitude,
    longitude: point.longitude,
  };
}

/** Whether the vehicle's own fix corroborates the estimate, by the sweep's rules (fixCorroborates), judged
 *  against the estimate re-run at the fix's own instant — against the marker's current position it would
 *  mostly measure the feed's lag. Placement never rests on this. */
function fixSupports(
  planned: NonNullable<TripPlan>,
  delayMs: number,
  dwellMs: number,
  fix: {
    at: number;
    bearing?: number | null;
    latitude: number;
    longitude: number;
  },
  now: number,
): boolean {
  const shape = planned.shapeId ? shapePath(planned.shapeId) : null;
  if (!shape) return false;
  const scheduledThen = alongAt(planned, shape, delayMs, fix.at, dwellMs);
  if (scheduledThen == null) return false;
  const point = pointAtDistance(shape.path, shape.cum, scheduledThen);
  const bearing = bearingAtDistance(shape.path, shape.cum, scheduledThen);
  if (!point || bearing == null) return false;
  return fixCorroborates(
    { lat: point.latitude, lon: point.longitude, bearing },
    { lat: fix.latitude, lon: fix.longitude, bearing: fix.bearing },
    (now - fix.at) / 1000,
  );
}

function timestampOf(
  vehicle: transit_realtime.IVehiclePosition | null | undefined,
): number | null {
  const seconds = vehicle?.timestamp != null ? Number(vehicle.timestamp) : 0;
  return seconds > 0 ? seconds : null;
}

function place(
  planned: NonNullable<TripPlan>,
  delayMs: number,
  now: number,
  dwellMs: number,
): {
  bearing: number;
  latitude: number;
  longitude: number;
  onShape: boolean;
} | null {
  const where = planPosition(planned.plan, delayMs, now, dwellMs);
  if (!where) return null;
  const from = planned.points.get(where.from.stopId);
  const to = planned.points.get(where.to.stopId);
  if (!from || !to) return null;
  const shape = planned.shapeId ? shapePath(planned.shapeId) : null;
  const leg = shape
    ? legFor(planned, shape, where.from.stopId, where.to.stopId)
    : null;
  if (shape && leg) {
    // placeAlongPath's arithmetic, on the memoised leg.
    const along =
      leg.from + leg.metres * Math.max(0, Math.min(1, where.progress));
    const point = pointAtDistance(shape.path, shape.cum, along);
    const heading = bearingAtDistance(shape.path, shape.cum, along);
    if (point && heading != null)
      return {
        bearing: heading,
        latitude: point.latitude,
        longitude: point.longitude,
        onShape: true,
      };
  }
  // The chord between the stops: off the line but on the leg, and onShape: false says so.
  return {
    latitude: from.latitude + (to.latitude - from.latitude) * where.progress,
    longitude:
      from.longitude + (to.longitude - from.longitude) * where.progress,
    bearing:
      ((Math.atan2(to.longitude - from.longitude, to.latitude - from.latitude) *
        180) /
        Math.PI +
        360) %
      360,
    onShape: false,
  };
}

const CACHE_KEY = "scheduled:positions";
/** In step with the tram positions and the client's poll. */
const CACHE_MS = 15_000;

export type ScheduledPositions = {
  at: string;
  /** Vehicles whose run has ended on the timetable (last arrival more than hideSeconds ago, allowing for
   *  known lateness). The map drops a marker on this list that has stopped reporting — the only way to
   *  tell a finished run from a quiet one when the trip has no shape. */
  ended: string[];
  /** Trams standing at one end of the run they claim, treated as parked: hidden unless selected. */
  layover: string[];
  skipped: Record<string, number>;
  /** Vehicles whose trip has no static timetable, so their run can't be dated; the map falls back to the
   *  age of their last fix. */
  unschedulable: string[];
  vehicles: ScheduledPosition[];
};

async function compute(now: number): Promise<ScheduledPositions> {
  const started = Date.now();
  const feed = getLatestFeed();
  // No positions, no ghosts: the trip pass rests on "nothing is reporting this trip", which needs the
  // positions. On an empty feed after a restart it drew 1417 ghosts at once.
  if (!feed?.entity?.length)
    return {
      at: new Date(now).toISOString(),
      ended: [],
      layover: [],
      skipped: { noFeed: 1 },
      unschedulable: [],
      vehicles: [],
    };
  const vehicles: ScheduledPosition[] = [];
  const ended: string[] = [];
  const unschedulable: string[] = [];
  const layover: string[] = [];
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  let chords = 0;
  let trips = 0;
  let anchors = 0;
  let standings = 0;
  /** Trips a vehicle entry already speaks for, skipped ones included, so the trip pass doesn't
   *  second-guess them. */
  const claimed = new Set<string>();
  for (const entity of feed?.entity ?? []) {
    const vehicle = entity.vehicle;
    const trip = vehicle?.trip;
    const vehicleId = vehicle?.vehicle?.id;
    const tripId = trip?.tripId;
    if (!vehicleId || !tripId || !trip?.startDate) {
      skip("noTrip");
      continue;
    }
    claimed.add(tripId);
    // ...and the rest of the vehicle's block chain: this train must finish its current trip first, but
    // GTFS-R publishes the next leg's predictions regardless, which drew a second train for it.
    // Through-running makes it plain: block 10614 runs Sunbury into Cranbourne as ONE train, the
    // Cranbourne leg predicted while it is still inbound.
    for (const chained of blockChain(tripId)) claimed.add(chained);
    const planned = tripPlan(tripId, trip.startDate);
    if (!planned) {
      // No timetable for this trip at all: PTV publishes some runs under live-only ids absent from the
      // static feed (the 18 Sep 2026 Sunbury HCMTs). With no plan and no shape there is no end to derive
      // (see vehicles.tsx).
      unschedulable.push(String(vehicleId));
      skip("noSchedule");
      continue;
    }
    const mode = modeOf(planned.routeId);
    // The vehicle's own last position carried forward (see anchor()), where it can be compared along the
    // same geometry.
    const fix =
      vehicle?.position?.latitude != null &&
      vehicle.position.longitude != null &&
      timestampOf(vehicle) != null
        ? {
            at: timestampOf(vehicle)! * 1000,
            // For fixSupports' wrong-leg test.
            bearing: vehicle.position.bearing ?? null,
            latitude: vehicle.position.latitude,
            longitude: vehicle.position.longitude,
          }
        : null;
    // Judged every cycle and remembered; it expires with its fix. Only where it can be acted on: trams
    // aren't anchored, and a parked tram is asked differently (see parkedFor).
    const standing =
      !!fix &&
      mode !== "tram" &&
      standingStill(String(vehicleId), fix) &&
      (now - fix.at) / 1000 <= VEHICLES.staleSeconds;
    // PARKED AT A TERMINUS: TramTracker's AtLayover (~8% of the fleet) hides those trams unless selected,
    // and GTFS-R has no such flag, so it's inferred — not moved for PARKED_MIN_MS, at one end of the
    // claimed run. Checked before the delay and span gates, which decline exactly this state. Trams only.
    //
    // Scored against the archive (truth: still within 100 m five minutes later): precision 84% and 82%,
    // recall 39% and 30% — so it hides little wrongly and misses most, the safer way round. It covers
    // either terminus, where TramTracker's flag means only the origin of the next run.
    if (
      mode === "tram" &&
      fix &&
      atTerminus(planned, fix) &&
      parkedFor(String(vehicleId), tripId, fix, now) >= PARKED_MIN_MS
    ) {
      layover.push(String(vehicleId));
      skip("layover");
      continue;
    }
    // Null when GTFS-R has published nothing for this trip: decline rather than assume it is on time.
    const delayMs = scheduleDelayMs(
      await getTripStopDelays(tripId),
      planned.plan,
      now,
    );
    // The run is over on its own stop_times plus known lateness — the only positive end-of-service signal,
    // which the map needs for a trip whose shape doesn't resolve. Before the delay gate, so a trip GTFS-R
    // has stopped publishing still gets an answer.
    if (planEnded(planned.plan, delayMs ?? 0, now, HIDE_MS)) {
      ended.push(String(vehicleId));
      skip("ended");
      continue;
    }
    if (delayMs == null) {
      skip("noDelay");
      continue;
    }
    const at = place(planned, delayMs, now, DWELL_MS[mode]);
    if (!at) {
      skip("outsideTrip");
      continue;
    }
    if (!at.onShape) chords++;
    // NOT FOR TRAMS: anchoring made a tram's marker alternate (tram 6053 sat 2 m from a fresh fix, walked
    // 243 m away by the next, then snapped back). A tram's fixes are old on arrival (median 98 s) and its
    // feed trip binding is the weakest claim either source makes — route 30's reverse-leg fixes yanked
    // markers to the far end of the route. So a tram is placed from its timetable and published delay
    // alone; with no delay it isn't placed here, and the map draws the reported fix.
    const anchored =
      fix && mode !== "tram"
        ? anchor(planned, delayMs, now, DWELL_MS[mode], mode, fix, standing)
        : null;
    if (anchored) anchors++;
    if (standing) standings++;
    // Solid or ghost. An anchored mode is solid while the fix's weight hasn't halved. A tram's position
    // holds none of the fix, so it asks the sweep's question — does a trustworthy fix corroborate it
    // (fixCorroborates)? — since freshness alone isn't it: route 30's fixes are recent and worthless.
    const observed =
      mode === "tram"
        ? !!fix && fixSupports(planned, delayMs, DWELL_MS[mode], fix, now)
        : !!anchored &&
          !!fix &&
          (now - fix.at) / 1000 <= ANCHOR_HALF_LIFE[mode];
    vehicles.push({
      ...at,
      ...(anchored ? { ...anchored, anchored: true } : {}),
      ...(observed ? { observed: true } : {}),
      vehicleId: String(vehicleId),
      source: "vehicle",
      routeId: planned.routeId,
      shapeId: planned.shapeId,
      tripId,
      delayMs,
      serviceDate: trip.startDate,
    });
  }

  // ── Trips nothing is reporting a position for ──────────────────────────────
  // GTFS-R predicts more trips than its vehicles account for (131 trip-updates against 86 metro vehicles,
  // 333 against 306 buses). The schedule is the only thing that can place those, so they're drawn
  // unconditionally.
  const serviceDate = serviceDayOf(now);
  for (const [tripId, delays] of await getAllTripDelays()) {
    if (claimed.has(tripId)) continue;
    // The current service day (serviceDayOf breaks at 03:00, so an after-midnight trip keeps its start
    // day).
    const planned = tripPlan(tripId, serviceDate);
    if (!planned) {
      skip("noSchedule");
      continue;
    }
    const delayMs = scheduleDelayMs(delays, planned.plan, now);
    if (delayMs == null) {
      skip("noDelay");
      continue;
    }
    const at = place(planned, delayMs, now, DWELL_MS[modeOf(planned.routeId)]);
    if (!at) {
      skip("outsideTrip");
      continue;
    }
    if (!at.onShape) chords++;
    trips++;
    vehicles.push({
      ...at,
      vehicleId: null,
      source: "trip",
      routeId: planned.routeId,
      shapeId: planned.shapeId,
      tripId,
      delayMs,
      serviceDate,
    });
  }
  console.info(
    getTimestamp(),
    `scheduled positions: ${vehicles.length} placed ` +
      `(${anchors} anchored to their own last fix — ${standings} of them standing still — ` +
      `${trips} from stop predictions with no vehicle, ` +
      `${chords} on a chord) ` +
      `[skipped ${Object.entries(skipped)
        .filter(([, count]) => count > 0)
        .map(([reason, count]) => `${reason} ${count}`)
        .join(", ")}] in ${Date.now() - started}ms`,
  );
  return {
    at: new Date(now).toISOString(),
    ended,
    layover,
    unschedulable,
    vehicles,
    skipped,
  };
}

let pending: Promise<ScheduledPositions> | null = null;

/** Recomputed on a loop: the work is local but heavy, so a cold request would pay it all. Starts a little
 *  after boot, once the vehicle poller has a feed to anchor against. */
export function startScheduledPolling(): void {
  pollForever(
    "scheduled positions",
    CACHE_MS,
    () => getScheduledPositions(),
    8_000,
  );
}

export async function getScheduledPositions(): Promise<ScheduledPositions> {
  const hit = cache.get(CACHE_KEY) as ScheduledPositions | null;
  if (hit) return hit;
  if (pending) return pending;
  pending = compute(Date.now())
    .then((value) => {
      cache.put(CACHE_KEY, value, CACHE_MS);
      return value;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  cache.clear();
  planCache.clear();
  chainCache.clear();
  legCache.clear();
});

// Sizes for /api/debug/memory.
registerCache("scheduled-positions", cache);
registerMap("scheduled-positions.planCache", planCache);
registerMap("scheduled-positions.chainCache", chainCache);
registerMap("scheduled-positions.legCache", legCache);
registerMap("scheduled-positions.lastFix", lastFix);
registerMap("scheduled-positions.parkedAt", parkedAt);
