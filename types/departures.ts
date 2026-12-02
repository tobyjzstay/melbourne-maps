import type { VariantKind } from "@/app/lib/variants";
// Next arriving services at a stop: the GTFS schedule, overlaid with real-time estimates when available.
// Times are ISO UTC so scheduled and estimated share one countdown.

export type StopDeparture = {
  /** Trip or stop headsign. */
  destination: string;
  directionId: number | null;
  /** This stop is the service's terminus: a drop-off only, so it belongs on the "Arrivals" board. */
  dropOffOnly?: boolean;
  /** The trip's last-stop arrival, ISO UTC: the running dot shows only while now ∈ [origin, end].
   *  Preferred over origin+duration, whose representative duration misfires for a merged variant's longer
   *  or shorter trips. Absent for pure TramTracker predictions. */
  endScheduled?: string;
  /** ISO UTC, TramTracker preferred, else PTV; null when no live estimate. */
  estimated: string | null;
  /** ISO UTC. */
  estimatedPtv?: string | null;
  /** ISO UTC. */
  estimatedTt?: string | null;
  /** A run this vehicle makes later, not the one it's on now, so it must not read as LIVE even though its
   *  vehicle is on the map. See the dot rules in DeparturesBoard. */
  future?: boolean;
  /** The server's verdict on `shapeId`, the same pair a vehicle carries (VehicleMeta.isMain/.kind, from
   *  shapeVehicleAttributes), so a board row, a marker and a filter row can't disagree. Absent only where
   *  the row has no shape (a TramTracker prediction), and there `suffix` speaks for it. */
  isMain?: boolean;
  /** The trip's first-stop departure, ISO UTC. With the trip's duration it bounds the running window, so
   *  the SCHEDULED dot shows only while the service is en route. Absent for TramTracker predictions. */
  originScheduled?: string;
  /** The stop `scheduled` belongs to on a Services row (the trip's first), so the board can pair the
   *  scheduled origin with a live estimate for the same stop. */
  originStopId?: string | null;
  /** Live PTV `platform_number` when present, else the GTFS `platform_code`. Absent means no badge. Metro
   *  only; V/Line has none. */
  platform?: string | null;
  routeId: string;
  /** E.g. "19", "Frankston". */
  routeNumber: string;
  routeType: number;
  /** ISO UTC. For a TramTracker-sourced row (no schedule) this equals the prediction. */
  scheduled: string;
  /** The GTFS platform before any live override; differing from `platform` means a platform change. */
  scheduledPlatform?: string | null;
  /** YYYYMMDD, the day the trip's stop_times are anchored to, so selecting it shows its real schedule.
   *  Absent for TramTracker predictions with no matching schedule. */
  serviceDate?: string;
  /** Resolves the route variant client-side (variantKinds/variantSuffix), matching the panel's icon. */
  shapeId: string | null;
  /** Explicit variant suffix (e.g. tram "a") when the source knows it; else derived from the shape. */
  suffix?: string;
  tripId: string;
  /** A live vehicle running a trip that isn't in today's schedule (an added run). Its dot shows
   *  UNSCHEDULED: a live position alone isn't "live" unless the trip is also scheduled. */
  unscheduled?: boolean;
  variantKind?: VariantKind;
  /** Tram fleet number (TramTracker rows). */
  vehicleNo?: number | null;
  /** Raw fleet id: a tram number or a train car-set ("301M-1001T-302M"). Not numeric like vehicleNo, so
   *  getFleet can classify any mode, and it matches the vehicleMap key (GTFS-RT vehicle.id). */
  vehicleRef?: string | null;
};

export type DepartureSource = "tramtracker" | "ptv" | "schedule";

export type StopDeparturesResponse = {
  departures: StopDeparture[];
  /** Real-time estimates were requested and merged (PTV configured + stop matched). */
  live: boolean;
  /** The GTFS schedule returned immediately while the live overlay builds (first hit on a cold stop); the
   *  client should re-poll shortly. */
  pending?: boolean;
  /** "schedule" when no real-time source was available. */
  source: DepartureSource;
  stopId: string;
};

/** Merged board across all platforms of a rail station (/api/departures/station). */
export type StationDeparturesResponse = {
  departures: StopDeparture[];
  live: boolean;
  /** See StopDeparturesResponse.pending. */
  pending?: boolean;
  source: DepartureSource;
  stopIds: string[];
};
