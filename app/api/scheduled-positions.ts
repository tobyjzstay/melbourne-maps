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
import cache from "memory-cache";

/** WHERE EVERY VEHICLE SHOULD BE, recomputed on the same beat as the tram estimates.
 *
 *  The timetable is the plan and GTFS-R's published delay is how far the run has slipped from it — see
 *  app/lib/
 *  scheduled-position.ts for that arithmetic, which is where the testable part lives. This module is the
 *  plumbing: read the feed, load each trip's schedule once, place the result on the trip's shape.
 *
 *  It exists because the feed's own positions are old. Measured live: the median fix age is 31s for a
 *  metro train, 99s for V/Line and 459s for a bus, and anything past VEHICLES.hideSeconds is not drawn at
 *  all — 377 buses and 30 trains were in that state when this was written, present in the data and
 *  absent from the map.
 *
 *  TRAMS ARE HERE TOO, as the SECOND of three sources rather than the first. TramTracker is better than
 *  any timetable — a median 125m against the reported fix's 318m — so where the sweep has placed a tram
 *  the merge keeps its estimate and drops ours (app/map/maps.tsx). This answers for the rest, and when
 *  TramTracker is unavailable that is the whole fleet: it went down on 29 Sep 2026 and the map held 81
 *  trams, the count the GTFS-R tram feed reports positions for, against the 472 tram trips the SAME
 *  feed was publishing stop predictions for. Those 391 are what this recovers. */

export type ScheduledPosition = {
  /** True when this was placed by carrying the vehicle's OWN last reported position forward, rather than
   *  from the timetable alone — see anchor(). Absent for a trip nothing reports, which has no position to
   *  carry, and for a fix too old, too far off the shape, or too far from the schedule to be lateness. */
  anchored?: boolean;
  /** NULL when nothing could say which way it faces. Not 0 — that is due north, a real heading, and a
   *  marker drawn pointing north because the geometry could not be read is a confident lie. Absent, the
   *  marker draws with no arrow at all (see renderBearingArrow). */
  bearing: number | null;
  /** The lateness applied, in ms — carried so the placement can be measured against the reported fix
   *  without re-deriving it. Positive is late. */
  delayMs: number;
  latitude: number;
  longitude: number;
  /** True when a live observation stands behind this placement, which is what the map draws SOLID.
   *
   *  What that means depends on the mode, because the placements differ. For an anchored one the fix is
   *  part of the position, so this says most of it is still there — the fix's weight has not yet halved
   *  (see ANCHOR_HALF_LIFE) — and the marker measures better than the raw fix it came from. A tram is
   *  not anchored (see the anchor call), so its position holds nothing of the fix and this says only
   *  that the tram is still being reported, inside VEHICLES.staleSeconds: we know it is running, we
   *  just decline to place it where the report says.
   *
   *  Everything else is a ghost: a decayed anchor is mostly timetable, a tram the feed has lost is
   *  unobserved, and a trip with no vehicle is nothing but timetable. */
  observed?: boolean;
  /** True when the position sits on the trip's own geometry rather than on the straight line between its
   *  two stops. A chord is the honest fallback where the shape can't be matched (a station coordinate
   *  more than MAX_STOP_OFFSET_METRES off the track, a loop matched at the wrong pass), but it is not the
   *  same claim, so it says which it is. */
  onShape: boolean;
  /** The route the trip belongs to — what the map needs to colour a marker for a trip no vehicle is
   *  reporting. Null when the schedule doesn't name one. */
  routeId: string | null;
  /** THE SERVICE DAY THIS PLACEMENT WAS COMPUTED AGAINST (YYYYMMDD) — the same one tripPlan read the
   *  timetable for, so it is already load-bearing: the position on screen came out of that day's plan.
   *
   *  Carried because a GHOST has no other way to be dated. The info panel resolves a run's service day
   *  to decide whether its stop list may be timed, and until now it could only read the GTFS-R trip
   *  descriptor's start_date — which a ghost, by definition, has no feed entity to carry. So every trip
   *  nothing is reporting opened on a full stop list with no times in it, which at a quiet hour is most
   *  of the fleet. */
  serviceDate: string;
  /** The shape the trip runs, so the map can tell which VARIANT this belongs to: a selected route shows
   *  the vehicles on its variant, and that test is a shape comparison. Without it a trip-sourced marker
   *  vanishes the moment any route is selected. */
  shapeId: string | null;
  /** Where the estimate came from. `vehicle` has a reported position to compare against, so the client
   *  draws the estimate only once that fix has gone stale. `trip` has none at all — GTFS-R is predicting
   *  the trip's stops while no vehicle reports running it — so there is nothing to compare and nothing
   *  else to draw. */
  source: "trip" | "vehicle";
  tripId: string;
  /** Null for a trip nothing is reporting: there is no vehicle to name. */
  vehicleId: string | null;
};

