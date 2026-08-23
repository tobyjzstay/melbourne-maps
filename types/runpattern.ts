// A stop on a live tram's run, with scheduled + (when available) real-time
// predicted departure. Assembled server-side from the PTV Timetable API run
// stopping pattern.

export type RunStop = {
  sequence: number;
  stopId: number;
  stopName: string;
  /** PTV's own stop coordinates (null if the feed omitted them) — used to plot the run's stops on the
   * map directly, without bridging PTV stop ids to GTFS stops. */
  lat: number | null;
  lon: number | null;
  /** Scheduled departure (ISO UTC), or null if unknown. */
  scheduled: string | null;
  /** Real-time predicted departure (ISO UTC), null when no prediction. */
  estimated: string | null;
  /** Live platform at this stop from PTV (metro only), null when none — compared against the GTFS
   *  scheduled platform to flag a platform change on the timeline. */
  platform: string | null;
};

export type RunPattern = {
  runRef: string;
  destination: string;
  stops: RunStop[];
};

// ─── Raw PTV Timetable API shapes (subsets we consume) ─────────────────────

export type PtvRoute = {
  route_id: number;
  route_number: string;
  route_name: string;
};

export type PtvDirection = {
  direction_id: number;
  direction_name: string;
};

export type PtvStop = {
  stop_id: number;
  stop_name: string;
  stop_sequence: number;
};

export type PtvRunDeparture = {
  stop_id: number;
  run_ref: string;
  direction_id: number;
  scheduled_departure_utc: string | null;
  estimated_departure_utc: string | null;
  departure_sequence: number;
  platform_number?: string | null; // live platform at this stop (metro; null for V/Line)
};

export type PtvPatternResponse = {
  departures: PtvRunDeparture[];
  stops: Record<
    string,
    { stop_name: string; stop_latitude?: number; stop_longitude?: number }
  >;
  runs: Record<string, { destination_name?: string }>;
};
