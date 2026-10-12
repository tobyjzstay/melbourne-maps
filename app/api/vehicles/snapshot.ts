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
  /** TRIP → the vehicle running it, for vehicles that have one. How a selection SURVIVES a trip being
   *  taken over: a ghost's id IS its tripId (there is no vehicle to name it after), so the moment
   *  something starts reporting that trip the ghost stops being emitted and the client's pin — the
   *  tripId — no longer answers to anything in `byId`. The user was left watching a vehicle that had
   *  just become real. Ghosts are excluded: they are already in byId under the same key, and the whole
   *  point here is to answer with what SUPERSEDED them.
   *
   *  First writer wins on a collision. Two vehicles claiming one trip is the V/Line mislabel (realtime
   *  tagging a vehicle with an expired trip_id), where neither answer is more true than the other. */
  byTrip: Map<string, PinnedVehicle>;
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
  const [resolved, scheduled, sweep] = await Promise.all([
    feed
      ? resolveVehicles(feed)
      : Promise.resolve({} as Record<string, VehicleMeta>),
    getScheduledPositions().catch(() => null),
    // Identity only — see the merge's first tier, and TRAMTRACKER_ENABLED. Caught like the schedule:
    // TramTracker going down must cost its own tier and nothing else.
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
    // IDENTITY, NOT PLACEMENT — see TRAMTRACKER_ENABLED and the merge's first tier. The coordinates
    // are dropped here rather than ignored downstream, so "TramTracker never places a vehicle" is a
    // property of the data the merge receives and not a rule it has to keep remembering.
    trams: (sweep?.trams ?? []).map((tram) => ({
      fleetNumber: String(tram.vehicleNo),
      // Both of TramTracker's standing-still states — see TramSighting.atLayover / awaitingRun. The map
      // hides either, so neither may name a trip.
      ...(tram.atLayover || tram.awaitingRun ? { parked: true } : {}),
      ...(tram.tripId ? { tripId: tram.tripId } : {}),
    })),
  });

  // THE TRIP DESCRIPTOR'S START, kept off the fix it arrived on. VehicleIdentity has always declared
  // startDate/startTime and nothing ever filled them, so every record left here undated — and the info
  // panel dates a vehicle's run from exactly this (see vehicleServiceDate in app/information/index.tsx).
  // Undated, a selected tram opens on a stop list with no times in it, while the SAME run clicked out
  // of the Services board shows them, because that selection carries its own date. The old client read
  // this straight off /api/gtfs/vehiclepositions; folding the three endpoints into one dropped it.
  const starts = new Map<string, { startDate?: string; startTime?: string }>();
  for (const { vehicle } of feed?.entity ?? []) {
    const trip = vehicle?.trip;
    if (!trip?.startDate && !trip?.startTime) continue;
    const start = {
      ...(trip.startDate ? { startDate: trip.startDate } : {}),
      ...(trip.startTime ? { startTime: trip.startTime } : {}),
    };
    // Under BOTH names the merge may key this vehicle by, same as the fixes adapter above.
    const id = vehicle?.vehicle?.id ?? trip.tripId;
    if (id) starts.set(id, start);
    if (trip.tripId) starts.set(trip.tripId, start);
  }

  // The shape each placement was matched to, so a vehicle whose trip the GTFS-R feed does not resolve
  // still gets a route and a variant.
  const placementShapes = new Map<string, string | null>(
    (scheduled?.vehicles ?? []).map((row) => [row.tripId, row.shapeId]),
  );
  // The route each placement names DIRECTLY, for a vehicle whose shape does not resolve to one. The
  // same fallback buildRoutes applies, and for the same reason.
  const namedRoutes = new Map<string, RouteId>();
  for (const row of scheduled?.vehicles ?? [])
    if (row.routeId) namedRoutes.set(row.tripId, row.routeId as RouteId);

  // The service day each trip was PLACED against — see ScheduledPosition.serviceDate. The fallback for
  // a vehicle the GTFS-R feed carries no entity for, which is every ghost: `starts` below is built from
  // feed entities, so a ghost can never appear in it, and an undated run opens on an untimed stop list.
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
      // The feed knew nothing about this one — date it from the plan it was placed on. No startTime:
      // the descriptor's start_time is a claim about THIS run, and the plan does not make that claim.
      (vehicle.tripId && placementDates.has(vehicle.tripId)
        ? { startDate: placementDates.get(vehicle.tripId) }
        : undefined);
    const record: VehicleRecord = {
      ...dynamic,
      meta,
      ...start,
      ...(vehicle.tripId ? { tripId: vehicle.tripId } : {}),
    };
    // THE COMPANION IS ONLY EVER DRAWN FOR THE SELECTION, so it is held here and sent only in
    // `pinned`. 549 of them existed in the snapshot this was measured on and the client draws at
    // most one; shipping the rest would be most of a second position per vehicle for nothing.
    const pinnable = companion ? { ...record, companion } : record;
    snapshot.byId.set(vehicle.id, pinnable);
    // See byTrip. A ghost's id is its own tripId, so `!==` is what distinguishes a vehicle holding a
    // trip from the placeholder standing in for one.
    if (
      vehicle.tripId &&
      vehicle.tripId !== vehicle.id &&
      !snapshot.byTrip.has(vehicle.tripId)
    )
      snapshot.byTrip.set(vehicle.tripId, pinnable);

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
