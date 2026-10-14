export const dynamic = "force-dynamic";

import {
  getRouteVariants,
  getShapeTrips,
  getStopNames,
  stopTimesForTrip,
  tripExists,
} from "@/app/api/util";
import { getAllTripDelays } from "@/app/api/gtfs/tripupdates/feed";
import { getAppRoutes } from "@/app/api/util";
import { tripPlan } from "@/app/api/scheduled-positions";
import { vehicleSnapshot } from "@/app/api/vehicles/snapshot";
import { gtfsLocalToUtcIso } from "@/app/lib/gtfs";
import { serviceDayOf } from "@/app/api/tram-index";
import type { StopDelay } from "@/app/api/gtfs/tripupdates/feed";
import type { RouteId } from "@/generated/route-ids";
import type { VehicleRecord } from "@/types/vehicles";

// Data behind the trip-assignment debug view: WHICH TRIP EACH VEHICLE IS ON, where that assignment came
// from, and how the trip's timetable compares with what the feed is predicting for it.
//
// It used to be about TramTracker: the fleet table was sweep rows with a match score, and the chart drew
// TramTracker's predicted stop times against the scheduled trips to make a bad MATCH look wrong. There is
// no matching left to score. Every marker's trip id is stated by GTFS-R — the vehicle descriptor for a
// reported or timetable-placed vehicle, the TripUpdate's own id for a ghost — and nothing in the app
// searches for a trip to attach to a vehicle (the one exception, resolveTripId, substitutes only on a
// unique static match and leaves no trace by design).
//
// So the question this answers changed from "is the match right" to "does the assignment hold up":
//
//  · Does the trip exist in the static feed at all? A live-only id has no timetable, no stops and no
//    shape, which is the one thing the map cannot work around.
//  · Does it have a plan for the service date the feed stated? An id that exists but is not running today
//    is the stale-static case resolveTripId tries and sometimes fails to repair.
//  · Does the feed's own prediction for that trip agree with the timetable? That is the delay, per stop
//    where the feed gives one, and it is what the chart draws.
//
// Two halves, as before, because they answer different questions. `fleet` is every live vehicle with the
// strength of its assignment — the triage list, which route to look at. `chart` is one route in detail.
//
// No archive half: this is about what is running now. History lives in the recorded-runs views.

type Point = [number, number]; // [epoch ms, axis index]

/** How far either side of now the chart reaches. */
const WINDOW_BEFORE_MS = 20 * 60_000;
const WINDOW_AFTER_MS = 60 * 60_000;
/** How many upcoming calls a fleet row carries. Enough to see where it is going, not a timeline. */
const NEXT_CALLS = 3;
/** How many rows the triage list returns.
 *
 *  It is sorted weakest-first and read from the top, and the whole fleet with its upcoming calls is
 *  576 KB — most of it rows that are running to time and say so in one word. `?all=1` lifts it. */
const FLEET_LIMIT = 250;

type Call = {
  name: string;
  /** Epoch ms the feed implies: scheduled + the delay it states for this stop (or the trip's). */
  predicted: number | null;
  /** Epoch ms from the timetable. */
  scheduled: number;
  seq: number;
};

type FleetRow = {
  anchored: boolean;
  /** The call it is between, by the timetable — where the vehicle SHOULD be now. */
  atStop: string | null;
  delayMs: number | null;
  ended: boolean;
  fixAgeSec: number | null;
  id: string;
  next: Call[];
  observed: boolean;
  parked: boolean;
  /** Null when the trip has no plan for its service date — nothing to count. */
  planStops: number | null;
  /** How many of the trip's stops the feed carries a prediction for. 0 means trip-level delay only. */
  predictedStops: number;
  routeId: string | null;
  /** Which pass placed it: a reported fix, the timetable, or a trip with no vehicle on it (a ghost). */
  source: string;
  startDate: string | null;
  startTime: string | null;
  tripId: string | null;
  /** The trip id is in the static feed. */
  tripKnown: boolean;
  /** It has a timetable for the service date the feed stated — i.e. it runs today. */
  tripToday: boolean;
  unschedulable: boolean;
};

/** The delay the feed states at a stop, preferring the stop's own over the trip's. Seconds → ms. */
function delayAt(
  delays: StopDelay[] | undefined,
  seq: number,
  fallbackMs: number | null,
): number | null {
  const hit = delays?.find((d) => d.stopSequence === seq);
  if (hit?.delay != null) return hit.delay * 1_000;
  return fallbackMs;
}

