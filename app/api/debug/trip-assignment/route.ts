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

// Data behind the trip-assignment debug view: which trip each vehicle is on, where that came from, and
// how the trip's timetable compares with the feed's prediction for it. Every marker's trip id is stated
// by GTFS-R (the vehicle descriptor, or a ghost's TripUpdate id); nothing searches for a trip to attach,
// bar resolveTripId's unique-static-match substitution. So the question is whether the assignment holds
// up:
//
//  · Is the trip in the static feed? A live-only id has no timetable, stops or shape.
//  · Does it have a plan for the stated service date? If not, it's the stale-static case resolveTripId
//    sometimes fails to repair.
//  · Does the feed's prediction agree with the timetable? That delay is what the chart draws.
//
// `fleet` is every live vehicle with the strength of its assignment (the triage list); `chart` is one
// route in detail. Live only: history lives in the recorded-runs views.

type Point = [number, number]; // [epoch ms, axis index]

const WINDOW_BEFORE_MS = 20 * 60_000;
const WINDOW_AFTER_MS = 60 * 60_000;
/** Enough to see where it is going, not a timeline. */
const NEXT_CALLS = 3;
/** Sorted weakest-first and read from the top; the whole fleet with its upcoming calls is 576 KB, mostly
 *  rows running to time. `?all=1` lifts it. */
const FLEET_LIMIT = 250;

type Call = {
  name: string;
  /** Epoch ms: scheduled + the delay the feed states for this stop (or the trip's). */
  predictedAtMs: number | null;
  /** Epoch ms. */
  scheduledAtMs: number;
  seq: number;
};

type FleetRow = {
  anchored: boolean;
  /** The call it is between, by the timetable: where the vehicle should be now. */
  atStop: string | null;
  delayMs: number | null;
  ended: boolean;
  fixAgeSec: number | null;
  id: string;
  next: Call[];
  observed: boolean;
  parked: boolean;
  /** Null when the trip has no plan for its service date. */
  planStops: number | null;
  /** 0 means trip-level delay only. */
  predictedStops: number;
  routeId: string | null;
  /** Which pass placed it: a reported fix, the timetable, or a trip with no vehicle on it (a ghost). */
  source: string;
  startDate: string | null;
  startTime: string | null;
  tripId: string | null;
  /** In the static feed. */
  tripInStaticFeed: boolean;
  /** Has a timetable for the service date the feed stated. */
  tripRunsOnServiceDate: boolean;
  unschedulable: boolean;
};

/** Prefers the stop's own delay over the trip's. Seconds → ms. */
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
    scheduledAtMs: stop.depart,
    predictedAtMs: (() => {
      const shift = delayAt(stopDelays, stop.seq, delayMs);
      return shift == null ? null : stop.depart + shift;
    })(),
    seq: stop.seq,
  }));
  // The last call whose predicted (else scheduled) time has passed.
  const passed = calls.filter((call) => (call.predictedAtMs ?? call.scheduledAtMs) <= now);
  const ahead = calls.filter((call) => (call.predictedAtMs ?? call.scheduledAtMs) > now);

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
    tripInStaticFeed: tripId ? tripExists(tripId) : false,
    tripRunsOnServiceDate: !!plan,
    unschedulable: !!record.placement.unschedulable,
  };
}

/** The order is the triage: an id the static feed has never heard of (nothing to draw), then one not
 *  running today, then one nothing can be placed from, then whatever runs furthest from its timetable. */
function weakestFirst(a: FleetRow, b: FleetRow): number {
  const rank = (row: FleetRow) =>
    !row.tripInStaticFeed ? 0 : !row.tripRunsOnServiceDate ? 1 : row.unschedulable ? 2 : 3;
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

  // The routes something is actually on, each with its mode, so the picker can split them: 350-odd, with
  // three different route "1"s (a tram, a bus, a regional bus).
  const described = new Map(
    getAppRoutes([...snapshot.byRoute.keys()]).map((route) => [
      String(route.id),
      {
        feed: route.feed ?? null,
        // V/Line's short_name is the corridor, so the Swan Hill and Bendigo lines are both "Bendigo";
        // only long_name ("Swan Hill - Melbourne via Bendigo") tells them apart.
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

  // So the page can say what it isn't showing.
  const total = ranked.length;
  if (!routeId) return Response.json({ fleet, now, routes, total, chart: null });

  // ── The chart ────────────────────────────────────────────────────────────────
  //
  // A time–space (Marey) chart of one route, both directions on one axis: time across, stop order down.
  // Each scheduled trip in the window is a faint line; each live vehicle a thick one from the feed's
  // predictions, with its assigned trip's scheduled line dashed in the same colour.
  //
  // The axis is the main pattern's stop order, not a merge of variants: a merged axis put route 30's
  // "Central Pier" at both ends. A stop no main pattern serves has no row; its calls count in `offAxis`.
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

  // One axis shared by both directions: an inbound stop takes the row of the same place, so a turnaround
  // is the V between. By name as well as id: the two directions carry different records for one stop.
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

  // Gathered at both ends of the window: getShapeTrips answers "this service day", and a window reaching
  // back over midnight straddles two.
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
        // Counted only for kept trips: most of a service day's are clipped away, and counting as we went
        // reported 1,060 drops on route 58 against 20 trips drawn.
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

  // The timetable shifted by the feed's delay, per stop where it states one and trip-wide otherwise. A
  // trip with no plan contributes no line and says so in the table.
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
      // The City Circle has only one direction.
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
