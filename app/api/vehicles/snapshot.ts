import type { RouteId } from "@/generated/route-ids";
import type { Feed } from "@/types/feed";
import type { TramBoard, VehicleMeta } from "@/types/vehicle";
import type { PinnedVehicle, VehicleRecord } from "@/types/vehicles";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import { resolveVehicles } from "@/app/api/gtfs/vehiclepositions/resolve";
import { getScheduledPositions } from "@/app/api/scheduled-positions";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
import {
  getAppRoutes,
  getTripSchedule,
  shapeVehicleAttributes,
} from "@/app/api/util";
import { type MergedVehicle, mergeVehicles } from "@/app/lib/vehicle-merge";

/**
 * ONE PLACED SNAPSHOT OF THE WHOLE NETWORK, keyed by the slice each vehicle belongs to.
 *
 * The plumbing around app/lib/vehicle-merge.ts, which is where the precedence lives and is tested.
 * This reads the three server-side pollers, adapts them into the merge's own types, attaches the
 * identity half, and works out which subscription key each vehicle falls under. Nothing here waits on
 * an upstream — every source already refreshes on its own cadence.
 */

/** Long enough to coalesce the concurrent requests of several clients onto one merge, short enough
 *  that it never holds a snapshot past the ~15s beat its inputs refresh on. */
const TTL_MS = 2_000;

export type Snapshot = {
  /** Subscription key → the vehicles in it. A vehicle appears under exactly ONE key (keys are
   *  disjoint by construction here: a route key is only ever consulted when its feed is not). */
  byFeed: Map<Feed, VehicleRecord[]>;
  /** Every vehicle by id, including those no key covers — this is what `pin` is answered from, and
   *  the reason a selected vehicle survives its mode being switched off. */
  byId: Map<string, PinnedVehicle>;
  byRoute: Map<RouteId, VehicleRecord[]>;
  /** Which mode every route belongs to. From the ROUTE TABLE, not from what is running: a route with
   *  nothing on it right now is still inside its feed, and resolving this from the current vehicles
   *  would let an idle route's key look uncovered and then collide with its feed's the moment
   *  something started running it. */
  feedOf: Map<RouteId, Feed>;
  /** Server clock, milliseconds — the instant every position below is for. */
  timestamp: number;
};

let held: { cachedAt: number; snapshot: Snapshot } | null = null;
let building: Promise<Snapshot> | null = null;

const sec = (iso?: string | null) =>
  iso ? Math.floor(Date.parse(iso) / 1000) : undefined;

/**
 * TramTracker's prediction for the first stop of the trip a tram is assigned, if it has one.
 *
 * Absent for a tram already under way — its origin is behind it, so there is nothing to predict —
 * which is most of the fleet. That is the point: the services board can only ever show a prediction
 * against a trip's first-stop departure, so this is the single reachable entry out of the ~9 stops a
 * tram's estimates cover.
 */
function originEstimateOf(
  tripId: string | null | undefined,
  estimates: ReadonlyArray<{ estimated: string; stopId: string }> | undefined,
): Pick<TramBoard, "originEstimate"> {
  if (!tripId || !estimates?.length) return {};
  const origin = getTripSchedule(tripId)?.stops[0]?.stop_id;
  if (!origin) return {};
  const estimate = estimates.find((entry) => entry.stopId === origin);
  return estimate
    ? { originEstimate: { estimated: estimate.estimated, stopId: origin } }
    : {};
}

/** The identity half of a vehicle the GTFS-R feed does not carry — a tram only TramTracker can see,
 *  or a trip with nothing running it. Both name their own shape, which is all the attributes need. */
async function metaForShape(shapeId: string | null | undefined) {
  if (!shapeId) return {};
  const attribute = (await shapeVehicleAttributes()).get(shapeId);
  if (!attribute) return { shapeId };
  return {
    shapeId,
    ...(attribute.routeId ? { routeId: attribute.routeId as RouteId } : {}),
    ...(attribute.durationSec != null
      ? { durationSec: attribute.durationSec }
      : {}),
    ...(attribute.kind ? { kind: attribute.kind } : {}),
    ...(attribute.isMain != null ? { isMain: attribute.isMain } : {}),
    ...(attribute.variantKey ? { variantKey: attribute.variantKey } : {}),
  };
}

