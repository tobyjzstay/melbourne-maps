import type { RouteId } from "@/generated/route-ids";
import type { VariantKind } from "@/app/lib/variants";

/** What the server has worked out about a live vehicle, beyond the position the GTFS-R feed reports.
 *
 *  Every field here used to be derived on the client by looking the vehicle's trip up in the shape
 *  metadata — which meant a marker could not be drawn until the metadata for all ~12k shapes had been
 *  downloaded and parsed, and a heading could not be drawn until that shape's GEOMETRY had been fetched
 *  too. The answers are identical for every client and change only when the feed refreshes, so they are
 *  computed once per snapshot and sent with it.
 *
 *  Keyed the way the client keys its vehicle map: `vehicle.vehicle.id ?? vehicle.trip.tripId`.
 *
 *  Every field is optional because resolution genuinely fails for some vehicles — a live-only trip id
 *  absent from the static feed resolves to no shape, and so to no route, duration or variant. ABSENT
 *  MEANS NOT KNOWN; it never means zero. */
export type VehicleMeta = {
  /** Heading in degrees, inferred from the tangent of the trip's shape at the vehicle's position.
   *
   *  ONLY set when the feed published no bearing of its own and none could be derived from the
   *  vehicle's displacement — i.e. the case that used to make the client fetch geometry. Trams are
   *  nearly all of it: they omit bearing from the feed entirely. The feed's own `position.bearing`
   *  still wins wherever it exists, so this never overrides a true heading. */
  bearing?: number;
  /** The representative trip's scheduled span in seconds (ShapeMeta.duration). With the vehicle's start
   *  time this estimates when its run should be over, which is how a long-finished vehicle is hidden. */
  durationSec?: number;
  /** Whether this shape is its route's MAIN one for its direction (computeMainShapeIds: the busiest
   *  pattern, plus overrides, plus everything merged with one of them). Together with `kind` it decides
   *  the marker badge's variant suffix — a main tram shows "1", an alternative service "1a", a depot run
   *  "1d". Absent is not "false": the client shows no suffix until it knows, because defaulting to
   *  "not main" flashed "<route>a" across the whole tram fleet on every load. */
  isMain?: boolean;
  /** Which variant of its route this is — drives the "a"/"d" suffix on the marker's badge. */
  kind?: VariantKind;
  /** The vehicle's real GTFS route_id, taken from the shape its trip resolves to. A shape belongs to
   *  exactly one route (verified 1:1 in the data), so this is authoritative — unlike the feed's own
   *  `trip.routeId`, which for buses is the route NUMBER rather than an id. */
  routeId?: RouteId;
  /** The shape its trip resolves to. The client still keys plenty off this (highlighting, the services
   *  board), and having it here is what lets the trip→shape index be a by-product of the poll rather
   *  than a second round-trip for every unknown trip. */
  shapeId?: string;
  /** The merged-variant key (see variantKeys): every shape of one variant shares it, so selecting a
   *  variant can highlight the vehicles running it without the client holding the merge groups. */
  variantKey?: string;
};
