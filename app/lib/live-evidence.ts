import type { VehicleRecord } from "@/types/vehicles";
import { gtfsLocalToUtcIso } from "./gtfs";

// Whether a vehicle is actually running something right now: the map's gate before drawing a marker,
// shared with the status dots so a variant can't light a dot for a vehicle the map won't draw (route 48's
// single-trip "48a" variants were the reliable case).
//
//  · At layover: TramTracker says it is parked at a terminus between runs. ~7% of the fleet, still
//    carrying a matched trip and a full plan of estimates.
//  · Unidentified: no GTFS-R trip and not in the sweep, so no pattern, destination or schedule.
//  · Phantom: the feed attaches a vehicle to its next trip early, with a position stamped before that
//    trip's start.
//
// Not here: viewport culling, night mode, feed visibility, selection isolation and the finished-and-quiet
// cutoff. They decide whether to draw a running vehicle; one scrolled off-screen should keep its route's
// dot lit.

export type VehicleLiveness = {
  /** TramTracker reports it parked between runs. */
  atLayover?: boolean;
  /** GTFS local date + time. */
  startDate?: string | null;
  startTime?: string | null;
  /** TramTracker can see it now. A remembered sighting is a label, not evidence. */
  sweptLive?: boolean;
  timestampSec?: number | null;
  tripId?: string | null;
};

/** For drawing it, and equally for lighting its route's dot. */
export function isRunning(vehicle: VehicleLiveness): boolean {
  if (vehicle.atLayover) return false;
  if (!vehicle.tripId && !vehicle.sweptLive) return false;
  return !isPhantom(vehicle);
}

/** A position stamped before the start of the trip it claims. */
export function isPhantom(vehicle: VehicleLiveness): boolean {
  const { startDate, startTime, timestampSec } = vehicle;
  if (!startDate || !startTime || timestampSec == null) return false;
  // startTime is Melbourne local; the position timestamp is UTC.
  const startIso = gtfsLocalToUtcIso(startDate, startTime);
  if (!startIso) return false;
  const startMs = Date.parse(startIso);
  return !Number.isNaN(startMs) && timestampSec * 1000 < startMs;
}

export type EvidenceVehicle = VehicleLiveness & {
  /** The map placed it from a TramTracker estimate rather than its own reported fix. */
  approximate?: boolean;
  /** A trip GTFS-R predicts with no vehicle reporting it. See vehicleEvidence. */
  ghost?: boolean;
  /** A live observation stands behind the position (drawn solid). See vehicleEvidence. */
  observed?: boolean;
  /** A named vehicle positioned from a prediction rather than its own fix. See vehicleEvidence. */
  predicted?: boolean;
  /** From the poll's own resolution (VehicleMeta.routeId). A route row must answer "is anything running
   *  me" before it has fetched the shapes its variants are built from. */
  routeId?: string | null;
  /** By the same lookup the marker uses. */
  shapeId?: string | null;
  /** Its vehicle-map key, suffixed for the extra markers a selection draws. */
  vehicleId: string;
};

/**
 * One snapshot row as the evidence pass sees it. The single mapping: the map's dots and /api/sync's route
 * summary both call this, so they can't disagree about what a row means (a ghost to one and a live fix to
 * the other was the route-30 bug).
 *
 * No `sweptLive`: a sighting alone places nothing, so every row here carries its own placement
 * (VehiclePlacement).
 */
export function evidenceOf(record: VehicleRecord): EvidenceVehicle {
  const ghost = record.placement.source === "trip";
  return {
    // Every non-fix placement (translucent): both a TramTracker estimate and a timetable prediction,
    // hence the two named separately below.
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
 * What kind of evidence one vehicle provides, or null when none. Beyond isRunning:
 *
 *  · A selection's `~feed` duplicate is skipped: the same vehicle twice, which would let selecting
 *    something change its own route's dot.
 *  · A ghost is no evidence: no vehicle, only a trip, so nothing is known beyond the timetable (routes 5
 *    and 30, every service).
 *  · A named vehicle's prediction splits on `observed`, as the marker does: a prediction still anchored
 *    to a recent fix (ANCHOR_HALF_LIFE in scheduled-positions) or corroborated by the sweep is live.
 *    Otherwise we know which vehicle, not where: `unplaced`, Status.RUNNING. Tested before `approximate`,
 *    since every non-fix placement is flagged approximate and a prediction would read as a TramTracker
 *    estimate.
 *  · A stale fix is not evidence. A tram TramTracker can see arrives as approximate and one the schedule
 *    can place as `predicted`, so reaching here means nothing current is known.
 */
export function vehicleEvidence(
  vehicle: EvidenceVehicle,
  nowSeconds: number,
  staleSeconds: number,
): { gtfsr: boolean; tracker: boolean; unplaced: boolean } | null {
  if (vehicle.vehicleId.endsWith("~feed")) return null;
  if (!isRunning(vehicle)) return null;
  // A trip with nobody on it is a timetable claim (see above).
  if (vehicle.ghost)
    return { gtfsr: false, tracker: false, unplaced: false };
  // `observed`: a sighting still stands behind the prediction. Without one, Status.RUNNING.
  if (vehicle.predicted)
    return vehicle.observed
      ? { gtfsr: true, tracker: false, unplaced: false }
      : { gtfsr: false, tracker: false, unplaced: true };
  if (vehicle.approximate)
    return { gtfsr: false, tracker: true, unplaced: false };
  const fixAge = nowSeconds - (vehicle.timestampSec ?? 0);
  // Stale, and neither the sweep nor the schedule could place it.
  if (fixAge > staleSeconds)
    return { gtfsr: false, tracker: false, unplaced: false };
  return { gtfsr: true, tracker: false, unplaced: false };
}

/** The same rule over a whole vehicle map, by shape. */
export function shapeEvidence(
  vehicles: Iterable<EvidenceVehicle>,
  nowSeconds: number,
  staleSeconds: number,
): {
  gtfsr: Set<string>;
  /** Grouped by route in the same walk, so a vehicle can't be classified differently twice. Empty when
   *  vehicles carry no routeId. */
  routes: { gtfsr: Set<string>; tracker: Set<string>; unplaced: Set<string> };
  tracker: Set<string>;
  /** A named vehicle is on this and nothing can say where. See vehicleEvidence. */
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