async function build(): Promise<Snapshot> {
  const feed = getLatestFeed();
  // Settled, not all: TramTracker goes down (29 Sep 2026 it was out for the day) and the schedule
  // pass is the heavier of the two. One source being unavailable must cost its own tier and nothing
  // else — that is the whole reason the merge has tiers.
  const [resolved, sweep, scheduled] = await Promise.all([
    feed
      ? resolveVehicles(feed)
      : Promise.resolve({} as Record<string, VehicleMeta>),
    sweepLiveTrams().catch(() => null),
    getScheduledPositions().catch(() => null),
  ]);

  const merged = mergeVehicles({
    fixes: (feed?.entity ?? []).flatMap(({ vehicle }) => {
      const id = vehicle?.vehicle?.id ?? vehicle?.trip?.tripId;
      if (!vehicle || !id) return [];
      return [
        {
          bearing: vehicle.position?.bearing ?? undefined,
          id,
          latitude: vehicle.position?.latitude ?? undefined,
          longitude: vehicle.position?.longitude ?? undefined,
          timestamp: Number(vehicle.timestamp ?? 0),
          tripId: vehicle.trip?.tripId ?? undefined,
        },
      ];
    }),
    placedAt: sec(scheduled?.at),
    placements: (scheduled?.vehicles ?? []).map((row) => ({
      anchored: row.anchored,
      bearing: row.bearing,
      delayMs: row.delayMs,
      latitude: row.latitude,
      longitude: row.longitude,
      observed: row.observed,
      onShape: row.onShape,
      source: row.source,
      tripId: row.tripId,
      vehicleId: row.vehicleId ?? undefined,
    })),
    scheduleEnded: scheduled?.ended ?? [],
    scheduleParked: scheduled?.layover ?? [],
    scheduleUnschedulable: scheduled?.unschedulable ?? [],
    sweptAt: sec(sweep?.positionsAt ?? sweep?.sweptAt),
    trams: (sweep?.trams ?? []).map((tram) => ({
      bearing: tram.bearing ?? undefined,
      disputed: tram.disputed,
      fixTrusted: tram.fixTrusted,
      fleetNumber: String(tram.vehicleNo),
      latitude: tram.lat ?? undefined,
      longitude: tram.lon ?? undefined,
      parked: tram.atLayover || tram.awaitingRun,
      routeId: tram.routeId,
      tripId: tram.tripId ?? undefined,
    })),
  });

  // The shape a sweep-only tram was matched to, so a tram the feed cannot see still resolves to a
  // route and a variant like any other vehicle.
  const tramShapes = new Map<string, string | null>(
    (sweep?.trams ?? []).map((tram) => [String(tram.vehicleNo), tram.shapeId]),
  );
  const placementShapes = new Map<string, string | null>(
    (scheduled?.vehicles ?? []).map((row) => [row.tripId, row.shapeId]),
  );
  // The route each source names DIRECTLY, for a vehicle whose shape does not resolve to one. Worth
  // 135 of 1074 vehicles measured live: without it they fall into no slice and are browsable under
  // no mode at all. The same fallback buildRoutes applies, and for the same reason.
  const namedRoutes = new Map<string, RouteId>();
  for (const tram of sweep?.trams ?? [])
    if (tram.routeId) namedRoutes.set(String(tram.vehicleNo), tram.routeId as RouteId);
  for (const row of scheduled?.vehicles ?? [])
    if (row.routeId) namedRoutes.set(row.tripId, row.routeId as RouteId);

  // WHAT THE BOARDS SAY EACH TRAM IS RUNNING. The live sweep first, then the remembered set — set
  // second and never over a live entry, so a tram in THIS sweep always wins over a memory of it.
  //
  // A tram the sweep named but could not place, and that GTFS-R does not report either, is in no
  // snapshot and gets no entry; it had a side-map entry before and no marker to put it on.
  const boards = new Map<string, TramBoard>();
  for (const tram of sweep?.trams ?? [])
    boards.set(String(tram.vehicleNo), {
      ...originEstimateOf(tram.tripId, tram.estimates),
      routeId: tram.routeId,
      routeNo: tram.routeNo,
      shapeId: tram.shapeId,
      suffix: tram.headBoardRouteNo.replace(/^\d+/, ""),
    });
  for (const tram of sweep?.remembered ?? []) {
    const fleetNumber = String(tram.vehicleNo);
    if (boards.has(fleetNumber)) continue;
    boards.set(fleetNumber, {
      fromMemory: true,
      routeId: tram.routeId,
      routeNo: tram.routeNo,
      shapeId: null,
      suffix: tram.headBoardRouteNo.replace(/^\d+/, ""),
    });
  }

  const feedOf = new Map<RouteId, Feed>();
  for (const route of getAppRoutes())
    feedOf.set(route.id as RouteId, (route.feed ?? String(route.type)) as Feed);

  const snapshot: Snapshot = {
    timestamp: Date.now(),
    byFeed: new Map(),
    byId: new Map(),
    byRoute: new Map(),
    feedOf,
  };

  for (const vehicle of merged) {
    const { companion, ...dynamic } = vehicle as MergedVehicle;
    const resolvedMeta =
      resolved[vehicle.id] ??
      (await metaForShape(
        tramShapes.get(vehicle.id) ??
          (vehicle.tripId ? placementShapes.get(vehicle.tripId) : null),
      ));
    const named =
      namedRoutes.get(vehicle.id) ??
      (vehicle.tripId ? namedRoutes.get(vehicle.tripId) : undefined);
    const board = boards.get(vehicle.id);
    const meta = {
      ...resolvedMeta,
      ...(resolvedMeta.routeId || !named ? {} : { routeId: named }),
      ...(board ? { board } : {}),
    };
    const record: VehicleRecord = {
      ...dynamic,
      meta,
      ...(vehicle.tripId ? { tripId: vehicle.tripId } : {}),
    };
    // THE COMPANION IS ONLY EVER DRAWN FOR THE SELECTION, so it is held here and sent only in
    // `pinned`. 549 of them existed in the snapshot this was measured on and the client draws at
    // most one; shipping the rest would be most of a second position per vehicle for nothing.
    snapshot.byId.set(
      vehicle.id,
      companion ? { ...record, companion } : record,
    );

    const routeId = meta.routeId;
    if (!routeId) continue;
    const feedKey = feedOf.get(routeId);
    // A vehicle whose route we cannot name belongs to no slice and is never browsed — the client
    // could not colour or filter it either. It stays reachable by `pin`, which is the one surface
    // that asks about a vehicle by name rather than by mode.
    if (feedKey) {
      const list = snapshot.byFeed.get(feedKey);
      if (list) list.push(record);
      else snapshot.byFeed.set(feedKey, [record]);
    }
    const byRoute = snapshot.byRoute.get(routeId);
    if (byRoute) byRoute.push(record);
    else snapshot.byRoute.set(routeId, [record]);
  }

  return snapshot;
}

/** The current snapshot, rebuilt at most once per TTL. Concurrent callers share one build. */
export function vehicleSnapshot(): Promise<Snapshot> {
  const now = Date.now();
  if (held && now - held.cachedAt < TTL_MS) return Promise.resolve(held.snapshot);
  // Without this, N clients arriving inside one TTL each run the whole merge.
  if (building) return building;
  building = build()
    .then((snapshot) => {
      held = { cachedAt: Date.now(), snapshot };
      return snapshot;
    })
    .finally(() => {
      building = null;
    });
  return building;
}

/** The vehicles in one slice, or an empty list for a slice with nothing in it. An unknown feed or
 *  route is the same answer as an empty one — with no subscription to keep in step, there is nothing
 *  a client could do with the distinction. */
export function vehiclesUnder(
  snapshot: Snapshot,
  key: `feed:${string}` | `route:${string}`,
): VehicleRecord[] {
  const at = key.indexOf(":");
  const kind = key.slice(0, at);
  const rest = key.slice(at + 1);
  if (kind === "feed") return snapshot.byFeed.get(rest as Feed) ?? [];
  if (kind === "route") return snapshot.byRoute.get(rest as RouteId) ?? [];
  return [];
}
