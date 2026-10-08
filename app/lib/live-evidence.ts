import { gtfsLocalToUtcIso } from "./gtfs";

// Whether a vehicle is actually running something right now.
//
// This is the gate the MAP applies before drawing a marker, extracted so the status dots can apply the
// same one. They could not before, and it showed: a variant would light a dot for a vehicle the map had
// already decided not to draw, so clicking the variant flew you to a route with nothing on it. Route 48's
// "48a" variants were the reliable way to see it — a variant with a single scheduled trip, which is
// exactly what the feed likes to park a vehicle on before it runs.
//
// Three rules, all of them about whether the vehicle is running, not about how to present it:
//
//  · AT LAYOVER — TramTracker says the tram is parked at a terminus between runs. ~7% of the fleet, and
//    they still carry a matched trip and a full plan of estimates, so nothing else distinguishes them.
//  · UNIDENTIFIED — neither source can say what it is running: no GTFS-R trip, and not in the sweep
//    either. There is no pattern, no destination and no schedule behind it.
//  · PHANTOM — the feed attaches a vehicle to its NEXT trip before it runs it, reporting a position
//    stamped BEFORE that trip's start. A vehicle only exists on a trip once it reports on or after the
//    trip's start.
//
// Deliberately NOT here: viewport culling, night mode, feed visibility, selection isolation and the
// finished-and-quiet cutoff. Those decide whether to DRAW a marker you already believe in — a vehicle
// scrolled off-screen is still running, and its route's dot should stay lit.

export type VehicleLiveness = {
  /** TramTracker reports it parked between runs. */
  atLayover?: boolean;
  /** The claimed trip's start, as GTFS local date + time. */
  startDate?: string | null;
  startTime?: string | null;
  /** TramTracker can see it NOW — not a remembered sighting, which is a label rather than evidence. */
  sweptLive?: boolean;
  /** The position's own timestamp, in seconds. */
  timestampSec?: number | null;
  /** The GTFS-R trip it claims, if any. */
  tripId?: string | null;
};

/** Whether this vehicle counts as running — for drawing it, and equally for lighting its route's dot. */
export function isRunning(vehicle: VehicleLiveness): boolean {
  if (vehicle.atLayover) return false;
  if (!vehicle.tripId && !vehicle.sweptLive) return false;
  return !isPhantom(vehicle);
}

/** A position stamped before the start of the trip it claims — the vehicle has not begun it yet. */
export function isPhantom(vehicle: VehicleLiveness): boolean {
  const { startDate, startTime, timestampSec } = vehicle;
  if (!startDate || !startTime || timestampSec == null) return false;
  // startTime is Melbourne local; the position timestamp is UTC.
  const startIso = gtfsLocalToUtcIso(startDate, startTime);
  if (!startIso) return false;
  const startMs = Date.parse(startIso);
  return !Number.isNaN(startMs) && timestampSec * 1000 < startMs;
}

/** One vehicle as the evidence pass sees it. */
export type EvidenceVehicle = VehicleLiveness & {
  /** The map placed it from a TramTracker estimate rather than its own reported fix. */
  approximate?: boolean;
  /** The route it is running, from the poll's own resolution (VehicleMeta.routeId).
   *
   *  Carried alongside the shape because a ROUTE row has to answer "is anything running me" before
   *  it knows its own shapes — its variants are built from shapes it has not fetched yet. */
  routeId?: string | null;
  /** The shape it resolves to, by the same lookup the marker uses. */
  shapeId?: string | null;
  /** The key it is held under in the vehicle map — suffixed for the extra markers a selection draws. */
  vehicleId: string;
};

/**
 * What kind of evidence one vehicle provides, or null when it provides none at all.
 *
 * Two rules beyond isRunning, both of them "what the map already believes":
 *
 *  · A SELECTION'S DUPLICATE (`~feed`) is skipped. For the selected tram the map draws its estimate AND
 *    its reported fix, so the gap between them is visible; it is the same vehicle twice, and the fix is
 *    deliberately not marked approximate, so counting it would let selecting a tram change its own
 *    route's dot.
 *
 *  · A STALE FIX is not live evidence. Past staleSeconds a position says where the vehicle WAS. Where
 *    TramTracker can see the tram it arrives here as approximate — which is the normal case for a tram
 *    now, since the estimate is the default marker (see the merge in maps.tsx) — and where nothing can,
 *    it contributes nothing and the row falls back to its timetable.
 */
export function vehicleEvidence(
  vehicle: EvidenceVehicle,
  nowSeconds: number,
  staleSeconds: number,
): { gtfsr: boolean; tracker: boolean } | null {
  if (vehicle.vehicleId.endsWith("~feed")) return null;
  if (!isRunning(vehicle)) return null;
  if (vehicle.approximate) return { gtfsr: false, tracker: true };
  const fixAge = nowSeconds - (vehicle.timestampSec ?? 0);
  // Stale and unseen by TramTracker: it is running, but nothing can currently say where. No live dot,
  // and the row falls back to whatever its timetable says.
  if (fixAge > staleSeconds) return { gtfsr: false, tracker: false };
  return { gtfsr: true, tracker: false };
}

/** The same rule over a whole vehicle map, collected by the shape each one is on. */
export function shapeEvidence(
  vehicles: Iterable<EvidenceVehicle>,
  nowSeconds: number,
  staleSeconds: number,
): {
  gtfsr: Set<string>;
  /** The same evidence grouped by ROUTE. One walk, because the two answer the same question at
   *  different resolutions and a second pass would be a second chance to classify a vehicle
   *  differently. Empty for a caller whose vehicles carry no routeId. */
  routes: { gtfsr: Set<string>; tracker: Set<string> };
  tracker: Set<string>;
} {
  const gtfsr = new Set<string>();
  const tracker = new Set<string>();
  const routes = { gtfsr: new Set<string>(), tracker: new Set<string>() };
  for (const vehicle of vehicles) {
    const seen = vehicleEvidence(vehicle, nowSeconds, staleSeconds);
    if (!seen) continue;
    if (vehicle.routeId) {
      if (seen.tracker) routes.tracker.add(vehicle.routeId);
      else if (seen.gtfsr) routes.gtfsr.add(vehicle.routeId);
    }
    if (!vehicle.shapeId) continue;
    if (seen.tracker) tracker.add(vehicle.shapeId);
    else if (seen.gtfsr) gtfsr.add(vehicle.shapeId);
  }
  return { gtfsr, tracker, routes };
}
