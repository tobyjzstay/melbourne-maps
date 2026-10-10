import type { VehicleDynamic, VehiclePlacementSource } from "@/types/vehicles";
import { roundCoord } from "./geo";

/**
 * WHICH SOURCE GETS TO SAY WHERE A VEHICLE IS.
 *
 * Three sources overlap on the same fleet and disagree, and this is the one place that resolves them.
 * It lived in a 265-line useMemo in app/map/maps.tsx, which meant the rules were applied to three
 * payloads arriving on three unsynchronised 15s timers — so which marker you got depended on timer
 * phase — and that every client re-derived an answer identical for all of them.
 *
 * Pure, and typed on its own inputs rather than on protobuf and sweep types, so the precedence can be
 * tested without a feed. The plumbing that adapts the real sources is the caller's.
 *
 * THE ORDER IS LOAD-BEARING AND MEASURED. Each step may only overwrite what an earlier one has not
 * claimed, so reordering them silently changes which source wins:
 *
 *   1. the sweep's tram estimates   — 125m median error against the reported fix's 318m
 *   2. the schedule's placements    — only where the fix is stale; ~300m (bus) to ~500m (metro)
 *   3. the reported fix             — whatever is left
 *   4. the schedule's ghosts        — trips GTFS-R predicts with nothing reporting them
 */

/** A GTFS-R reported position, reduced to what the merge needs. */
export type FeedFix = {
  bearing?: number;
  /** Fleet number, falling back to trip id — the key every source agrees on. */
  id: string;
  latitude?: number;
  longitude?: number;
  /** Seconds. */
  timestamp?: number;
  tripId?: string;
};

/** A tram TramTracker has placed from its stop boards. */
export type SweptTram = {
  bearing?: number;
  /** A reported fix that passed every test we have for it has put this estimate more than two stops
   *  from where we drew it, twice running (see nextDispute in the sweep). The two then swap roles. */
  disputed?: boolean;
  /** The sweep's own verdict on the feed's position for this tram — heading, sideways distance from
   *  our line, and agreement to within two stops. NOT freshness: route 30's entries are perfectly
   *  fresh and carry the reverse leg, so freshness alone marked junk as observed. */
  fixTrusted?: boolean;
  fleetNumber: string;
  latitude?: number;
  longitude?: number;
  /** atLayover or awaitingRun — TramTracker's own flag, and the same state it does not flag. */
  parked?: boolean;
  routeId?: string | null;
  tripId?: string;
};

/** One placement from the schedule pass (app/api/scheduled-positions.ts). */
export type Placement = {
  anchored?: boolean;
  /** NULL where the geometry could not give a tangent — see ScheduledPosition.bearing. `row` drops a
   *  null rather than rounding it, so the vehicle reaches the client with no bearing at all and its
   *  marker draws without an arrow. */
  bearing: number | null;
  delayMs: number;
  latitude: number;
  longitude: number;
  observed?: boolean;
  onShape: boolean;
  /** `vehicle` is placed from a reporting vehicle's own trip; `trip` is a service GTFS-R predicts
   *  stops for with nothing reporting it at all. */
  source: "trip" | "vehicle";
  tripId: string;
  /** Absent for a `trip` placement, which by definition has no vehicle. */
  vehicleId?: string;
};

export type MergeInput = {
  fixes: FeedFix[];
  /** When the schedule placements are current to, seconds. */
  placedAt?: number;
  placements: Placement[];
  /** Vehicle ids whose run the schedule pass judged to be over. */
  scheduleEnded?: Iterable<string>;
  /** Vehicle ids the schedule pass judged to be sitting at a layover. Unioned with the sweep's own
   *  flag, because a vehicle is parked whichever source noticed. */
  scheduleParked?: Iterable<string>;
  /** Vehicle ids the schedule pass could find no usable schedule for. */
  scheduleUnschedulable?: Iterable<string>;
  /** When the sweep's positions were RECOMPUTED (every 15s), not when the boards behind them were
   *  read (every 30s). A marker stamped with the board read sat visibly moving while its own badge
   *  aged past half a minute. */
  sweptAt?: number;
  trams: SweptTram[];
};

