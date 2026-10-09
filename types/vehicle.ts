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
/**
 * What TramTracker's stop boards say a tram is running.
 *
 * TRAMS ONLY — nothing else has a headboard. It is here rather than in a side map keyed by vehicle id
 * because it is a fact ABOUT THE VEHICLE, and the side map had to register each tram under three keys
 * (`<fleet>`, `<fleet>~tt`, `<fleet>~feed`) to keep its markers agreeing with each other. Missing one
 * is how tram 6078 came to draw "86d" on its estimate and "86" on the fix beside it. On the record the
 * companion inherits the principal's board and the two cannot disagree.
 */
export type TramBoard = {
  /** From the REMEMBERED set rather than the current sweep: good enough to label a marker, not
   *  evidence that the tram is running right now. The live-evidence gates test this. */
  fromMemory?: boolean;
  /**
   * TramTracker's estimate for the ORIGIN of the trip this tram is assigned, where it has one.
   *
   * The whole of what the services board reads out of the sweep's per-stop predictions. A row there
   * is a trip, and its time is that trip's FIRST-stop departure, so the only prediction that can ever
   * be shown against it is the one for that stop — at most one of the ~9 a tram carries, and present
   * only while the tram has yet to start the run. Sending the other 1,430 across the fleet, as the
   * raw sweep did, was 7.5 KB a beat to render under 1 KB of it.
   *
   * The stop is named rather than implied, so the board can still check it against the row's own
   * origin: an INJECTED run (see injectCandidates) need not start where the trip's schedule says.
   */
  originEstimate?: { estimated: string; stopId: string };
  /** The GTFS route behind the headboard. ITS OWN, not the vehicle's `routeId` above: the two are
   *  compared, and a marker whose feed route disagrees with the boards is redrawn as the route
   *  TramTracker says it is running. Collapsing them would compare the feed's answer with itself.
   *  Null when the headboard number resolves to no GTFS route — then the feed's route stands. */
  routeId: string | null;
  /** The headboard's route number — "3a" gives routeNo "3". Checked against the route the marker is
   *  drawing, because a tram GTFS-R still has on the run it just finished, while the boards already
   *  show the next one, would otherwise take its badge from one and its variant from the other. */
  routeNo: string;
  /** The shape the sweep matched this tram to. The fallback when the trip cannot be resolved — which
   *  for a sweep-only tram is ALWAYS, since tripShapeMap is grown from the GTFS-R feed and that feed
   *  never carried the tram. Route 82 is entirely sweep-only. Null for a memory, which carries no
   *  shape and needs none: a memory is never live evidence, so nothing reads it. */
  shapeId: string | null;
  /** The variant letter off the headboard: "3a" → "a", "57" → "". */
  suffix: string;
};

export type VehicleMeta = {
  /** Heading in degrees, inferred from the tangent of the trip's shape at the vehicle's position.
   *
   *  ONLY set when the feed published no bearing of its own and none could be derived from the
   *  vehicle's displacement — i.e. the case that used to make the client fetch geometry. Trams are
   *  nearly all of it: they omit bearing from the feed entirely. The feed's own `position.bearing`
   *  still wins wherever it exists, so this never overrides a true heading. */
  bearing?: number;
  /** TramTracker's word on what this tram is running. Absent for everything that is not a tram, and
   *  for a tram the boards have never named. */
  board?: TramBoard;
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
