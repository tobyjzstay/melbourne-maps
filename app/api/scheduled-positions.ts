import { getTripSchedule, shapePath } from "@/app/api/util";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import {
  getAllTripDelays,
  getTripStopDelays,
} from "@/app/api/gtfs/tripupdates/feed";
import { serviceDayOf } from "@/app/api/tram-index";
import { placeAlongPath } from "@/app/lib/along-shape";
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

/** WHERE EVERY NON-TRAM VEHICLE SHOULD BE, recomputed on the same beat as the tram estimates.
 *
 *  The tram sweep answers this from TramTracker. Nothing else has a TramTracker, so the timetable is the
 *  plan and GTFS-R's published delay is how far the run has slipped from it — see app/lib/
 *  scheduled-position.ts for that arithmetic, which is where the testable part lives. This module is the
 *  plumbing: read the feed, load each trip's schedule once, place the result on the trip's shape.
 *
 *  It exists because the feed's own positions are old. Measured live: the median fix age is 31s for a
 *  metro train, 99s for V/Line and 459s for a bus, and anything past VEHICLES.hideSeconds is not drawn at
 *  all — 377 buses and 30 trains were in that state when this was written, present in the data and
 *  absent from the map. */

export type ScheduledPosition = {
  bearing: number;
  /** The lateness applied, in ms — carried so the placement can be measured against the reported fix
   *  without re-deriving it. Positive is late. */
  delayMs: number;
  latitude: number;
  longitude: number;
  /** True when the position sits on the trip's own geometry rather than on the straight line between its
   *  two stops. A chord is the honest fallback where the shape can't be matched (a station coordinate
   *  more than MAX_STOP_OFFSET_METRES off the track, a loop matched at the wrong pass), but it is not the
   *  same claim, so it says which it is. */
  onShape: boolean;
  /** The route the trip belongs to — what the map needs to colour a marker for a trip no vehicle is
   *  reporting. Null when the schedule doesn't name one. */
  routeId: string | null;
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

function tripPlan(tripId: string, serviceDate: string): TripPlan {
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

/** The stand a schedule doesn't state, in ms — see planPosition, which explains why it is needed and
 *  which end of the leg it belongs at. Overridable so the figure can be swept against live fixes rather
 *  than guessed: TRAIN_DWELL_MS=30000 to try 30s. */
const DWELL_MS = Number(process.env.SCHEDULE_DWELL_MS ?? 25_000);

/** How long past its last scheduled arrival a run is given before the timetable is taken to mean it has
 *  finished. The map's own cutoff for a vehicle that has gone quiet, so the two agree on the allowance. */
const HIDE_MS = VEHICLES.hideSeconds * 1000;

/** Longest leg we will place a vehicle along. Generous, because this is not trams: a V/Line leg can be
 *  tens of kilometres, and rejecting it would leave regional trains unplaced for most of their run. */
const MAX_LEG_METRES = 200_000;

/** Place a planned trip at `now`, on its own geometry where the shape can be matched and on the chord
 *  between its two stops where it can't. Null when the schedule says nothing about this instant. */
function place(
  planned: NonNullable<TripPlan>,
  delayMs: number,
  now: number,
): {
  bearing: number;
  latitude: number;
  longitude: number;
  onShape: boolean;
} | null {
  const where = planPosition(planned.plan, delayMs, now, DWELL_MS);
  if (!where) return null;
  const from = planned.points.get(where.from.stopId);
  const to = planned.points.get(where.to.stopId);
  if (!from || !to) return null;
  const shape = planned.shapeId ? shapePath(planned.shapeId) : null;
  const onShape = shape
    ? placeAlongPath(
        shape.path,
        shape.cum,
        from,
        to,
        where.progress,
        MAX_LEG_METRES,
      )
    : null;
  if (onShape) return { ...onShape, onShape: true };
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
  const vehicles: ScheduledPosition[] = [];
  /** Vehicle ids whose run the timetable says is finished — see the planEnded check below. */
  const ended: string[] = [];
  /** Vehicle ids whose trip we have NO timetable for at all — see the noSchedule skip below. */
  const unschedulable: string[] = [];
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
  };
  let chords = 0;
  let trips = 0;
  /** Trips a vehicle entry already speaks for — including ones we skipped, so the trip-sourced pass
   *  below doesn't second-guess a tram (TramTracker's) or a trip whose span has ended. */
  const claimed = new Set<string>();
  for (const entity of feed?.entity ?? []) {
    const vehicle = entity.vehicle;
    const trip = vehicle?.trip;
    const vehicleId = vehicle?.vehicle?.id;
    const tripId = trip?.tripId;
    // Trams are TramTracker's: the sweep already places them from stop boards, which is a better source
    // than any timetable. This is for everything else.
    if (!vehicleId || !tripId || !trip?.startDate) {
      skip("noTrip");
      continue;
    }
    if (trip.routeId?.startsWith("aus:vic:vic-03")) {
      claimed.add(tripId);
      skip("tram");
      continue;
    }
    claimed.add(tripId);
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
    const at = place(planned, delayMs, now);
    if (!at) {
      skip("outsideTrip");
      continue;
    }
    if (!at.onShape) chords++;
    vehicles.push({
      ...at,
      vehicleId: String(vehicleId),
      source: "vehicle",
      routeId: planned.routeId,
      shapeId: planned.shapeId,
      tripId,
      delayMs,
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
    // Trams are TramTracker's, and the sweep places them from boards. Melbourne trip ids carry the
    // mode's code up front (01 V/Line, 02 metro, 03 tram; buses use other numbers), which is the only
    // thing to go on here — a trip-updates entry carries no route type.
    if (tripId.startsWith("03-")) {
      skip("tram");
      continue;
    }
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
    const at = place(planned, delayMs, now);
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
    });
  }
  console.info(
    getTimestamp(),
    `scheduled positions: ${vehicles.length} placed ` +
      `(${trips} from stop predictions with no vehicle, ${chords} on a chord) ` +
      `[skipped ${Object.entries(skipped)
        .filter(([, count]) => count > 0)
        .map(([reason, count]) => `${reason} ${count}`)
        .join(", ")}] in ${Date.now() - started}ms`,
  );
  return { at: new Date(now).toISOString(), ended, unschedulable, vehicles, skipped };
}

let pending: Promise<ScheduledPositions> | null = null;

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
