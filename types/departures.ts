// PTV Timetable API v3 departure predictions ("TramTracker"-style ETAs).
// Only the fields we consume are typed; the raw feed carries more.

/** Raw PTV `/v3/departures/...` response (subset). */
export type PtvDeparturesResponse = {
  departures: PtvDeparture[];
};

export type PtvDeparture = {
  stop_id: number;
  route_id: number;
  run_ref: string;
  direction_id: number;
  scheduled_departure_utc: string | null;
  estimated_departure_utc: string | null;
  at_platform: boolean;
  departure_sequence: number;
};

/** Normalised departure returned by our /api/departures endpoint. */
export type Departure = {
  stopId: number;
  routeId: number;
  runRef: string;
  directionId: number;
  /** Scheduled time (ISO), or null if unknown. */
  scheduled: string | null;
  /** Real-time predicted time (ISO), falls back to scheduled when absent. */
  estimated: string | null;
  atPlatform: boolean;
};
