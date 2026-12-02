// GetAllRoutes.ashx: every route, listed once per direction (46 rows for 23 routes), each row naming
// that direction's destination. The ws3 equivalents are GetRouteSummaries + GetDestinationsForAllRoutes.
export type TtAshxRoute = {
  /** The displayed number where it isn't plain digits ("3a", "5s"); null when RouteNo says it all. */
  AlphaNumericRouteNo: string | null;
  Destination: string;
  HasLowFloor: boolean;
  InternalRouteNo: number;
  /** TramTracker's Up/Down, not GTFS's direction_id (though they line up; see the stop-map audit). */
  IsUpDestination: boolean;
  RouteNo: number;
};
