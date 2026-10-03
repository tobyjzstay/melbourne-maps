import { shapeVehicleAttributes, tripShapeId } from "@/app/api/util";
import { bearingAtDistance, projectOnPath } from "@/app/lib/along-shape";
import { shapePath } from "@/app/api/util";
import type { RouteId } from "@/generated/route-ids";
import type { VehicleMeta } from "@/types/vehicle";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";

/** Trip → shape_id, memoised across polls. The same trips reappear every 15s for the length of their
 *  run, so without this the whole fleet re-queries the trips table on every refresh. */
const tripShapeCache = new Map<string, string | null>();

function shapeIdForTrip(tripId: string): string | null {
  let shapeId = tripShapeCache.get(tripId);
  if (shapeId === undefined) {
    shapeId = tripShapeId(tripId);
    // The live trip set turns over daily; clearing wholesale is enough to stop unbounded growth and
    // costs one repopulation, the same way the feed module's own trip caches behave.
    if (tripShapeCache.size > 5_000) tripShapeCache.clear();
    tripShapeCache.set(tripId, shapeId);
  }
  return shapeId;
}

/**
 * Whether the feed actually published a bearing for this position.
 *
 * Mirrors feed.ts's own check, and for the same reason: `FeedMessage.decode` returns protobuf.js
 * Messages where an unset proto3 scalar reads as its default (0) through the prototype, so a plain
 * `bearing != null` would read "no heading" as due-north. Only an OWN property was really on the wire —
 * which here also means a bearing feed.ts derived from displacement, since that is written onto the
 * position directly.
 */
function hasBearing(position: transit_realtime.IPosition): boolean {
  return (
    Object.prototype.hasOwnProperty.call(position, "bearing") &&
    position.bearing != null
  );
}

/** How the client keys its vehicle map (see useVehiclePolling) — the resolved records have to be
 *  reachable under the same key or they would simply never be found. Not feed.ts's getVehicleId, which
 *  is `vehicle.id` alone and leaves a vehicle with no id under the empty string. */
function vehicleKey(vehicle: transit_realtime.IVehiclePosition): string | null {
  return vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? null;
}

/**
 * Resolve what the client used to work out for itself: each vehicle's route, variant, run length, and —
 * where nothing else could supply one — its heading.
 *
 * All of it is a pure function of the snapshot and the static feed, so it is the same for every client
 * and is computed once per refresh alongside the body it ships with. That is the point of doing it here:
 * a marker no longer waits on ~12k shapes' metadata to know which route it belongs to, and a tram no
 * longer waits on its shape's GEOMETRY to know which way it is pointing.
 */
export async function resolveVehicles(
  feed: transit_realtime.IFeedMessage,
): Promise<Record<string, VehicleMeta>> {
  const attributes = await shapeVehicleAttributes();
  const resolved: Record<string, VehicleMeta> = {};
  for (const { vehicle } of feed.entity ?? []) {
    if (!vehicle) continue;
    const key = vehicleKey(vehicle);
    if (!key) continue;
    const tripId = vehicle.trip?.tripId;
    const shapeId = tripId ? shapeIdForTrip(tripId) : null;
    const meta: VehicleMeta = {};
    if (shapeId) {
      meta.shapeId = shapeId;
      const attribute = attributes.get(shapeId);
      if (attribute) {
        // A shape belongs to exactly one route, so this is the vehicle's real route_id — the feed's own
        // trip.routeId is the route NUMBER for buses and cannot be trusted. The client keeps that
        // fallback for vehicles whose trip resolves to no shape at all.
        if (attribute.routeId) meta.routeId = attribute.routeId as RouteId;
        if (attribute.durationSec != null)
          meta.durationSec = attribute.durationSec;
        if (attribute.kind) meta.kind = attribute.kind;
        if (attribute.isMain != null) meta.isMain = attribute.isMain;
        if (attribute.variantKey) meta.variantKey = attribute.variantKey;
      }
    }
    // The heading of last resort. Skipped entirely when the feed gave one or feed.ts derived one from
    // displacement — those are measured headings and this is an inference from where the vehicle is
    // standing, so it must never overwrite them.
    const position = vehicle.position;
    if (
      shapeId &&
      position &&
      !hasBearing(position) &&
      position.latitude != null &&
      position.longitude != null &&
      !(position.latitude === 0 && position.longitude === 0)
    ) {
      const shape = shapePath(shapeId);
      if (shape && shape.path.length >= 2) {
        const point = {
          latitude: position.latitude,
          longitude: position.longitude,
        };
        const foot = projectOnPath(point, shape.path, shape.cum);
        if (foot) {
          const degrees = bearingAtDistance(shape.path, shape.cum, foot.along);
          if (degrees != null)
            meta.bearing = Math.round(((degrees % 360) + 360) % 360);
        }
      }
    }
    if (Object.keys(meta).length > 0) resolved[key] = meta;
  }
  return resolved;
}