function fleetRow(
  record: VehicleRecord,
  delays: Map<string, StopDelay[]>,
  names: Map<string, string>,
  now: number,
): FleetRow {
  const tripId = record.tripId ?? null;
  const serviceDate = record.startDate ?? serviceDayOf(now);
  const plan = tripId ? tripPlan(tripId, serviceDate) : null;
  const stopDelays = tripId ? delays.get(tripId) : undefined;
  const delayMs = record.delayMs ?? null;

  const calls: Call[] = (plan?.plan ?? []).map((stop) => ({
    name: names.get(stop.stopId) ?? stop.stopId,
    scheduled: stop.depart,
    predicted: (() => {
      const shift = delayAt(stopDelays, stop.seq, delayMs);
      return shift == null ? null : stop.depart + shift;
    })(),
    seq: stop.seq,
  }));
  // Where it should be: the last call whose predicted (else scheduled) time has passed.
  const passed = calls.filter((call) => (call.predicted ?? call.scheduled) <= now);
  const ahead = calls.filter((call) => (call.predicted ?? call.scheduled) > now);

  return {
    anchored: !!record.anchored,
    atStop: passed.length ? passed[passed.length - 1].name : null,
    delayMs,
    ended: !!record.placement.ended,
    fixAgeSec:
      record.reportedAt == null
        ? null
        : Math.round(now / 1_000 - record.reportedAt),
    id: record.id,
    next: ahead.slice(0, NEXT_CALLS),
    observed: !!record.observed,
    parked: !!record.placement.parked,
    predictedStops: stopDelays?.length ?? 0,
    planStops: plan ? plan.plan.length : null,
    routeId: record.meta.routeId ?? null,
    source: record.placement.source,
    startDate: record.startDate ?? null,
    startTime: record.startTime ?? null,
    tripId,
    tripKnown: tripId ? tripExists(tripId) : false,
    tripToday: !!plan,
    unschedulable: !!record.placement.unschedulable,
  };
}

/** Weakest assignment first, so the row worth plotting is at the top.
 *
 *  The order IS the triage: an id the static feed has never heard of is the worst case (no stops, no
 *  shape, nothing to draw), then one that exists but is not running today, then one nothing can be
 *  placed from, then whatever is running furthest from its timetable. */