/** A trip's static half — its timetable as instants, its stop coordinates and its shape. Cached because
 *  none of it changes for the life of the trip, which is what makes this affordable: the DB is read once
 *  per trip rather than once per vehicle per cycle. Keyed by service date too, since a trip id recurs
 *  daily and its instants do not. */
type TripPlan = {
  plan: PlannedStop[];
  points: Map<string, { latitude: number; longitude: number }>;
  routeId: string | null;
  shapeId: string | null;
} | null;
const planCache = new Map<string, TripPlan>();
const PLAN_CACHE_LIMIT = 20_000;

/** Exported alongside `anchor` for the same reason: a harness needs a plan built exactly as the passes
 *  below build one. */
export function tripPlan(tripId: string, serviceDate: string): TripPlan {
  const key = `${tripId}|${serviceDate}`;
  const hit = planCache.get(key);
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
  if (planCache.size > PLAN_CACHE_LIMIT) planCache.clear();
  planCache.set(key, value);
  return value;
}

/** How close to an end of its own run a vehicle must be for standing still to read as PARKED rather
 *  than held. A tram terminus is a stub or a loop of a couple of hundred metres; this keeps it to the
 *  stop itself, so a tram held at a signal one stop out is not mistaken for one waiting out a layover. */
const TERMINUS_METRES = 150;

/** How long a tram must have sat in one place before that reads as a LAYOVER rather than a long red
 *  light. Two minutes, which no signal holds a tram for and no scheduled stand approaches. */
const PARKED_MIN_MS = 2 * 60_000;

/** How far a tram may drift and still count as not having moved. The same 50m standingStill uses, but
 *  measured against where it has BEEN PARKED rather than its previous fix — GPS wanders. */
const PARKED_SLACK_METRES = 50;

/** Where each tram has been sitting, and since when. */
const parkedAt = new Map<
  string,
  { latitude: number; longitude: number; since: number; tripId: string }
>();
const PARKED_LIMIT = 2_000;

/** How long this tram has been in one place, in ms — 0 the moment it moves, changes run, or is first
 *  seen somewhere.
 *
 *  Deliberately NOT standingStill, which compares a fix against the PREVIOUS fix. A tram's fixes arrive
 *  about every 90s while this recomputes every 15s, so on five cycles in six there is no new fix to
 *  compare and that test answers "not standing" — which for a hide rule means the marker blinks off and
 *  on as the cycles go by. Measured, exactly that: a layover list reading 0, 2, 0 on consecutive cycles
 *  for trams that had not moved an inch. Anchored to a POSITION instead, the answer holds still between
 *  fixes, because the position does. */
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

/** The layover verdict for one vehicle, exactly as the pass below makes it.
 *
 *  Exported so the archive harness can score it against TramTracker's own AtLayover for the same tram at
 *  the same instant. Carries the same module state as the live pass (parkedAt), so a replay must walk
 *  its instants in order, as the live pass walks its cycles. */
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

/** Is the vehicle sitting on one end of this run — its first stop or its last? */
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

