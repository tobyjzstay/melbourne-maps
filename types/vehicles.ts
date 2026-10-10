import type { RouteId } from "@/generated/route-ids";
import type { Feed } from "@/types/feed";
import type { VehicleMeta } from "@/types/vehicle";

/**
 * Where every vehicle is, narrowed to what the client is actually drawing.
 *
 * ONE ENDPOINT REPLACING THREE. The app polled /api/gtfs/vehiclepositions (62.6 KB),
 * /api/tramtracker/live (42.2 KB) and /api/scheduled-positions (36.4 KB) on three separate 15s
 * timers — 141 KB a beat, ~34 MB an hour per client, for three overlapping answers to one question
 * that the client then reconciled itself.
 *
 * The three were never peers. scheduled-positions already reads the other two (getLatestFeed,
 * tramTrackerLive) plus tripupdates and places everything from them: 484 of its 555 placements carry
 * a real fix forward rather than coming from the timetable alone. It is the merge, missing only the
 * trams it deliberately defers to TramTracker for. So this is not three sources folded together —
 * it is two sources, one placement pipeline, one answer.
 *
 * ONE SNAPSHOT INSTANT (see `timestamp`). This is a correctness fix, not tidiness. Three unsynchronised
 * timers meant the client reconciled three snapshots taken at three different moments, so whether a
 * tram got the sweep's estimate or the feed's stale fix depended on timer phase.
 *
 * STATELESS, DELIBERATELY. Every response carries every vehicle in the slices asked for, whole.
 *
 * It was a cursor protocol once — the client named what it held and the server sent `added`/`moved`/
 * `removed` against it — which suppressed the identity half of each record and cost about half the
 * bytes. It also meant the two sides had to agree about what the client held, and there is no useful
 * way to notice when they stop: a position for a vehicle the client has dropped is silently
 * discarded, and the server, believing the client has it, keeps sending only that position forever.
 * Nothing re-syncs, because from the cursor's point of view nothing is wrong.
 *
 * None of that can happen to an array. A lost response costs one tick of staleness, a response that
 * arrives out of order is simply a slightly older picture, and a client that has been asleep for an
 * hour is correct on its first poll. The price is sending each vehicle's route and trip every tick
 * rather than when they change — measured at 1.9x the bytes on a 366-vehicle snapshot, 1.7x at peak.
 *
 * `/api/sync` keeps its cursors, because there the saving is real: alerts are 25 KB that change a few
 * times a day. Here the whole payload changes every tick by definition — these are POSITIONS.
 */

/** One slice of the network to send: a whole mode, or a single route.
 *
 *  KEYED ON Feed, NOT RouteType. The two disagree exactly where it matters: rail-replacement buses
 *  are typed UrbanRail by the source feed and retagged to ReplacementBus by ingest, and mode grouping
 *  is by the folder-derived feed throughout the app (see app/lib/modes.ts). route_type here would put
 *  replacement buses in with metro trains, which is the one place the client is careful not to.
 *
 *  Slices may OVERLAP — asking for a route inside a mode you already asked for is not an error, it is
 *  just redundant, and the server returns each vehicle once. The previous design had to forbid it,
 *  because a vehicle arriving under two cursors could not be reconciled; with no cursors there is
 *  nothing to reconcile.
 *
 *  PER-ROUTE CHECKBOXES STAY CLIENT-SIDE. Unchecking 5 of 400 bus routes is a render gate, not a
 *  subscription: naming 395 route ids in a query string to avoid sending 5 vehicles is the wrong
 *  trade in both directions.
 */
export type VehicleSlice = {
  feeds: Feed[];
  routes: RouteId[];
};

/** The static half: what the server worked out about this vehicle's trip. */
export type VehicleIdentity = {
  meta: VehicleMeta;
  startDate?: string;
  startTime?: string;
  tripId?: string;
};

/** The half that moves. Split out because the merge's superseded position has no identity of its own
 *  — see MergedVehicle.companion, which never leaves the server. */
export type VehicleDynamic = {
  /** The position was built by carrying the vehicle's OWN last fix forward along its shape, rather
   *  than from the timetable alone. The fix is part of the position, decaying (ANCHOR_HALF_LIFE). */
  anchored?: boolean;
  bearing?: number;
  /** Lateness applied to a placement, ms, positive is late — carried so a placement can be measured
   *  against the fix it came from without re-deriving it (see ScheduledPosition.delayMs). */
  delayMs?: number;
  /** The client's vehicle key: fleet number, falling back to trip id. */
  id: string;
  latitude: number;
  longitude: number;
  /** A live observation stands behind this position, which is what the map draws SOLID.
   *
   *  NOT derivable from `source`, which is why it is its own field: a tracker estimate is solid only
   *  while the feed's fix for that tram is trusted, and a schedule placement only while enough of the
   *  fix it was built from survives. Same flag, two different tests, one meaning. */
  observed?: boolean;
  /** True when the position sits on the trip's geometry rather than the chord between two stops. */
  onShape?: boolean;
  /** Which source placed it — what decides solid vs ghost, and the one thing the client must not have
   *  to work out for itself from three payloads arriving at three different times. */
  placement: VehiclePlacement;
  /** Seconds. When the vehicle behind this position last actually REPORTED, where that differs from
   *  `timestamp` — i.e. wherever an estimate replaced a fix. The hide gates ask whether a vehicle has
   *  gone quiet, and `timestamp` cannot answer that: it is the recompute, fresh by construction. */
  reportedAt?: number;
  /** Seconds. The instant the placement is FOR, not when it was computed. */
  timestamp: number;
};

