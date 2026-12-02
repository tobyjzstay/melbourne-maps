import type { VehicleDynamic, VehiclePlacementSource } from "@/types/vehicles";
import { roundCoord } from "./geo";

/**
 * Which source gets to say where a vehicle is: GTFS-R fixes, the TramTracker sweep and the schedule
 * pass overlap on the same fleet and disagree. Done once on the server (it was a useMemo over three
 * payloads on unsynchronised timers, so the marker depended on timer phase). Pure and typed on its own
 * inputs, so the precedence is testable without a feed.
 *
 * The order is load-bearing: reported fixes are the floor, the sweep only names trams, schedule
 * placements replace fixes, and ghosts fill trips nothing reports.
 */

/** A GTFS-R reported position, reduced to what the merge needs. */
export type FeedFix = {
  bearing?: number;
  /** Fleet number, falling back to trip id: the key every source agrees on. */
  id: string;
  latitude?: number;
  longitude?: number;
  /** Seconds. */
  timestamp?: number;
  tripId?: string;
};

export type SweptTram = {
  bearing?: number;
  /** A trusted fix has put this estimate more than two stops from where we drew it, twice running (see
   *  nextDispute in the sweep). */
  disputed?: boolean;
  /** The sweep's verdict on the feed's position (heading, sideways distance, agreement within two
   *  stops). Not freshness: route 30's fresh entries carry the reverse leg. */
  fixTrusted?: boolean;
  fleetNumber: string;
  latitude?: number;
  longitude?: number;
  /** atLayover or awaitingRun: TramTracker's flag, or the same state it doesn't flag. */
  parked?: boolean;
  routeId?: string | null;
  tripId?: string;
};

/** One placement from the schedule pass (app/api/scheduled-positions.ts). */
export type Placement = {
  anchored?: boolean;
  /** null where the geometry gives no tangent (see ScheduledPosition.bearing); `row` drops it, so the
   *  marker draws without an arrow. */
  bearing: number | null;
  delayMs: number;
  latitude: number;
  longitude: number;
  observed?: boolean;
  onShape: boolean;
  /** `vehicle` is placed from a reporting vehicle's own trip; `trip` is a service GTFS-R predicts stops
   *  for with nothing reporting it. */
  source: "trip" | "vehicle";
  tripId: string;
  vehicleId?: string;
};

export type MergeInput = {
  fixes: FeedFix[];
  /** Seconds. */
  placedAt?: number;
  placements: Placement[];
  scheduleEnded?: Iterable<string>;
  /** Unioned with the sweep's own flag: parked whichever source noticed. */
  scheduleParked?: Iterable<string>;
  scheduleUnschedulable?: Iterable<string>;
  /** When the sweep's positions were recomputed (every 15s), not when its boards were read (every
   *  30s); a board-read stamp aged past half a minute on a visibly moving marker. */
  sweptAt?: number;
  trams: SweptTram[];
};

/** A merged position. `companion` is the position it superseded: what the precedence tests read, and
 *  where the schedule tier gets the fix's timestamp for `reportedAt`. */
export type MergedVehicle = VehicleDynamic & {
  /** The other source's position for this vehicle, drawn only for the selected vehicle to show the gap
   *  between observation and estimate. */
  companion?: VehicleDynamic;
  /** For ghosts, which have no vehicle to name. */
  tripId?: string;
};

const hasCoordinates = (fix: FeedFix) =>
  fix.latitude != null && fix.longitude != null;

/** Rounds every row's coordinates (COORD_DP, ~0.11 m): the one constructor every row passes
 *  through, `companion` included. Unrounded positions went out at 13-15 decimal places. */
function row(
  id: string,
  source: VehiclePlacementSource,
  at: {
    bearing?: number | null;
    latitude: number;
    longitude: number;
    timestamp: number;
  },
  extra: Partial<MergedVehicle> = {},
): MergedVehicle {
  return {
    id,
    latitude: roundCoord(at.latitude),
    longitude: roundCoord(at.longitude),
    ...(at.bearing != null ? { bearing: Math.round(at.bearing) } : {}),
    timestamp: at.timestamp,
    placement: { source },
    ...extra,
    // After `extra`, so a caller can't reintroduce the full float. Whole ms: lateness comes from
    // minute-resolution timetables, so the fraction is an arithmetic artefact shipped every tick.
    ...(extra.delayMs != null ? { delayMs: Math.round(extra.delayMs) } : {}),
  };
}

