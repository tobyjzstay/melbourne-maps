import { WheelchairBoarding } from "@/types/gtfs";

export type LatLng = { lat: number; lng: number };

// One row of the timeline. Times are optional: a live run carries scheduled/
// estimated departures, a plain route selection has none (just the stops).
// `position` is the resolved GTFS lat/lon to centre the map on when clicked.
export type TimelineStop = {
  key: string;
  name: string;
  scheduled: string | null;
  /** Primary estimate (TramTracker preferred, else PTV) — drives progress tracking. */
  estimated: string | null;
  /** TramTracker estimate for this stop, if any. */
  estimatedTt: string | null;
  /** PTV estimate (run pattern or GTFS-R delay) for this stop, if any. */
  estimatedPtv: string | null;
  /** UTC ISO used for progress tracking (past/current/next highlight).
   *  From PTV scheduled_departure_utc when available, otherwise derived from
   *  the GTFS local "HH:MM:SS" time + service date via gtfsLocalToUtcIso. */
  utcAnchor: string | null;
  position: LatLng | null;
  /** True for a station the trip passes WITHOUT stopping (express run) — rendered as a muted,
   *  dashed "does not stop here" row with no times. Derived from the `skips` table (build-skips.ts). */
  skipped?: boolean;
  /** Stop accessibility from GTFS `wheelchair_boarding` (Accessible/NotAccessible/Unknown).
   *  Populated for trains; PTV's GTFS leaves tram/bus stops Unknown (0), so those show
   *  nothing until enriched from another source (e.g. TramTracker easyAccess). */
  wheelchairBoarding: WheelchairBoarding | null;
};

// The estimate fields a departure/timeline row exposes — the minimum SourceBadge needs.
export type EstimateFields = {
  estimatedTt?: string | null;
  estimatedPtv?: string | null;
  estimated?: string | null;
};
