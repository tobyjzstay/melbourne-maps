import { processShared } from "@/app/lib/process-shared";
import { registerMap } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import { shapeVehicleAttributes, tripShapeId } from "@/app/api/util";
import { bearingAtDistance, projectOnPath } from "@/app/lib/along-shape";
import { shapePath } from "@/app/api/util";
import type { RouteId } from "@/generated/route-ids";
import type { VehicleMeta } from "@/types/vehicle";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";

/** Memoised across polls: the same trips reappear every 15s for their whole run. */
const tripShapeCache = processShared(
  "vehiclepositions-resolve:v1",
  "tripShapeCache",
  () => new Map<string, string | null>(),
);

function shapeIdForTrip(tripId: string): string | null {
  let shapeId = tripShapeCache.get(tripId);
  if (shapeId === undefined) {
    shapeId = tripShapeId(tripId);
    // The live trip set turns over daily, so clearing wholesale is enough to bound growth.
    if (tripShapeCache.size > 5_000) tripShapeCache.clear();
    tripShapeCache.set(tripId, shapeId);
  }
  return shapeId;
}

/**
 * Mirrors feed.ts's check: protobuf.js Messages read an unset proto3 scalar as its default (0) through
 * the prototype, so `bearing != null` would read "no heading" as due north. Only an own property was on
 * the wire (or derived by feed.ts from displacement, which writes onto the position directly).
 */
function hasBearing(position: transit_realtime.IPosition): boolean {
  return (
    Object.prototype.hasOwnProperty.call(position, "bearing") &&
    position.bearing != null
  );
}

/** How the client keys its vehicle map (see useVehicles), so resolved records are found under the same
 *  key. Not feed.ts's getVehicleId, which leaves a vehicle with no id under the empty string. */
function vehicleKey(vehicle: transit_realtime.IVehiclePosition): string | null {
  return vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? null;
}

/**
 * Each vehicle's route, variant, run length and, where nothing else supplies one, its heading. A pure
 * function of the snapshot and the static feed, so it's computed once per refresh: a marker needn't wait
 * on ~12k shapes' metadata for its route, nor a tram on its shape's geometry for its heading.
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
        // A shape belongs to exactly one route; the feed's trip.routeId is the route number for buses
        // and can't be trusted. The client keeps it as a fallback for trips with no shape.
        if (attribute.routeId) meta.routeId = attribute.routeId as RouteId;
        if (attribute.durationSec != null)
          meta.durationSec = attribute.durationSec;
        if (attribute.kind) meta.kind = attribute.kind;
        if (attribute.isMain != null) meta.isMain = attribute.isMain;
        if (attribute.variantKey) meta.variantKey = attribute.variantKey;
      }
    }
    // The heading of last resort, an inference from where the vehicle stands, so it never overwrites a
    // feed or displacement-derived (measured) bearing.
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

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  tripShapeCache.clear();
});

// Sizes for /api/debug/memory.
registerMap("gtfs/vehiclepositions/resolve.tripShapeCache", tripShapeCache);
