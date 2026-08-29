import { WheelchairBoarding } from "@/types/gtfs";

export type LatLng = { lat: number; lng: number };

// One row of the timeline. Times are optional: a live run carries scheduled/
// estimated departures, a plain route selection has none (just the stops).
// `position` is the resolved GTFS lat/lon to centre the map on when clicked.
export type TimelineStop = {
  key: string;
  /** The GTFS stop_id this row is for. Null only for a PTV-run-pattern row that has no GTFS counterpart.
   *  Kept as its own field rather than parsed back out of `key` — ids aren't all numeric ("vic:rail:MCE"),
   *  so splitting the key on "-" is wrong in general. */
  stopId: string | null;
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
  /** Effective rail platform at this stop: the live PTV platform when present, else the GTFS scheduled
   *  `platform_code` (numeric-ish only). Metro only; null for trams/buses / uncoded regional platforms. */
  platform?: string | null;
  /** The GTFS *scheduled* platform. When it differs from `platform`, the run was moved to a different
   *  platform here — the row shows that as a change (disruption-coloured badge). */
  scheduledPlatform?: string | null;
  /** True for a station the trip passes WITHOUT stopping (express run) — rendered as a muted,
   *  dashed "does not stop here" row with no times. Derived from the `skips` table (build-skips.ts). */
  skipped?: boolean;
  /** Stop accessibility from GTFS `wheelchair_boarding` (Accessible/NotAccessible/Unknown).
   *  Populated for trains; PTV's GTFS leaves tram/bus stops Unknown (0), so those show
   *  nothing until enriched from another source (e.g. TramTracker easyAccess). */
  wheelchairBoarding: WheelchairBoarding | null;
};