/**
 * How this vehicle came to be where it is drawn, in the precedence the merge applies.
 *
 *   tracker   a TramTracker board sighting, advanced to now. Beats a reported fix for trams and is
 *             taken first: 125m median error against the fix's 318m, closer in 82% of 1365 pairs.
 *   schedule  the timetable, for a vehicle that IS reporting — usually carrying that vehicle's own
 *             fix forward (see `anchored`), and closer than the raw fix at every quantile.
 *   fix       the raw GTFS-R position, where nothing better claimed the vehicle.
 *   trip      the timetable alone, for a service GTFS-R predicts stops for with nothing reporting it.
 *             A ghost: keyed by trip, because there is no vehicle to name.
 *
 * `parked`, `ended` and `unschedulable` are orthogonal to all four and may combine: they say what
 * STATE the vehicle is in, not who placed it, and the map's hide gates read them. `parked` is unioned
 * across sources, because a vehicle at a layover is parked whichever source noticed — TramTracker's own atLayover flag, the awaitingRun state it does not
 * flag, and the schedule pass's inference for a tram TramTracker cannot speak for. Keeping it one
 * field is what stops the map, the status dots and the search rows disagreeing about which vehicles
 * count as running.
 *
 * "The position is DERIVED" is not a field here because it is exactly `source !== "fix"`.
 */
export type VehiclePlacementSource = "fix" | "schedule" | "tracker" | "trip";

export type VehiclePlacement = {
  /** The vehicle's run is over — it has reached the end of the trip it was placed on. */
  ended?: boolean;
  parked?: boolean;
  source: VehiclePlacementSource;
  /** No usable schedule could be found for it, so nothing can say where it should be. */
  unschedulable?: boolean;
};

/**
 * GET /api/vehicles?feeds=0,400&routes=aus:vic:vic-03-57:&pin=7006
 *
 * `feeds` and `routes` are what to send; anything unrecognised matches nothing, which is the same
 * answer as a mode with nothing running. There is no cursor, no `since`, and nothing to get wrong:
 * the response is the whole of what was asked for, as of one instant.
 *
 * `pin` is a vehicle id that bypasses the filter entirely. Not a convenience: app/map/vehicles.tsx
 * gates on `!isSelected && !activeFeeds.has(routeFeed)`, so a selected vehicle is drawn with its own
 * mode switched off, and selecting a search hit for a mode you are not showing has to keep working.
 */
export type VehicleRequest = VehicleSlice & {
  pin?: string;
};

export type VehicleRecord = VehicleDynamic & VehicleIdentity;

/**
 * The selected vehicle, with the position the merge SUPERSEDED alongside it.
 *
 * Only the selection carries one, and the pair is read in one direction: the record itself is where the
 * vehicle IS (the estimate, drawn solid), and `companion` is where it was last actually SEEN (the raw
 * fix, drawn translucent). Browsing shows one marker per vehicle — the better position, which is what
 * the merge exists to pick. Opening one is what asks the second question, "and where was it reported?",
 * so that is when the second marker appears.
 *
 * The two used to be drawn the other way round, the stale fix solid and the estimate hollowed out, which
 * said the opposite of what the merge had decided (see the precedence in app/lib/vehicle-merge.ts: the
 * placement is closer than the raw fix at every quantile).
 */
export type PinnedVehicle = VehicleRecord & {
  companion?: VehicleDynamic;
};

/**
 * What GET /api/vehicles answers with: every vehicle in the slices asked for, as of one instant.
 *
 * ONE `timestamp` FOR ALL OF IT. Three endpoints on three unsynchronised timers used to leave the
 * client reconciling snapshots taken at three different moments, so which marker a tram got
 * depended on timer phase. Everything below is true at the same instant.
 */
export type VehicleResponse = {
  /** The pinned vehicle, whatever the filter says. Absent when nothing can place it. */
  pinned?: PinnedVehicle;
  /** Server clock, ms — the instant every position below is FOR. */
  timestamp: number;
  vehicles: VehicleRecord[];
};
