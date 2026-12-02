import { RouteId } from "@/generated/route-ids";
import { StationId } from "@/generated/station-ids";
import { TtStop } from "./tt-stop";

/** TramTracker's record for a stop that has no GTFS id, keyed by its StopNo
 *  (/api/tramtracker/stop-info). Every other stop carries the same two things on its own record
 *  (StopDetail.tramTracker and StopDetail.connections); the field names match deliberately so both paths
 *  feed the same panel. */
export type StopInfo = TtStop & {
  /** The connecting routes and stations, resolved — see StopDetail.connections. */
  connections: (RouteId | StationId)[];
};
