import type { VariantKind } from "@/app/lib/variants";
// Next arriving services at a stop (TramTracker-style board). Assembled from the
// GTFS static schedule and, when available, overlaid with PTV Timetable API
// real-time estimates. Times are ISO UTC strings so the client renders one
// consistent countdown for both scheduled and estimated.

export type StopDeparture = {
  /** Destination shown to riders (trip or stop headsign). */
  destination: string;
  directionId: number | null;
  /** True when this stop is the service's terminus (its last stop): a drop-off only, so it
   *  belongs on the "Arrivals" board rather than "Departures". */
  dropOffOnly?: boolean;
  /** The trip's terminus (last-stop) arrival, ISO UTC. Bounds the running window precisely per trip —
   *  the board shows the running dot only while now ∈ [origin, end]. Preferred over origin+duration,
   *  which uses the variant's representative duration and so misfires for a merged variant's longer or
   *  shorter trips. Absent for rows built without a full schedule (pure TramTracker predictions). */
  endScheduled?: string;
  /** Primary real-time predicted departure (TramTracker preferred, else PTV), ISO
   *  UTC, or null when no live estimate. */
  estimated: string | null;
  /** PTV predicted departure, ISO UTC (null when none). */
  estimatedPtv?: string | null;
  /** TramTracker predicted departure, ISO UTC (null when none). */
  estimatedTt?: string | null;
  /** A run this vehicle is scheduled to make LATER, not the one it's on now. Its vehicle is live, but on
   *  a different trip — so it must not read as LIVE, which otherwise follows from the row naming a
   *  vehicle that's on the map. See the dot rules in DeparturesBoard. */
  future?: boolean;
  /** The trip's origin (first-stop) departure, ISO UTC. With the trip's duration it bounds the
   *  running window [origin, origin+duration], so the board shows the SCHEDULED dot only while the
   *  service is actually en route — matching the Services board (there a row's `scheduled` IS the
   *  origin). Absent for rows built without a schedule (pure TramTracker predictions). */
  originScheduled?: string;
  /** The stop `scheduled` belongs to, on a Services row — the trip's first. Lets the board pair the
   *  scheduled origin with a live estimate for the SAME stop, so the row reads like a stop-timeline row
   *  (struck-through schedule, estimate beside it) rather than a bare timetable time. */
  originStopId?: string | null;
  /** Effective rail platform number (e.g. "1"), when known: the live PTV `platform_number` when present,
   *  else the GTFS scheduled `platform_code`. Null/absent → no badge. (Metro only; V/Line has none.) */
  platform?: string | null;
  routeId: string;
  /** Route short name / number (e.g. "19", "Frankston"). */
  routeNumber: string;
  /** GTFS route_type (0 tram, 1 metro-ish, 2/3 rail, bus codes, …). */
  routeType: number;
  /** Scheduled departure, ISO UTC. For a TramTracker-sourced row (no schedule) this
   *  equals the prediction so the countdown still renders. */
  scheduled: string;
  /** The GTFS *scheduled* platform (before any live override). When it differs from `platform`, the
   *  service has been moved to a different platform on the day — the board shows that as a change. */
  scheduledPlatform?: string | null;
  /** GTFS service date (YYYYMMDD) this row belongs to — the day its trip's stop_times
   *  are anchored to. Present for schedule-backed rows (and TramTracker rows that matched
   *  one); lets selecting the trip show its real per-stop schedule. Absent for pure
   *  TramTracker predictions with no matching schedule. */
  serviceDate?: string;
  /** The trip's geometry (shape_id) — resolves the route *variant* client-side
   *  via variantKinds/variantSuffix, so the board's icon matches the panel. */
  shapeId: string | null;
  /** Explicit route-variant suffix (e.g. tram "a") when known from the source; the
   *  client falls back to deriving it from the shape otherwise. */
  suffix?: string;
  /** THE SERVER'S OWN VERDICT ON `shapeId` — the same pair a vehicle carries (VehicleMeta.isMain /
   *  .kind), from the same `shapeVehicleAttributes` table, so a board row, a map marker and a filter's
   *  variant row cannot disagree about whether a run is the main one.
   *
   *  The client used to derive this itself from `shapeDetails`, which is LAZILY filled: on a stop whose
   *  shapes had not been fetched the answer came back "not judged", the suffix was withheld, and an
   *  arrival on a side variant read as the plain route. Absent only where the row has no shape at all
   *  (a TramTracker prediction), and there `suffix` speaks for it. */
  isMain?: boolean;
  variantKind?: VariantKind;
  tripId: string;
  /** This row is a live vehicle running a trip that ISN'T in today's schedule (an added/off-schedule
   *  run surfaced from the vehicle feed). Its status dot shows UNSCHEDULED, not LIVE — a live position
   *  alone isn't "live" unless the trip is also scheduled. */
  unscheduled?: boolean;
  /** Physical tram fleet number (TramTracker rows) — lets a row locate the live tram. */
  vehicleNo?: number | null;
  /** Raw vehicle/fleet identifier from the source (numeric tram number, or a train
   *  car-set id like "301M-1001T-302M"). Unlike vehicleNo it isn't restricted to numbers,
   *  so getFleet can derive class/accessibility for any mode, and it matches the live
   *  vehicleMap key (GTFS-RT vehicle.id) for trains too. */
  vehicleRef?: string | null;
};

/** Which real-time source supplied the estimates on the board. */
export type DepartureSource = "tramtracker" | "ptv" | "schedule";

export type StopDeparturesResponse = {
  departures: StopDeparture[];
  /** True when real-time estimates were requested and merged (PTV configured + stop matched). */
  live: boolean;
  /** Schedule-first response: the GTFS schedule returned immediately while the live overlay builds in the
   *  background (first hit on a cold stop). The client should re-poll shortly to pick up the live data. */
  pending?: boolean;
  /** The real-time source used ("schedule" when none was available). */
  source: DepartureSource;
  stopId: string;
};

/** Merged next-departures board across all platforms of a rail station (see /api/departures/station). */
export type StationDeparturesResponse = {
  departures: StopDeparture[];
  live: boolean;
  /** See StopDeparturesResponse.pending. */
  pending?: boolean;
  source: DepartureSource;
  stopIds: string[];
};
