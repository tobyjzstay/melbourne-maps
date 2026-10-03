import { RouteId } from "@/generated/route-ids";
import { StationId } from "@/generated/station-ids";
import { TtStop } from "./tt-stop";

/** TramTracker's record for a stop it serves that has NO GTFS id — the overlay's case, keyed by its
 *  StopNo. Served by /api/tramtracker/stop-info.
 *
 *  Every other stop carries the same two things on its own record (StopDetail.tramTracker and
 *  StopDetail.connections), fetched in one go with the rest of the stop. This exists because a stop with
 *  no GTFS id cannot be asked for by stop_id, and the field names match deliberately so both paths feed
 *  the same panel. */
export type StopInfo = TtStop & {
  /** The connecting routes and stations, resolved — see StopDetail.connections. */
  connections: (RouteId | StationId)[];
};
