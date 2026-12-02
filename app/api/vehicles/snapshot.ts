import type { RouteId } from "@/generated/route-ids";
import type { Feed } from "@/types/feed";
import type { VehicleMeta } from "@/types/vehicle";
import type { PinnedVehicle, VehicleRecord } from "@/types/vehicles";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import { resolveVehicles } from "@/app/api/gtfs/vehiclepositions/resolve";
import { getScheduledPositions } from "@/app/api/scheduled-positions";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
import { getAppRoutes, shapeVehicleAttributes } from "@/app/api/util";
import { type MergedVehicle, mergeVehicles } from "@/app/lib/vehicle-merge";

// One placed snapshot of the whole network, keyed by the slice each vehicle belongs to. The plumbing
// around app/lib/vehicle-merge.ts (where precedence lives): reads the three server-side pollers, adapts
// them into the merge's types, attaches identity and works out each vehicle's subscription key. Nothing
// here waits on an upstream.

/** Coalesces concurrent clients onto one merge while staying well inside the ~15s beat its inputs
 *  refresh on. */
const TTL_MS = 2_000;

export type Snapshot = {
  /** Feed → the vehicles in it; a vehicle appears under exactly one. */
  byFeed: Map<Feed, VehicleRecord[]>;
  /** Every vehicle by id, including those no key covers: what `pin` is answered from. */
  byId: Map<string, PinnedVehicle>;
  byRoute: Map<RouteId, VehicleRecord[]>;
  /** Trip → the vehicle running it, ghosts excluded. A ghost's id is its tripId, so when a real
   *  vehicle starts reporting that trip the ghost disappears and the client's pin would answer to
   *  nothing; this hands the selection to what superseded it. First writer wins on a collision (the
   *  V/Line expired-trip_id mislabel, where neither is truer). */
  byTrip: Map<string, PinnedVehicle>;
  /** Which mode every route belongs to, from the route table rather than what is running, so an idle
   *  route's key can't look uncovered and later collide with its feed's. */
  feedOf: Map<RouteId, Feed>;
  /** Server clock, ms: the instant every position is for. */
  timestamp: number;
};

let held: { cachedAt: number; snapshot: Snapshot } | null = null;
let building: Promise<Snapshot> | null = null;

const sec = (iso?: string | null) =>
  iso ? Math.floor(Date.parse(iso) / 1000) : undefined;

/** Identity for a vehicle GTFS-R doesn't carry (a TramTracker-only tram, or a trip with nothing
 *  running it), from the shape it names. */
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
  // Settled, not all: one source being down (TramTracker was out all of 29 Sep 2026) must cost only its
  // own tier.
  const [resolved, scheduled, sweep] = await Promise.all([
    feed
      ? resolveVehicles(feed)
      : Promise.resolve({} as Record<string, VehicleMeta>),
    getScheduledPositions().catch(() => null),
    // Identity only (see TRAMTRACKER_ENABLED and the merge's first tier).
    sweepLiveTrams().catch(() => null),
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
    // Identity, not placement: the coordinates are dropped here, so "TramTracker never places a vehicle"
    // is a property of the merge's input rather than a rule it must remember.
    trams: (sweep?.trams ?? []).map((tram) => ({
      fleetNumber: String(tram.vehicleNo),
      // At a layover or awaiting a run (see TramSighting): the map hides either, so neither may name a
      // trip.
      ...(tram.atLayover || tram.awaitingRun ? { parked: true } : {}),
      ...(tram.tripId ? { tripId: tram.tripId } : {}),
    })),
  });

  // The trip descriptor's start, kept off the fix it arrived on: the info panel dates a vehicle's run
  // from it (vehicleServiceDate in app/information/index.tsx), and an undated tram opens on a stop list
  // with no times.
  const starts = new Map<string, { startDate?: string; startTime?: string }>();
  for (const { vehicle } of feed?.entity ?? []) {
    const trip = vehicle?.trip;
    if (!trip?.startDate && !trip?.startTime) continue;
    const start = {
      ...(trip.startDate ? { startDate: trip.startDate } : {}),
      ...(trip.startTime ? { startTime: trip.startTime } : {}),
    };
    // Under both ids the merge may key this vehicle by.
    const id = vehicle?.vehicle?.id ?? trip.tripId;
    if (id) starts.set(id, start);
    if (trip.tripId) starts.set(trip.tripId, start);
  }

  // Each placement's matched shape, so a vehicle whose trip GTFS-R doesn't resolve still gets a route
  // and variant.
  const placementShapes = new Map<string, string | null>(
    (scheduled?.vehicles ?? []).map((row) => [row.tripId, row.shapeId]),
  );
  // The route each placement names directly, for a vehicle whose shape doesn't resolve to one.
  const namedRoutes = new Map<string, RouteId>();
  for (const row of scheduled?.vehicles ?? [])
    if (row.routeId) namedRoutes.set(row.tripId, row.routeId as RouteId);

  // The service day each trip was placed against (see ScheduledPosition.serviceDate): the date for a
  // vehicle with no feed entity, which includes every ghost.
  const placementDates = new Map<string, string>();
  for (const row of scheduled?.vehicles ?? [])
    if (row.serviceDate) placementDates.set(row.tripId, row.serviceDate);

  const feedOf = new Map<RouteId, Feed>();
  for (const route of getAppRoutes())
    feedOf.set(route.id as RouteId, (route.feed ?? String(route.type)) as Feed);

  const snapshot: Snapshot = {
    timestamp: Date.now(),
    byFeed: new Map(),
    byId: new Map(),
    byTrip: new Map(),
    byRoute: new Map(),
    feedOf,
  };

  for (const vehicle of merged) {
    const { companion, ...dynamic } = vehicle as MergedVehicle;
    const resolvedMeta =
      resolved[vehicle.id] ??
      (await metaForShape(
        vehicle.tripId ? placementShapes.get(vehicle.tripId) : null,
      ));
    const named = vehicle.tripId
      ? namedRoutes.get(vehicle.tripId)
      : undefined;
    const meta =
      resolvedMeta.routeId || !named
        ? resolvedMeta
        : { ...resolvedMeta, routeId: named };
    const start =
      starts.get(vehicle.id) ??
      (vehicle.tripId ? starts.get(vehicle.tripId) : undefined) ??
      // No feed entity: date it from its placement. No startTime, since the plan makes no claim about
      // this run's start.
      (vehicle.tripId && placementDates.has(vehicle.tripId)
        ? { startDate: placementDates.get(vehicle.tripId) }
        : undefined);
    const record: VehicleRecord = {
      ...dynamic,
      meta,
      ...start,
      ...(vehicle.tripId ? { tripId: vehicle.tripId } : {}),
    };
    // The companion goes only in `pinned`: the client draws at most one, of 549 measured in a snapshot.
    const pinnable = companion ? { ...record, companion } : record;
    snapshot.byId.set(vehicle.id, pinnable);
    // See byTrip. A ghost's id is its own tripId, so `!==` separates a vehicle holding a trip from a
    // ghost.
    if (
      vehicle.tripId &&
      vehicle.tripId !== vehicle.id &&
      !snapshot.byTrip.has(vehicle.tripId)
    )
      snapshot.byTrip.set(vehicle.tripId, pinnable);

    const routeId = meta.routeId;
    // No route: no slice can browse it, but it stays reachable by `pin`.
    if (!routeId) continue;
    const feedKey = feedOf.get(routeId);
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

/** The vehicles in one slice; an unknown feed or route answers the same as an empty one. */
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
