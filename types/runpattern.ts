// A stop on a live tram's run, with scheduled + (when available) real-time
// predicted departure. Assembled server-side from the PTV Timetable API run
// stopping pattern.

export type RunStop = {
  /** Real-time predicted departure (ISO UTC), null when no prediction. */
  estimated: string | null;
  /** PTV's own stop coordinates (null if the feed omitted them) — used to plot the run's stops on the
   * map directly, without bridging PTV stop ids to GTFS stops. */
  lat: number | null;
  lon: number | null;
  /** Live platform at this stop from PTV (metro only), null when none — compared against the GTFS
   *  scheduled platform to flag a platform change on the timeline. */
  platform: string | null;
  /** Scheduled departure (ISO UTC), or null if unknown. */
  scheduled: string | null;
  sequence: number;
  stopId: number;
  stopName: string;
};

export type RunPattern = {
  destination: string;
  runRef: string;
  stops: RunStop[];
};

// ─── Raw PTV Timetable API shapes (subsets we consume) ─────────────────────

export type PtvRoute = {
  route_id: number;
  route_name: string;
  route_number: string;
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
  departure_sequence: number;
  direction_id: number;
  estimated_departure_utc: string | null;
  platform_number?: string | null; // live platform at this stop (metro; null for V/Line)
  run_ref: string;
  scheduled_departure_utc: string | null;
  stop_id: number;
};

export type PtvPatternResponse = {
  departures: PtvRunDeparture[];
  runs: Record<string, { destination_name?: string }>;
  stops: Record<
    string,
    { stop_latitude?: number; stop_longitude?: number; stop_name: string }
  >;
};