/** Resolve the three sources into one position per vehicle, in no particular order. */
export function mergeVehicles({
  fixes,
  trams,
  placements,
  placedAt,
  scheduleEnded,
  scheduleParked,
  scheduleUnschedulable,
}: MergeInput): MergedVehicle[] {
  const parked = new Set<string>(scheduleParked ?? []);
  const ended = new Set<string>(scheduleEnded ?? []);
  const unschedulable = new Set<string>(scheduleUnschedulable ?? []);
  const merged = new Map<string, MergedVehicle>();
  const fixById = new Map<string, FeedFix>();

  // Reported fixes first, as the floor the later passes overwrite. A fix with no coordinates never
  // becomes a row.
  for (const fix of fixes) {
    fixById.set(fix.id, fix);
    if (!hasCoordinates(fix)) continue;
    merged.set(
      fix.id,
      row(
        fix.id,
        "fix",
        {
          bearing: fix.bearing,
          latitude: fix.latitude as number,
          longitude: fix.longitude as number,
          timestamp: fix.timestamp ?? 0,
        },
        { observed: true, ...(fix.tripId ? { tripId: fix.tripId } : {}) },
      ),
    );
  }

  // The sweep, for identity only: TramTracker says which tram is on a trip, never where. A board
  // sighting advanced along a stop plan by a clock is wrong by hundreds of metres when the plan is (9%
  // of trams were on a leg their matched trip doesn't contain). A named trip is Status.RUNNING rather
  // than a SCHEDULED ghost: most of the tram fleet, since the GTFS-R tram feed carries a fraction.
  const tramByTrip = new Map<string, string>();
  for (const tram of trams) {
    if (tram.parked) parked.add(tram.fleetNumber);
    // A parked tram's marker is hidden, so naming a trip after it would resurrect it.
    if (tram.parked || !tram.tripId) continue;
    tramByTrip.set(tram.tripId, tram.fleetNumber);
  }

  // The schedule replaces a reported position unconditionally, since a placement carries its fix
  // forward (see anchor()). Against the next reported fix it is closer at every quantile: p50 194m vs
  // 360m metro, 169m vs 232m bus, 335m vs 1375m V/Line.
  for (const placement of placements) {
    if (placement.source !== "vehicle" || !placement.vehicleId) continue;
    const held = merged.get(placement.vehicleId);
    // A placement for a vehicle the feed has dropped has nothing to attach to.
    if (!held || held.placement.source === "tracker") continue;
    merged.set(placement.vehicleId, {
      ...row(
        placement.vehicleId,
        "schedule",
        {
          bearing: placement.bearing,
          latitude: placement.latitude,
          longitude: placement.longitude,
          timestamp: placedAt ?? 0,
        },
        {
          anchored: placement.anchored,
          delayMs: placement.delayMs,
          onShape: placement.onShape,
          observed: placement.observed,
          tripId: placement.tripId,
        },
      ),
      companion: held,
      // The hide gates ask whether the vehicle has gone quiet, which this row's recompute timestamp
      // can't answer; without it the finished-run cutoff is off for every promoted vehicle.
      ...(held.timestamp > 0 ? { reportedAt: held.timestamp } : {}),
    });
  }

  // Ghosts: GTFS-R predicts this trip's stops while nothing reports running it. Keyed by trip; a
  // fabricated fleet number sent everything downstream looking for rolling stock.
  for (const placement of placements) {
    if (placement.source !== "trip") continue;
    if (merged.has(placement.tripId)) continue;
    // Named by the sweep, unless that fleet number is already a row: the feed may report the same tram
    // on a different trip, and re-keying would overwrite a measured position with a timetabled one.
    const named = tramByTrip.get(placement.tripId);
    const id = named && !merged.has(named) ? named : placement.tripId;
    // `trip` is a ghost, `schedule` a named vehicle the timetable placed (see vehicleEvidence).
    const anonymous = id === placement.tripId;
    merged.set(
      id,
      row(
        id,
        anonymous ? "trip" : "schedule",
        {
          bearing: placement.bearing,
          latitude: placement.latitude,
          longitude: placement.longitude,
          timestamp: placedAt ?? 0,
        },
        {
          delayMs: placement.delayMs,
          onShape: placement.onShape,
          tripId: placement.tripId,
        },
      ),
    );
  }

  // State flags last and across every source, so a vehicle is flagged whichever source placed it.
  // They are independent: the map's hide gates read them and a vehicle can carry several.
  for (const [id, vehicle] of merged) {
    if (parked.has(id))
      vehicle.placement = { ...vehicle.placement, parked: true };
    if (ended.has(id)) vehicle.placement = { ...vehicle.placement, ended: true };
    if (unschedulable.has(id))
      vehicle.placement = { ...vehicle.placement, unschedulable: true };
  }

  return dropSupersededConsists([...merged.values()]);
}

/** The M/T car numbers in a rail consist's id ("1635T-869M-870M" is three cars). Other ids yield none
 *  and are never deduped. */
function carsOf(id: string): string[] {
  return id
    .toUpperCase()
    .split("-")
    .filter((part) => /^\d+[MT]$/.test(part));
}

/**
 * The feed briefly reports a car in two consists while a unit couples or decouples (a 3-car
 * "…-869M-870M" and the 6-car it just joined), so the map drew the train twice. For each shared car
 * the freshest report wins (newest observation, then larger consist, then id); a consist losing any
 * car is dropped whole.
 *
 * Ranked on `reportedAt ?? timestamp`, the underlying observation: every schedule placement shares
 * one recompute stamp, which would leave consist size to decide.
 */
function dropSupersededConsists(vehicles: MergedVehicle[]): MergedVehicle[] {
  const cars = new Map<string, string[]>();
  for (const vehicle of vehicles) {
    const parts = carsOf(vehicle.id);
    if (parts.length > 0) cars.set(vehicle.id, parts);
  }
  if (cars.size === 0) return vehicles;

  const observedAt = (vehicle: MergedVehicle) =>
    vehicle.reportedAt ?? vehicle.timestamp;
  const better = (a: MergedVehicle, b: MergedVehicle) => {
    if (observedAt(a) !== observedAt(b)) return observedAt(a) > observedAt(b);
    const [carsA, carsB] = [cars.get(a.id)!.length, cars.get(b.id)!.length];
    if (carsA !== carsB) return carsA > carsB;
    return a.id > b.id;
  };

  const owner = new Map<string, MergedVehicle>();
  for (const vehicle of vehicles) {
    for (const car of cars.get(vehicle.id) ?? []) {
      const held = owner.get(car);
      if (!held || better(vehicle, held)) owner.set(car, vehicle);
    }
  }
  return vehicles.filter((vehicle) =>
    (cars.get(vehicle.id) ?? []).every((car) => owner.get(car) === vehicle),
  );
}