/** A merged position, plus the position it SUPERSEDED. Nothing is drawn from `companion` — it is the
 *  merge's own record of what each tier beat, which is how the precedence tests read the decision, and
 *  how the schedule tier recovers the fix's timestamp for `reportedAt`. It stops at the snapshot. */
export type MergedVehicle = VehicleDynamic & {
  /** The OTHER source's position for this same vehicle — the reported fix under an estimate, or the
   *  estimate under a fix that has disputed it. Drawn only for the selected vehicle, where the whole
   *  point is to show the gap between observation and estimate rather than describe it. */
  companion?: VehicleDynamic;
  /** The trip this placement belongs to, for the ghosts that have no vehicle to name. */
  tripId?: string;
};

const placed = (fix: FeedFix) =>
  fix.latitude != null && fix.longitude != null;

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
    // After `extra`, so a caller cannot reintroduce the full float by passing its own. Whole ms: the
    // lateness is derived from minute-resolution timetables, so the fractional part is an artefact of
    // the arithmetic and ten digits of it are shipped per vehicle, every tick.
    ...(extra.delayMs != null ? { delayMs: Math.round(extra.delayMs) } : {}),
  };
}

/**
 * EVERY ROW IS ROUNDED HERE, once, for every source.
 *
 * COORD_DP is 6 — about 0.11 m, finer than GPS — and its own comment names live vehicle positions as
 * one of the things it governs. The old /api/gtfs/vehiclepositions did this in serializeForClient;
 * replacing that endpoint dropped it, and positions went out at 13-15 decimal places, which is nine
 * incompressible digits per coordinate and two coordinates per vehicle.
 *
 * In the merge rather than at serialisation because this is the one constructor every row passes
 * through — including the superseded `companion`, which is built the same way.
 */

/**
 * Resolve the three sources into one position per vehicle.
 *
 * Returns rows in no particular order; the caller keys them.
 */