/** The stand a schedule doesn't state, in ms, PER MODE — see planPosition, which explains why it is
 *  needed and which end of the leg it belongs at.
 *
 *  One constant for everything was the tram sweep's habit carried across, and it was tuned overnight on
 *  a handful of end-of-service runs. Re-swept against fresh daytime fixes, with the delay interpolated
 *  (see scheduleDelayMs), the medians came out:
 *
 *      dwell        0s     15s     25s     40s     60s     90s
 *      metro      395m    309m    293m    242m   *222m*   248m     n=405
 *      bus        322m    314m    298m   *295m*   294m    292m     n=581
 *      V/Line     738m    671m    638m    611m   *576m*   611m     n=148
 *
 *  So 60s for the two rail modes and 40s for buses, where the curve is flat enough that the figure
 *  barely matters (322m to 292m across the whole range — a bus's error is dominated by traffic between
 *  its many stops, not by how long it stands at them).
 *
 *  Part of what the rail figure absorbs is not a stand at all: every delay the metro feed publishes is a
 *  whole number of minutes, so if PTV floors them we understate lateness by ~30s on average and a larger
 *  dwell pulls the marker back. That is why it is tuned rather than reasoned, and why it is worth
 *  re-sweeping if the feed's resolution ever improves.
 *
 *  Each overridable, so the figures can be swept against live fixes rather than guessed. */
