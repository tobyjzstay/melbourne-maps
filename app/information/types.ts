import { WheelchairBoarding } from "@/types/gtfs";

export type LatLng = { lat: number; lng: number };

// One row of the timeline. Times are optional: a plain route selection has only the stops. `position` is
// the GTFS lat/lon the map centres on when the row is clicked.
export type TimelineStop = {
  /** Primary estimate (TramTracker preferred, else PTV); drives progress tracking. */
  estimated: string | null;
  /** From the PTV run pattern or GTFS-R delay. */
  estimatedPtv: string | null;
  estimatedTt: string | null;
  key: string;
  name: string;
  /** Effective rail platform: the live PTV platform, else the GTFS `platform_code` (numeric-ish only).
   *  Metro only; null for trams/buses and uncoded regional platforms. */
  platform?: string | null;
  position: LatLng | null;
  scheduled: string | null;
  /** When it differs from `platform`, the run was moved here, shown as a platform change badge. */
  scheduledPlatform?: string | null;
  /** A station an express run passes without stopping: a muted "does not stop here" row with no times.
   *  From the `skips` table (build-skips.ts). */
  skipped?: boolean;
  /** Null only for a PTV-run-pattern row with no GTFS counterpart. Not parsed back out of `key`: ids
   *  aren't all numeric ("vic:rail:MCE"), so splitting on "-" is wrong. */
  stopId: string | null;
  /** UTC ISO for progress tracking (past/current/next): PTV scheduled_departure_utc when available, else
   *  the GTFS local "HH:MM:SS" + service date via gtfsLocalToUtcIso. */
  utcAnchor: string | null;
  /** From GTFS `wheelchair_boarding`. PTV's GTFS leaves tram/bus stops Unknown (0), so only trains show it
   *  until enriched from another source (e.g. TramTracker easyAccess). */
  wheelchairBoarding: WheelchairBoarding | null;
};
