import type { RouteId } from "@/generated/route-ids";
import type { Feed } from "@/types/feed";
import type { VehicleMeta } from "@/types/vehicle";

/**
 * Where every vehicle is, narrowed to what the client draws: one endpoint for what used to be three polls
 * (141 KB a 15 s beat), answered as of one instant. Stateless on purpose: every response carries every
 * vehicle asked for, whole. A cursor protocol halved the bytes, but a client and server that disagreed
 * about what the client held never noticed or re-synced; whole arrays cost 1.9x on a 366-vehicle snapshot.
 */

/** One slice of the network to send: a whole mode, or a single route. Keyed on Feed, not RouteType, because
 *  the app groups modes by feed (see app/lib/modes.ts); rail-replacement buses are where the two disagree.
 *  Slices may overlap; each vehicle is returned once. Per-route checkboxes stay client-side. */
export type VehicleSlice = {
  feeds: Feed[];
  routes: RouteId[];
};

export type VehicleIdentity = {
  meta: VehicleMeta;
  startDate?: string;
  startTime?: string;
  tripId?: string;
};

/** The half that moves, split out so a superseded position (`companion`) can be sent without an identity. */
export type VehicleDynamic = {
  /** Built by carrying the vehicle's own last fix forward along its shape, rather than from the timetable
   *  alone; the fix's weight decays (ANCHOR_HALF_LIFE). */
  anchored?: boolean;
  bearing?: number;
  /** Lateness applied to the placement, ms, positive is late. */
  delayMs?: number;
  /** Fleet number, falling back to trip id. */
  id: string;
  latitude: number;
  longitude: number;
  /** A live observation stands behind this position, so the map draws it solid. Not derivable from `source`:
   *  a tracker estimate is solid only while the feed's fix is trusted, a schedule placement only while
   *  enough of its fix survives. */
  observed?: boolean;
  /** On the trip's geometry rather than the chord between two stops. */
  onShape?: boolean;
  placement: VehiclePlacement;
  /** Seconds. When the vehicle last actually reported, where an estimate replaced its fix. The hide gates ask
   *  whether a vehicle has gone quiet, which `timestamp` (the recompute) can't answer. */
  reportedAt?: number;
  /** Seconds. The instant the placement is for, not when it was computed. */
  timestamp: number;
};

/**
 * Who placed the vehicle, in the merge's precedence:
 *
 *   tracker   a TramTracker board sighting, advanced to now. Beats a fix for trams: 125 m median error
 *             against the fix's 318 m.
 *   schedule  the timetable, for a vehicle that is reporting, usually carrying its own fix forward (see
 *             `anchored`).
 *   fix       the raw GTFS-R position, where nothing better claimed the vehicle.
 *   trip      the timetable alone, for a service nothing reports. A ghost, keyed by trip.
 *
 * `parked`, `ended` and `unschedulable` are state, orthogonal to source. `parked` is unioned across sources
 * (TramTracker's atLayover, its unflagged awaitingRun, the schedule pass's inference) so the map, the status
 * dots and the search rows agree on what's running.
 */
export type VehiclePlacementSource = "fix" | "schedule" | "tracker" | "trip";

export type VehiclePlacement = {
  /** The vehicle has reached the end of the trip it was placed on. */
  ended?: boolean;
  parked?: boolean;
  source: VehiclePlacementSource;
  /** No usable schedule, so nothing can say where it should be. */
  unschedulable?: boolean;
};

/**
 * GET /api/vehicles?feeds=0,400&routes=aus:vic:vic-03-57:&pin=7006
 *
 * Unrecognised feeds or routes match nothing. `pin` is a vehicle id sent regardless of the filter, since a
 * selected vehicle is drawn even with its mode switched off.
 */
export type VehicleRequest = VehicleSlice & {
  pin?: string;
};

export type VehicleRecord = VehicleDynamic & VehicleIdentity;

/**
 * The selected vehicle, with the position the merge superseded: the record is where it is drawn solid, and
 * `companion` the other source's position (usually the raw fix), drawn translucent. Only the selection
 * carries one.
 */
export type PinnedVehicle = VehicleRecord & {
  companion?: VehicleDynamic;
};

/** What GET /api/vehicles answers with: every vehicle in the slices asked for, all as of `timestamp`. */
export type VehicleResponse = {
  /** Whatever the filter says; absent when nothing can place it. */
  pinned?: PinnedVehicle;
  /** Server clock, ms: the instant every position is for. */
  timestamp: number;
  vehicles: VehicleRecord[];
};