export function mergeVehicles({
  fixes,
  trams,
  placements,
  placedAt,
  scheduleEnded,
  scheduleParked,
  scheduleUnschedulable,
  sweptAt,
}: MergeInput): MergedVehicle[] {
  const parked = new Set<string>(scheduleParked ?? []);
  const ended = new Set<string>(scheduleEnded ?? []);
  const unschedulable = new Set<string>(scheduleUnschedulable ?? []);
  const merged = new Map<string, MergedVehicle>();
  const fixById = new Map<string, FeedFix>();

  // 3, done first so the later passes can overwrite it: a reported position is the floor, not the
  // preference. A fix with no coordinates is not a position at all and never becomes a row.
  for (const fix of fixes) {
    fixById.set(fix.id, fix);
    if (!placed(fix)) continue;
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
        // A reported position IS the observation, so it is solid by construction.
        { observed: true, ...(fix.tripId ? { tripId: fix.tripId } : {}) },
      ),
    );
  }

  // 1. THE SWEEP. The estimate is the default marker for a tram it has placed, even when the feed
  // reports that same tram: over 1365 (tram, instant) pairs the estimate sat a median 125m from the
  // truth and the drawn fix 318m, the estimate closer in 82% of cases. The cause is structural — the
  // tram feed never delivers a fix fresher than 76s, which at Melbourne's ~16km/h is ~370m of travel.
  /** Trips a placed tram is already running, so the ghost pass doesn't draw a second, driverless
   *  marker for a service that is on the map with a tram on it. */
  const heldTrips = new Set<string>();
  for (const tram of trams) {
    if (tram.parked) parked.add(tram.fleetNumber);
    if (!tram.routeId || tram.latitude == null || tram.longitude == null)
      continue;
    if (tram.tripId) heldTrips.add(tram.tripId);
    const fix = fixById.get(tram.fleetNumber);
    const reported = fix && placed(fix) ? merged.get(tram.fleetNumber) : undefined;
    const estimate = row(
      tram.fleetNumber,
      "tracker",
      {
        bearing: tram.bearing,
        latitude: tram.latitude,
        longitude: tram.longitude,
        timestamp: sweptAt ?? 0,
      },
      {
        // SOLID only while the feed's position for this tram is trusted — and a tram the feed cannot
        // see at all, over a hundred of them, has nothing to show, so it stays a ghost.
        ...(reported && tram.fixTrusted ? { observed: true } : {}),
        ...(tram.tripId ? { tripId: tram.tripId } : {}),
      },
    );
    if (reported && tram.disputed) {
      // The estimate is the better marker in general; it is not the better marker when an observation
      // keeps insisting the tram is somewhere else entirely. An honestly-late position beats a
      // confident fabrication, so the two swap roles and the fix keeps the primary row.
      merged.set(tram.fleetNumber, { ...reported, companion: estimate });
      continue;
    }
    merged.set(
      tram.fleetNumber,
      reported ? { ...estimate, companion: reported } : estimate,
    );
  }

  // 2. THE SCHEDULE, for everything the sweep does not speak for. A vehicle placement REPLACES a
  // reported position unconditionally: it waited for the fix to go stale until the placement learned
  // to carry that fix forward (see anchor()), at which point waiting only meant drawing the worse of
  // the two for three minutes. Measured against the next reported fix the placement is closer at
  // every quantile, not just the median — p50 194m against 360m for metro, 169m against 232m for a
  // bus, 335m against 1375m for V/Line.
  for (const placement of placements) {
    if (placement.source !== "vehicle" || !placement.vehicleId) continue;
    const held = merged.get(placement.vehicleId);
    // A tram's row is the sweep's business, and a placement for a vehicle the feed has dropped
    // entirely has nothing to attach to.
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
      // WHAT THE HIDE GATES COUNT FROM. Their question is whether the vehicle has gone quiet, and the
      // row's own timestamp can no longer answer it — it is the recompute, fresh by construction.
      // Without this, promoting the placement silently switches off the finished-run cutoff for every
      // vehicle on the map.
      ...(held.timestamp > 0 ? { reportedAt: held.timestamp } : {}),
    });
  }

  // 4. THE GHOSTS: GTFS-R is predicting this trip's stops while nothing reports running it, so the
  // placement is the only thing there is to draw. Keyed by TRIP — there is no vehicle to name, and
  // giving it a fabricated fleet number sent everything downstream looking for rolling stock.
  for (const placement of placements) {
    if (placement.source !== "trip") continue;
    if (heldTrips.has(placement.tripId)) continue;
    if (merged.has(placement.tripId)) continue;
    merged.set(
      placement.tripId,
      row(
        placement.tripId,
        "trip",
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

  // The STATE flags are applied last and across every source, so a tram standing at Melbourne
  // University is flagged whichever source placed it. They are orthogonal to each other and to the
  // placement — the map's hide gates read them, and a vehicle can be more than one at once.
  for (const [id, vehicle] of merged) {
    if (parked.has(id))
      vehicle.placement = { ...vehicle.placement, parked: true };
    if (ended.has(id)) vehicle.placement = { ...vehicle.placement, ended: true };
    if (unschedulable.has(id))
      vehicle.placement = { ...vehicle.placement, unschedulable: true };
  }

  return dropSupersededConsists([...merged.values()]);
}

/** The M/T car numbers in a rail consist's id — "1635T-869M-870M" is three cars. Bus, tram and V/Line
 *  ids have no such segment, so they yield nothing and are never deduped. */
function carsOf(id: string): string[] {
  return id
    .toUpperCase()
    .split("-")
    .filter((part) => /^\d+[MT]$/.test(part));
}

/**
 * A PHYSICAL RAIL CAR CANNOT BE IN TWO CONSISTS AT ONCE, yet the feed briefly reports both while a
 * unit couples or decouples — a 3-car "…-869M-870M" and the 6-car it has just joined. Both are
 * distinct vehicle ids, so nothing upstream of here separates them and the map drew the same train
 * twice, in two places.
 *
 * For each shared car the freshest report wins: newest observation, then the larger consist, then the
 * id for stability. A consist superseded on ANY of its cars is dropped whole — a half-claimed consist
 * is not a train that exists.
 *
 * Ranked on `reportedAt ?? timestamp`, so it is the underlying OBSERVATION that decides and not the
 * recompute stamp an estimate carries: every schedule placement shares one of those, which would make
 * the comparison a coin-toss decided by consist size.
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
