// GetDestinationsForAllRoutes — one row per route AND direction (49), the cheapest enumeration of the
// network's route-directions. `IsUpStop` maps 1:1 to GTFS direction_id (true ↔ 1).
export type TtRouteDestination = {
  __type: string;
  IsUpStop: boolean;
  Name: string; // the destination shown on the headboard
  RouteNumber: string;
};