const DWELL_MS = {
  bus: Number(process.env.SCHEDULE_DWELL_BUS_MS ?? 40_000),
  metro: Number(process.env.SCHEDULE_DWELL_METRO_MS ?? 60_000),
  // The one figure in this table that has not been swept against placement error. 25s is what the table
  // began as — the tram sweep's habit, which is where it came from in the first place — and the bus row
  // above says a street mode barely cares (322m at 0s to 292m at 90s, the flattest of the three). Worth
  // sweeping the same way once the tram feed can be scored against something better than itself.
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

/** ANCHORING: how much of the gap between a vehicle's last reported position and where the schedule put
 *  it at that same instant is still worth carrying forward, given how long ago the fix was taken.
 *
 *  The timetable position is an absolute claim that throws the observation away. Advancing the
 *  OBSERVATION by the schedule's own progression keeps it — the same trick the tram sweep plays with
 *  planOffset and applyPositionDrift, which anchor a TramTracker plan to a reported fix and decay the
 *  correction as it ages (see driftGain).
 *
 *  `g0 · exp(-age / tau)`, with both numbers measured per mode rather than assumed. The residual's own
 *  autocorrelation was sampled live (836 residuals over 13 rounds, one vehicle followed across all of
 *  them) as a least-squares gain, g(lag) = Σ r(t)·r(t+lag) / Σ r(t)²:
 *
 *      lag          20s    40s    60s    90s   120s   180s   240s
 *      metro       0.41   0.56   0.47   0.25   0.27   0.35   0.13    |r| median 256m
 *      bus                0.83          0.70   0.60   0.48   0.49    |r| median 375m
 *      V/Line             0.98   0.95   0.88   0.94   0.89   0.82    |r| median 556m
 *
 *  Three different animals. A V/Line residual barely decays at all — its delays come from a median of 3
 *  published stops, so the schedule model is off by a persistent amount for the whole run and the
 *  observation stays worth its full weight. A bus decays cleanly, exp(-age/255s) fitting every bucket to
 *  within 0.03. Metro does not reach 1 even at the shortest lag, which is not decay but NOISE: every
 *  delay it publishes is a whole number of minutes, ±30s of rounding is ±500m at line speed, and that is
 *  the same size as the residual being measured. Only about half of it is real, so only about half is
 *  taken — which is exactly what a least-squares gain says to do.
 *
 *  Zero past ANCHOR_LIMIT_SECONDS, beyond which nothing was measured and the timetable stands alone.
 *
 *  AN EXPONENTIAL, and it was worth checking. Replaying five days of archived trams — 286,953 residuals,
 *  the only mode whose positions were ever archived — the autocorrelation came out 0.84 at 30s and 0.54
 *  at 300s, which decays more slowly than any exponential can: fitted at 60s it implies tau 254s, fitted
 *  at 300s, 487s. The tram drift curve reached the same conclusion about its own data and uses a power
 *  curve for it. So the same family was tried here, `g0·(1 − age/600)^k`, and scored on placement error
 *  against the next reported fix rather than on how well it fits a correlation:
 *
 *      p50/p90 m      exp (this)   k=0.5      k=1       k=2       k=3
 *      metro          164/633    170/629   167/629   164/636   165/644    n=527
 *      bus            126/404    124/391   127/397   125/400   132/408    n=597
 *      V/Line         280/764    283/755   290/764   320/833   339/901    n=206
 *
 *  Nothing to choose from it for metro or buses, and a clear loss for V/Line. The heavy tail is real but
 *  it only bites on OLD fixes, and these three modes rarely have one — the fix was a median 40s old when
 *  judged, where the two families barely differ. Trams show the tail because their fixes are old to begin
 *  with (median 99s). A mode-specific finding, not a general one, so this stays as it is. */
const ANCHOR = {
  bus: { g0: 0.95, tau: 255 },
  metro: { g0: 0.55, tau: 300 },
  // From the archived tram residuals cited below — 0.84 at 30s, 0.54 at 300s. Fitted at either end alone
  // an exponential wants tau 185s or 487s, so 300 splits them, and g0 sits near 1 because a tram's
  // shortest lag is genuinely that correlated (unlike metro's, which is half rounding noise). This is the
  // mode the exponential family fits worst — see the power-curve paragraph above — and the one where it
  // matters most, a tram's fix being old to begin with (median 98s, p90 480s, measured 29 Sep 2026).
  tram: { g0: 0.95, tau: 300 },
  vline: { g0: 1.0, tau: 900 },
} as const;

const ANCHOR_LIMIT_SECONDS = 600;

/** How long each mode's anchor takes to lose half its weight — `tau · ln 2`, so it follows the curve
 *  rather than being a second constant to keep in step. Past it the placement is more timetable than
 *  observation, which is where the map stops drawing it as one. Metro 208s and bus 177s land either side
 *  of the staleness gate the marker already swaps on; V/Line's 624s is past ANCHOR_LIMIT_SECONDS, so for
 *  V/Line every anchor that exists at all is one the map will present. */
const ANCHOR_HALF_LIFE = {
  bus: ANCHOR.bus.tau * Math.LN2,
  metro: ANCHOR.metro.tau * Math.LN2,
  tram: ANCHOR.tram.tau * Math.LN2,
  vline: ANCHOR.vline.tau * Math.LN2,
} as const;

/** Past this, a residual is not a vehicle running early or late — it is a fix about another run, another
 *  lap, or another vehicle, and carrying it forward would move the marker somewhere it has never been.
 *  Per mode because the scale of a legitimate disagreement is: V/Line stops are tens of kilometres apart
 *  where a bus's are hundreds of metres. */
const ANCHOR_MAX_METRES = {
  bus: 2_000,
  metro: 2_000,
  tram: 2_000,
  vline: 8_000,
} as const;

/** How far off its own shape a fix may be and still be taken as being about this run. */
const ANCHOR_MAX_OFFSET_METRES = 200;

/** STANDING STILL: slower than this between two consecutive reports, the vehicle was not going anywhere.
 *
 *  A SPEED rather than a distance, which is what the first cut of this was. Fifty metres between reports
 *  is only a threshold if you know how far apart the reports are — and that is the feed's business, not
 *  ours: it publishes every 19s for a metro train and every 29s for a bus, and a compute cycle may see
 *  either one or two of those intervals. Written as a distance with a 30s floor, the same fleet came out
 *  as 254 standing vehicles on one cycle and 6 on the next. The figure is the same 50m over 30s, divided
 *  out: 1.67 m/s, about 6 km/h, slower than a brisk walk. The floor stays, small, so a short interval
 *  isn't asked to divide GPS jitter into a speed.
 *
 *  This is the one thing the timetable cannot know. Anchoring advances the marker by the schedule's own
 *  progression, and the schedule always believes the vehicle is moving — so a train held at a signal or a
 *  bus dwelling at a stop gets walked up the route while it stands there. The gain does not save it: that
 *  decays the OBSERVED OFFSET, not the advance. Measured against the next reported fix, a stopped
 *  vehicle's own last position was a median 0m out for metro and 6m for a bus, where the advanced estimate
 *  was 443m and 234m — and that state is 12% of metro observations and 21% of a bus's.
 *
 *  TramTracker gives the sweep this for free (its boards re-predict every stop, so a held tram's whole
 *  plan slips), which is why the tram estimates could be promoted without it. */
const STOPPED_SPEED_MS = 50 / 30;
const STOPPED_MIN_GAP_SECONDS = 10;

/** The last position we saw each vehicle report, so a cycle can tell whether it has moved since.
 *
 *  Replaced only when the feed's timestamp ADVANCES: a repeated fix must not overwrite the older
 *  reference, or there would be nothing left to compare against. */
const lastFix = new Map<
  string,
  { at: number; latitude: number; longitude: number }
>();
const LAST_FIX_LIMIT = 20_000;

/** Whether this vehicle's own reports say it is standing still — and remember this fix for next time.
 *  False when there is nothing to compare against yet, which is the honest answer for a vehicle we have
 *  only seen once. */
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

/** Exported for the measurement harnesses and its own tests — the curve is fitted to live data, so it
 *  is worth pinning against accidental edits. */
export function anchorGain(
  mode: keyof typeof ANCHOR,
  ageSeconds: number,
): number {
  if (ageSeconds >= ANCHOR_LIMIT_SECONDS) return 0;
  const { g0, tau } = ANCHOR[mode];
  return g0 * Math.exp(-Math.max(0, ageSeconds) / tau);
}

const chainCache = new Map<string, string[]>();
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

/** Place a planned trip at `now`, on its own geometry where the shape can be matched and on the chord
 *  between its two stops where it can't. Null when the schedule says nothing about this instant. */
/** A leg's stretch of its shape, memoised by (shape, stop pair).
 *
 *  legAlongPath projects both stops onto the path, which walks the whole geometry — and the passes below
 *  ask for the same legs over and over: once per vehicle for its own placement, twice more to anchor it,
 *  and again for every other vehicle on the same leg. Unmemoised that cost 12s of a 15s recompute.
 *  Stop coordinates and shapes don't move, so the answer is a constant. */
const legCache = new Map<string, { from: number; metres: number } | null>();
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

/** Where along the shape the schedule puts this trip at `at`, in metres from the shape's start. Null
 *  when the plan says nothing about that instant, or when the leg can't be found on the geometry. */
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

/**
 * ANCHOR AND ADVANCE: the vehicle's last reported position, carried forward by the schedule's own
 * progression since that report, instead of the timetable's absolute claim about where it is now.
 *
 * Both positions are reduced to a distance along the shape, which makes the whole thing one
 * subtraction: the fix said the vehicle was `residual` metres further along than the schedule had it at
 * that instant, so it probably still is — `anchorGain` says how much of that to believe by now.
 *
 * Declines (null) when there is nothing trustworthy to anchor to: no shape to measure along, a fix that
 * doesn't sit near this run's geometry, a disagreement too large to be lateness (see ANCHOR_MAX_METRES),
 * or a fix so old its residual has decayed to nothing. The caller then draws the timetable position,
 * which is what it drew before this existed.
 */
/** Exported so a harness can score it against the next reported fix without re-implementing it. */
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
    // No `?? 0`. bearingAtDistance returns null for a path it cannot take a tangent from (a
    // zero-length segment, a point past the end), and coercing that to 0 pointed the marker due north
    // while claiming the same confidence as a measured heading.
    bearing: bearingAtDistance(shape.path, shape.cum, along),
    latitude: point.latitude,
    longitude: point.longitude,
  };
}