function weakestFirst(a: FleetRow, b: FleetRow): number {
  const rank = (row: FleetRow) =>
    !row.tripKnown ? 0 : !row.tripToday ? 1 : row.unschedulable ? 2 : 3;
  return (
    rank(a) - rank(b) ||
    Math.abs(b.delayMs ?? 0) - Math.abs(a.delayMs ?? 0) ||
    a.id.localeCompare(b.id)
  );
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const routeId = params.get("route_id") as RouteId | null;
  const now = Date.now();

  const [snapshot, delays] = await Promise.all([
    vehicleSnapshot(),
    getAllTripDelays(),
  ]);
  const names = getStopNames();
  const ranked = [...snapshot.byId.values()]
    .map((record) => fleetRow(record, delays, names, now))
    .sort(weakestFirst);
  const fleet = params.get("all") === "1" ? ranked : ranked.slice(0, FLEET_LIMIT);

  // The routes something is actually on, for the picker — there is no point offering the other thousand.
  // The routes something is actually on, each with its MODE, so the picker can be split in two: there
  // are 350-odd of them and three different route "1"s (a tram, a bus, a regional bus).
  const described = new Map(
    getAppRoutes([...snapshot.byRoute.keys()]).map((route) => [
      String(route.id),
      {
        feed: route.feed ?? null,
        // Both, because the short name is not unique and the long one says why: V/Line's short_name is
        // the CORRIDOR, so the Swan Hill line and the Bendigo line are both "Bendigo", and only
        // long_name ("Swan Hill - Melbourne via Bendigo") tells them apart.
        longName: route.longName || null,
        name: route.shortName || route.longName || String(route.id),
      },
    ]),
  );
  const routes = [...snapshot.byRoute]
    .map(([id, records]) => ({
      feed: described.get(id)?.feed ?? null,
      id,
      longName: described.get(id)?.longName ?? null,
      name: described.get(id)?.name ?? id,
      vehicles: records.length,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

  // `total` so the page can say what it is NOT showing rather than implying the fleet is 250 vehicles.
  const total = ranked.length;
  if (!routeId) return Response.json({ fleet, now, routes, total, chart: null });

  // ── The chart ────────────────────────────────────────────────────────────────
  //
  // A time–space (Marey) chart of one route, both directions on one axis: time across, stop order down.
  // Every trip scheduled in the window is a faint line; every live vehicle is a thick one drawn from the
  // feed's OWN predictions for its trip, with its assigned trip's scheduled line dashed in the same
  // colour. A vehicle running to time sits on its own dashed line.
  //
  // The axis is the MAIN pattern's own stop order, not a merge of every variant's: a merged axis put
  // route 30's "Central Pier" at both ends, so a stop matched by name landed on whichever came first. The
  // cost is that a stop no main pattern serves has no row and its calls are counted in `offAxis` rather
  // than bent onto a row that does not mean them.
  const spineOf = (direction: number): string[] => {
    const variants = getRouteVariants(routeId, direction);
    const main = variants.find((variant) => variant.isMain) ?? variants[0];
    return main ? stopTimesForTrip(main.tripId).map((stop) => stop.stopId) : [];
  };
  const outSpine = spineOf(0);
  const inSpine = spineOf(1);
  const axisStops = outSpine.length > 0 ? outSpine : inSpine;
  if (axisStops.length === 0)
    return Response.json({
      fleet,
      now,
      routes,
      chart: null,
      error: `No stop pattern for ${routeId}`,
      total,
    });

  // ONE axis of places shared by both directions: the outbound order sets it and an inbound stop takes
  // the row of the same PLACE. So an outbound vehicle runs down the chart, an inbound one back up it, and
  // a turnaround is the V between. By name as well as by id because the two directions carry different
  // stop records for one physical stop — without it a return leg has nothing to plot against.
  const rowById = new Map<string, number>();
  const rowByName = new Map<string, number>();
  axisStops.forEach((stopId, index) => {
    if (!rowById.has(stopId)) rowById.set(stopId, index);
    const name = names.get(stopId);
    if (name && !rowByName.has(name)) rowByName.set(name, index);
  });
  let offAxis = 0;
  const rowOf = (stopId: string): number | null => {
    const name = names.get(stopId);
    return rowById.get(stopId) ?? (name ? rowByName.get(name) : undefined) ?? null;
  };

  const variants = [
    ...getRouteVariants(routeId, 0).map((variant) => ({ ...variant, dir: 0 })),
    ...getRouteVariants(routeId, 1).map((variant) => ({ ...variant, dir: 1 })),
  ];

  // Today's scheduled trips as polylines. Gathered at BOTH ends of the window because getShapeTrips
  // answers "this service day", and a window reaching back over midnight straddles two of them.
  const trips: { pattern: number; pts: Point[]; tripId: string }[] = [];
  const seen = new Set<string>();
  for (const variant of variants)
    for (const anchor of [now - WINDOW_BEFORE_MS, now])
      for (const trip of getShapeTrips(variant.shapeId, {
        now: new Date(anchor),
        limit: 400,
      })) {
        const key = `${trip.serviceDate}|${trip.tripId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const pts: Point[] = [];
        // Counted per trip and added only if the trip is KEPT: trips are gathered for a whole service
        // day and most are then clipped away, so counting as we go reported the drops of lines nobody
        // ever saw (1,060 of them on route 58, against 20 trips drawn).
        let dropped = 0;
        for (const stop of stopTimesForTrip(trip.tripId)) {
          const index = rowOf(stop.stopId);
          if (index == null) {
            dropped++;
            continue;
          }
          const iso = gtfsLocalToUtcIso(trip.serviceDate, stop.time);
          if (iso) pts.push([Date.parse(iso), index]);
        }
        if (pts.length < 2) continue;
        if (
          pts[pts.length - 1][0] < now - WINDOW_BEFORE_MS ||
          pts[0][0] > now + WINDOW_AFTER_MS
        )
          continue;
        offAxis += dropped;
        trips.push({ pattern: variant.pattern, pts, tripId: trip.tripId });
      }

  // The vehicles, on the same axis, from the FEED's predictions for the trip each one is on: the
  // timetable shifted by the delay the feed states, per stop where it states one and trip-wide otherwise.
  // A vehicle whose trip has no plan contributes no line — there is nothing to shift — and says so in the
  // table instead.
  const patternOfTrip = new Map(trips.map((trip) => [trip.tripId, trip.pattern]));
  const vehicles = (snapshot.byRoute.get(routeId) ?? [])
    .map((record) => {
      const tripId = record.tripId ?? null;
      const plan = tripId
        ? tripPlan(tripId, record.startDate ?? serviceDayOf(now))
        : null;
      const stopDelays = tripId ? delays.get(tripId) : undefined;
      const pts: Point[] = [];
      for (const stop of plan?.plan ?? []) {
        const index = rowOf(stop.stopId);
        if (index == null) {
          offAxis++;
          continue;
        }
        const shift = delayAt(stopDelays, stop.seq, record.delayMs ?? null);
        pts.push([stop.depart + (shift ?? 0), index]);
      }
      return {
        id: record.id,
        pattern: tripId ? (patternOfTrip.get(tripId) ?? null) : null,
        predictedStops: stopDelays?.length ?? 0,
        pts,
        source: record.placement.source,
        tripId,
      };
    })
    .filter((vehicle) => vehicle.pts.length >= 2)
    .sort((a, b) => (a.pts[0]?.[0] ?? 0) - (b.pts[0]?.[0] ?? 0));

  return Response.json({
    fleet,
    now,
    routes,
    total,
    chart: {
      axisLength: axisStops.length,
      axisNames: axisStops.map((stopId) => names.get(stopId) ?? stopId),
      // Whether the route HAS a second direction. The City Circle doesn't — one loop, one direction.
      bothDirections: outSpine.length > 0 && inSpine.length > 0,
      offAxis,
      routeId,
      routeName: described.get(routeId)?.name ?? routeId,
      trips,
      variants,
      vehicles,
      windowFrom: now - WINDOW_BEFORE_MS,
      windowTo: now + WINDOW_AFTER_MS,
    },
  });
}
