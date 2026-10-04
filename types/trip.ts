import type { Direction } from "@/types/gtfs";
import type { RouteId } from "@/generated/route-ids";

/** A trip as the app holds it — what /api/trips serves.
 *
 *  Normalised from the feed's own row (`GtfsTrip`), the same way Stop and Shape are: the app spells it
 *  `routeId`, the feed spells it `route_id`, and nothing downstream of the endpoint reads the feed's
 *  spelling.
 *
 *  The TIMING fields ride with the identity rather than in a payload of their own. They used to be a
 *  separate POST (`/api/gtfs/trip-origins`) asking "and when does each of these run?" immediately after
 *  asking what they were — two round trips for one question about one set of trips. */
export type Trip = {
  /** The run this trip belongs to: a vehicle works a block's trips back to back. Drives the Services
   *  board, which is a block's chain. */
  blockId?: string;
  directionId?: Direction;
  /** UTC ISO of the last-stop arrival — bounds the running window precisely. */
  end?: string;
  headsign?: string;
  id: string;
  /** The stop the scheduled time belongs to, so a live estimate for the SAME stop can sit beside it. */
  originStopId?: string | null;
  routeId: RouteId;
  /** UTC ISO of the FIRST-stop departure, from the static timetable, placed on the service day this trip
   *  belongs to. GTFS-R has no equivalent: it publishes a start_time (unreliable for trams here) and
   *  per-stop delays, not a scheduled origin. */
  scheduled?: string;
  serviceDate?: string;
  serviceId?: string;
  shapeId?: string;
  /** True when this is a vehicle's CURRENT trip and it is not scheduled today — an added or off-schedule
   *  run, which the Services board reads as UNSCHEDULED rather than LIVE. */
  unscheduled?: boolean;
};