/** Does the vehicle's own reported position CORROBORATE the estimate we drew from its timetable?
 *
 *  The sweep asks this of every tram each cycle to decide whether to draw it solid, and this asks it of
 *  the same fix by the same rules (fixCorroborates) — the only difference is where "what we said" comes
 *  from. The sweep keeps a trail of the positions it published; here the estimate is a function of the
 *  plan, so re-running it at the fix's own instant gives the same thing. That comparison is the one that
 *  matters: judging a fix against where the marker is NOW would mostly measure the feed's lag.
 *
 *  Nothing about the POSITION rests on this — a tram is placed from its timetable either way. */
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

/** The fix's own instant, in seconds. */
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
    // Identical arithmetic to placeAlongPath, reading the memoised leg instead of re-projecting both
    // stops onto the geometry for every vehicle.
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
  // The chord between the two stops. Off the line, but on the leg — and the marker says which by
  // carrying onShape: false.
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
/** In step with the tram positions and the client's poll: asking faster returns the same answer. */
const CACHE_MS = 15_000;

export type ScheduledPositions = {
  at: string;
  /** Vehicles whose run has ENDED on the timetable (last arrival more than hideSeconds behind us, after
   *  allowing for known lateness). Not positions — the opposite: the map drops a marker that is both on
   *  this list and no longer reporting, which is the only way it can tell a finished run from a quiet
   *  one when the trip carries no shape to derive an end from. */
  ended: string[];
  /** Trams the map should treat as parked: standing on one end of the run they claim, which is what
   *  TramTracker's AtLayover said outright. Hidden unless selected, like the sweep's own layovers. */
  layover: string[];
  /** Why a vehicle got no position, for the log line — the same shape as the tram sweep's tally. */
  skipped: Record<string, number>;
  /** Vehicles whose trip has no timetable in the static feed, so nothing here can date their run: no
   *  plan, and (no trip) no shape to take a duration from. The map falls back to the age of their last
   *  fix for these, having nothing else. */
  unschedulable: string[];
  vehicles: ScheduledPosition[];
};

