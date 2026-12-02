import type { RouteId } from "@/generated/route-ids";
import type { VariantKind } from "@/app/lib/variants";

/** What the server has worked out about a live vehicle beyond its GTFS-R position, computed once per
 *  snapshot so a marker needn't wait on the ~12k-shape metadata or its shape's geometry.
 *
 *  Keyed like the client's vehicle map: `vehicle.vehicle.id ?? vehicle.trip.tripId`. Every field is
 *  optional because resolution fails for some vehicles (a live-only trip id resolves to no shape);
 *  absent means not known, never zero. */
export type VehicleMeta = {
  /** Degrees, from the tangent of the trip's shape at the vehicle. Set only when the feed has no bearing
   *  and none could be derived from displacement (nearly every tram); never overrides a feed bearing. */
  bearing?: number;
  /** The representative trip's span in seconds. With the start time, estimates when the run should be
   *  over, which is how a long-finished vehicle is hidden. */
  durationSec?: number;
  /** Whether this is its route's main shape for its direction (computeMainShapeIds). With `kind`,
   *  decides the badge suffix: "1", "1a", "1d". Absent is not false: the client shows no suffix until it
   *  knows, as defaulting to "not main" flashed "<route>a" across the tram fleet on every load. */
  isMain?: boolean;
  /** Drives the "a"/"d" suffix on the marker's badge. */
  kind?: VariantKind;
  /** From the shape its trip resolves to (shapes are 1:1 with routes), unlike the feed's `trip.routeId`,
   *  which for buses is the route number. */
  routeId?: RouteId;
  /** The shape its trip resolves to; also builds the trip→shape index as a by-product of the poll. */
  shapeId?: string;
  /** The merged-variant key (see variantKeys), so selecting a variant can highlight its vehicles without
   *  the client holding the merge groups. */
  variantKey?: string;
};
