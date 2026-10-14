import type { VehicleRecord } from "@/types/vehicles";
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
  /** A trip GTFS-R predicts with NO vehicle reporting it. See vehicleEvidence. */
  ghost?: boolean;
  /** A live observation stands behind the position — what the map draws SOLID. For a predicted
   *  placement this is the whole question: see vehicleEvidence. */
  observed?: boolean;
  /** A NAMED vehicle whose position came from a prediction rather than from its own fix. See
   *  vehicleEvidence. */
  predicted?: boolean;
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
 * One snapshot row as the evidence pass sees it.
 *
 * THE SINGLE MAPPING, deliberately. The map builds its dots from the vehicle poll and the server
 * builds /api/sync's route summary from the same merged snapshot, and the two must not be able to
 * disagree about what a row MEANS — a row the map reads as a ghost and the server reads as a live fix
 * is the route-30 bug again, from the other end. Both call this.
 *
 * `sweptLive` is deliberately absent: a sighting on its own places nothing, so every row here came
 * from the merge and carries its own placement. See VehiclePlacement.
 */
export function evidenceOf(record: VehicleRecord): EvidenceVehicle {
  const ghost = record.placement.source === "trip";
  return {
    // Everything no fix placed — the translucent markers. Holds both a TramTracker estimate and a
    // timetable prediction, which is why the two below have to be named separately.
    approximate: record.placement.source !== "fix",
    atLayover: !!record.placement.parked,
    ghost,
    observed: !!record.observed,
    predicted: !ghost && record.placement.source === "schedule",
    routeId: record.meta.routeId,
    shapeId: record.meta.shapeId,
    startDate: record.startDate,
    startTime: record.startTime,
    timestampSec: record.timestamp,
    tripId: record.tripId,
    vehicleId: record.id,
  };
}

/**
 * What kind of evidence one vehicle provides, or null when it provides none at all.
 *
 * Two rules beyond isRunning, both of them "what the map already believes":
 *
 *  · A SELECTION'S DUPLICATE (`~feed`) is skipped. Opening a vehicle draws where it was last seen
 *    beside where it is; that is the same vehicle twice, and counting the extra would let selecting
 *    something change its own route's dot.
 *
 *  · A GHOST is no evidence. GTFS-R predicts the trip's stops and NOTHING reports running it — there
 *    is no vehicle to name, only a trip — so there is nothing known beyond the timetable and the row
 *    falls back to it. Routes 5 and 30 are the cases: every one of their services is a ghost, and the
 *    Services list under a variant, which wants a real vehicle, rightly shows grey for all of them.
 *
 *  · A NAMED VEHICLE'S PREDICTION SPLITS ON `observed`, which is the same question the MARKER asks: is
 *    there a live sighting behind this, or is it timetable? A prediction anchored to a recent fix still
 *    holds most of that fix (see ANCHOR_HALF_LIFE in scheduled-positions), and a tram the sweep
 *    corroborates is being seen right now — both are drawn solid, and both are LIVE. Once the anchor
 *    has decayed, or the sweep has lost the tram, we still know WHICH vehicle is on the trip and can no
 *    longer say where: that is `unplaced`, and Status.RUNNING.
 *
 *    Both are tested BEFORE `approximate`, because the client flags every non-fix placement approximate
 *    (it is what draws the marker translucent) and a prediction would otherwise read as a TramTracker
 *    estimate — opposite claims, one a stop board seeing the tram and the other nobody seeing
 *    anything. Route 30 was the reliable way to find it: a route whose trams the feed rarely reports,
 *    so its variants lit the full live dot while the Services list under them showed none.
 *
 *  · A STALE FIX is not evidence. Past staleSeconds a position says where the vehicle WAS. Where
 *    TramTracker can see the tram it never reaches here, arriving as approximate instead — the normal
 *    case for a tram now, since the estimate is the default marker (see the merge in maps.tsx) — and
 *    where the schedule can place it, it arrives as `predicted`. Reaching here means neither could,
 *    so nothing current is known and the row falls back to its timetable.
 */
export function vehicleEvidence(
  vehicle: EvidenceVehicle,
  nowSeconds: number,
  staleSeconds: number,
): { gtfsr: boolean; tracker: boolean; unplaced: boolean } | null {
  if (vehicle.vehicleId.endsWith("~feed")) return null;
  if (!isRunning(vehicle)) return null;
  // Running — GTFS-R is predicting its stops — but nothing can say where. Same answer as a stale fix:
  // no live dot, and the row falls back to its timetable.
  // A trip with nobody on it is a timetable claim — see above.
  if (vehicle.ghost)
    return { gtfsr: false, tracker: false, unplaced: false };
  // A named vehicle, placed from a prediction: `observed` says whether a sighting still stands behind
  // it. Without one we know WHAT is running and not where — Status.RUNNING.
  if (vehicle.predicted)
    return vehicle.observed
      ? { gtfsr: true, tracker: false, unplaced: false }
      : { gtfsr: false, tracker: false, unplaced: true };
  if (vehicle.approximate)
    return { gtfsr: false, tracker: true, unplaced: false };
  const fixAge = nowSeconds - (vehicle.timestampSec ?? 0);
  // Stale, and neither the sweep nor the schedule could place it: nothing current is known.
  if (fixAge > staleSeconds)
    return { gtfsr: false, tracker: false, unplaced: false };
  return { gtfsr: true, tracker: false, unplaced: false };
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
  routes: { gtfsr: Set<string>; tracker: Set<string>; unplaced: Set<string> };
  tracker: Set<string>;
  /** A named vehicle is on this and nothing can currently say where — see vehicleEvidence. */
  unplaced: Set<string>;
} {
  const gtfsr = new Set<string>();
  const tracker = new Set<string>();
  const unplaced = new Set<string>();
  const routes = {
    gtfsr: new Set<string>(),
    tracker: new Set<string>(),
    unplaced: new Set<string>(),
  };
  for (const vehicle of vehicles) {
    const seen = vehicleEvidence(vehicle, nowSeconds, staleSeconds);
    if (!seen) continue;
    if (vehicle.routeId) {
      if (seen.tracker) routes.tracker.add(vehicle.routeId);
      else if (seen.gtfsr) routes.gtfsr.add(vehicle.routeId);
      else if (seen.unplaced) routes.unplaced.add(vehicle.routeId);
    }
    if (!vehicle.shapeId) continue;
    if (seen.tracker) tracker.add(vehicle.shapeId);
    else if (seen.gtfsr) gtfsr.add(vehicle.shapeId);
    else if (seen.unplaced) unplaced.add(vehicle.shapeId);
  }
  return { gtfsr, tracker, unplaced, routes };
}