async function compute(now: number): Promise<ScheduledPositions> {
  const started = Date.now();
  const feed = getLatestFeed();
  // NO POSITIONS, NO GHOSTS. Every trip-sourced estimate below rests on "nothing is reporting a position
  // for this trip", and that is only a fact when we HAVE the positions. With an empty feed nothing gets
  // claimed and the trip pass draws the entire day's predicted trips at once — 1417 ghosts in the seconds
  // after a restart, before the poller's first response landed, every one of them a train or bus that is
  // either not running or already on the map. The vehicle pass is equally empty in that state, so
  // returning early withholds nothing that isn't missing anyway.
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
  /** Vehicle ids whose run the timetable says is finished — see the planEnded check below. */
  const ended: string[] = [];
  /** Vehicle ids whose trip we have NO timetable for at all — see the noSchedule skip below. */
  const unschedulable: string[] = [];
  /** Trams standing at one end of the run they claim — see the layover skip below. */
  const layover: string[] = [];
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  let chords = 0;
  let trips = 0;
  /** How many were placed from their own last position rather than the timetable alone. */
  let anchors = 0;
  /** ...and how many of those their own reports said were standing still, so were not advanced. */
  let standings = 0;
  /** Trips a vehicle entry already speaks for — including ones we skipped, so the trip-sourced pass
   *  below doesn't second-guess a trip whose span has ended. */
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
    // ...and the REST OF THIS VEHICLE'S CHAIN. A GTFS block is one train's consecutive services, so a
    // trip further along it cannot have anything running it yet: this train has to finish the one it is
    // on first, and no other train is booked for it. GTFS-R predicts those stops regardless — it is
    // publishing the run's timetable, not a sighting — so the trip pass below would place the next leg
    // from its own schedule and draw a second train for a service that has not started.
    //
    // The tunnel through-runnings are the clearest case, and the reason this is keyed on the block
    // rather than on the trip: block 10614 chains 02-SUY--1-T2-Z011 to 02-CBE--1-T2-C420, ONE train that
    // changes route and headsign at Town Hall. While it is still inbound from Sunbury, the Cranbourne
    // leg's predictions are already flowing, and its timetable position is on the far side of the city.
    //
    // Trips BEHIND the vehicle in the chain are claimed too, which costs nothing: it has finished them,
    // so their plan has ended and the pass would decline them anyway.
    for (const chained of blockChain(tripId)) claimed.add(chained);
    const planned = tripPlan(tripId, trip.startDate);
    if (!planned) {
      // NO TIMETABLE FOR THIS TRIP AT ALL. PTV publishes some runs under a live-only trip id absent from
      // the static feed — the Sunbury HCMTs of 18 Sep 2026, ids like
      // `vic:02SUY:_:R:vpt._Sunbury_Z358_20260917`, for which no static Sunbury trip departs at that
      // time in any service period, so resolveTripId rightly declines to guess one. Reported because it
      // is the one thing the map cannot work out for itself: with no plan there is no end to reach, and
      // with no trip there is no shape to derive one from either. See the gate in vehicles.tsx.
      unschedulable.push(String(vehicleId));
      skip("noSchedule");
      continue;
    }
    const mode = modeOf(planned.routeId);
    // The vehicle's OWN last position, carried forward, in preference to the timetable's absolute claim
    // — see anchor(). Only where it reports one and the two can be compared along the same geometry;
    // otherwise the timetable position stands, which is what this drew before.
    const fix =
      vehicle?.position?.latitude != null &&
      vehicle.position.longitude != null &&
      timestampOf(vehicle) != null
        ? {
            at: timestampOf(vehicle)! * 1000,
            // Carried for the wrong-leg test in fixSupports. The tram feed states a heading; anchoring
            // never looked at one, which is why this wasn't here before.
            bearing: vehicle.position.bearing ?? null,
            latitude: vehicle.position.latitude,
            longitude: vehicle.position.longitude,
          }
        : null;
    // Judged every cycle, and remembered for the next one. The verdict expires with the fix it rests on:
    // past staleSeconds we no longer know whether the vehicle is still standing, so normal anchoring
    // resumes rather than pinning the marker to an old position indefinitely.
    // Only asked where it can be acted on: this verdict feeds anchoring, and a tram is not anchored (see
    // below). A parked tram is a different question, asked differently — see parkedFor.
    const standing =
      !!fix &&
      mode !== "tram" &&
      standingStill(String(vehicleId), fix) &&
      (now - fix.at) / 1000 <= VEHICLES.staleSeconds;
    // PARKED AT A TERMINUS — not running anything yet, or not any more.
    //
    // TramTracker said this outright (AtLayover, ~8% of the fleet at any moment, every one of them on a
    // terminus) and the map hides those unless they are the selection: a marker for a tram that is not
    // going anywhere is clutter stacked on the ends of routes. Nothing in GTFS-R says it, so it is
    // inferred from the two things that are observable — the tram has not moved for PARKED_MIN_MS, and
    // it is sitting on one end of the run it claims.
    //
    // Reported rather than placed, and checked before the delay and span gates below, because the state
    // it describes is exactly the one those gates decline to place: a tram waiting out the minutes
    // before its next run leaves `planPosition` with nothing to say, and the map then draws its raw fix
    // — the clutter this exists to remove.
    //
    // Trams only. The other modes have TramTracker's flag neither way, and a stationary train at a
    // platform is a train on a run, not one parked between them.
    //
    // SCORED AGAINST THE ARCHIVE (11 Sep PM peak and 12 Sep AM peak; truth = whether the tram was still
    // within 100m five minutes later): precision 84% and 82%, recall 39% and 30%. So four hides in five
    // are of a tram that really is going nowhere, and it misses most of them — which is the right way
    // round, a missed layover being a marker that stays on the map rather than one that vanishes from it.
    //
    // It is NOT TramTracker's flag, and the archive says so plainly: TramTracker called 278 tram-instants
    // AtLayover in one window and this agreed on 32. Its flag means the narrower thing it says — parked
    // at the ORIGIN of the run it is about to start — while this covers either end, so a tram sitting out
    // its break at the far terminus counts here and not there. Both answer the question the map asks,
    // which is whether to draw a marker for a tram that is not going anywhere.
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
    // How late the run is. Null means GTFS-R has published nothing about this trip, and a pure-timetable
    // position is a claim about the schedule rather than about the vehicle — so we decline rather than
    // assume it is on time.
    const delayMs = scheduleDelayMs(
      await getTripStopDelays(tripId),
      planned.plan,
      now,
    );
    // THE RUN IS OVER, on its own stop_times plus whatever lateness we know about. Reported here rather
    // than merely skipped: it is the only positive end-of-service signal either side has, and the map
    // needs it. Its own cutoff derives an end from the shape's duration, so a trip whose shape doesn't
    // resolve has no end at all and its marker could never be dropped — see planEnded. Checked before
    // the delay gate below so a trip GTFS-R has stopped publishing (exactly what happens as a service
    // finishes) still gets an answer, with the timetable alone standing in for the lateness.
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
    // NOT FOR TRAMS: their marker is the prediction, full stop.
    //
    // Anchoring pulls the estimate onto the reported fix the moment one lands and lets it decay back
    // towards the timetable as that fix ages (ANCHOR, tau 300s here). For the three modes it was
    // measured on that is a clear win. On a tram it is visible as a marker that alternates: watched
    // live, tram 6053's estimate sat 2m from its fix the cycle one arrived and had walked 243m away by
    // the time the next one did, then snapped back. To a reader that is the tram jumping between two
    // places, and there is no way to tell which of them is the claim.
    //
    // A tram is the one mode where the fix does not earn that. Its fixes are old before they arrive
    // (median 98s, p90 480s), so the residual is measured at an instant well behind the marker; and the
    // feed's vehicle-to-trip binding is the one the sweep exists to overrule — of 46 disagreements it
    // could judge, TramTracker's trip was supported 22 times and the feed's not once. A residual off a
    // fix that may belong to another run is not a correction. Route 30 is where this is plainest: its
    // trams are tagged with the reverse leg, so each new fix yanked the marker to the far end of the
    // route and the schedule walked it back.
    //
    // So a tram is placed from its timetable and the delay GTFS-R publishes for it, which moves the way
    // a tram moves. Where there is no delay to apply the vehicle isn't placed here at all (see the
    // noDelay skip above) and the map falls back to the reported fix — "not enough information" being
    // the one case the raw position is still the best thing to draw.
    const anchored =
      fix && mode !== "tram"
        ? anchor(planned, delayMs, now, DWELL_MS[mode], mode, fix, standing)
        : null;
    if (anchored) anchors++;
    if (standing) standings++;
    // SOLID OR GHOST. For the anchored modes the fix is IN the position, so the question is how much of
    // it is left: solid while its weight has not yet halved.
    //
    // A tram's position holds none of the fix, so the question is the one the sweep already asks of a
    // TramTracker estimate — is anything trustworthy SEEING this tram? — and the answer is the same
    // test, fixCorroborates: fresh, not pointing the other way, not off on another street, and not so
    // far along as to condemn the estimate rather than support it. Freshness alone is not it, and route
    // 30 is why: its trams are tagged with the reverse leg, so their fixes are perfectly recent and
    // worth nothing, and a marker drawn solid on one claims corroboration it has not got.
    const observed =
      mode === "tram"
        ? !!fix && fixSupports(planned, delayMs, DWELL_MS[mode], fix, now)
        : !!anchored &&
          !!fix &&
          (now - fix.at) / 1000 <= ANCHOR_HALF_LIFE[mode];
    vehicles.push({
      ...at,
      ...(anchored ? { ...anchored, anchored: true } : {}),
      // Outside the anchored spread: a tram earns this without being anchored at all.
      ...(observed ? { observed: true } : {}),
      vehicleId: String(vehicleId),
      source: "vehicle",
      routeId: planned.routeId,
      shapeId: planned.shapeId,
      tripId,
      delayMs,
      // The descriptor's own day — the one tripPlan was given above.
      serviceDate: trip.startDate,
    });
  }

  // ── Trips nothing is reporting a position for ──────────────────────────────
  // GTFS-R predicts the stops of more trips than its vehicles account for — 131 trip-updates against 86
  // metro vehicles, 333 against 306 buses. Those trips are running (something is publishing predictions
  // for their stops) with no position to draw, so the schedule is the only thing that can place them and
  // there is nothing to weigh it against. Drawn unconditionally, therefore, where a vehicle-sourced
  // estimate waits for its fix to go stale.
  const serviceDate = serviceDayOf(now);
  for (const [tripId, delays] of await getAllTripDelays()) {
    if (claimed.has(tripId)) continue;
    // The current service day, since the index keeps delays rather than the descriptor they arrived
    // with. serviceDayOf puts the boundary at 03:00, so a trip still running after midnight is dated
    // to the day it started.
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

/** Recompute on a loop rather than on demand. The work is local — the whole non-tram fleet walked
 *  against its timetable — so a cold request pays the lot; kept warm, it is a cache read. Runs a little
 *  after boot so the vehicle poller has landed a feed to anchor against. */
export function startScheduledPolling(): void {
  pollForever(
    "scheduled positions",
    CACHE_MS,
    () => getScheduledPositions(),
    8_000,
  );
}

/** The current answer, recomputed at most every CACHE_MS and shared by concurrent callers. */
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
