// Next arriving services at a stop (TramTracker-style board). Assembled from the
// GTFS static schedule and, when available, overlaid with PTV Timetable API
// real-time estimates. Times are ISO UTC strings so the client renders one
// consistent countdown for both scheduled and estimated.

export type StopDeparture = {
  tripId: string;
  routeId: string;
  /** GTFS route_type (0 tram, 1 metro-ish, 2/3 rail, bus codes, …). */
  routeType: number;
  /** Route short name / number (e.g. "19", "Frankston"). */
  routeNumber: string;
  /** Destination shown to riders (trip or stop headsign). */
  destination: string;
  directionId: number | null;
  /** The trip's geometry (shape_id) — resolves the route *variant* client-side
   *  via variantKinds/variantSuffix, so the board's icon matches the panel. */
  shapeId: string | null;
  /** Scheduled departure, ISO UTC. */
  scheduled: string;
  /** Real-time predicted departure, ISO UTC, or null when no live estimate. */
  estimated: string | null;
};

export type StopDeparturesResponse = {
  stopId: string;
  /** True when real-time estimates were requested and merged (PTV configured + stop matched). */
  live: boolean;
  departures: StopDeparture[];
};
