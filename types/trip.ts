import type { Direction } from "@/types/gtfs";
import type { RouteId } from "@/generated/route-ids";

/** A trip as the app holds it (what /api/trips serves), normalised from `GtfsTrip`. The timing fields
 *  ride with the identity, so one round trip answers both. */
export type Trip = {
  /** A vehicle works a block's trips back to back; the Services board is a block's chain. */
  blockId?: string;
  directionId?: Direction;
  /** UTC ISO of the last-stop arrival. */
  end?: string;
  headsign?: string;
  id: string;
  /** The stop the scheduled time belongs to, so a live estimate for the same stop can sit beside it. */
  originStopId?: string | null;
  routeId: RouteId;
  /** UTC ISO of the first-stop departure, placed on this trip's service day. GTFS-R has no equivalent:
   *  its start_time is unreliable for trams here. */
  scheduled?: string;
  serviceDate?: string;
  serviceId?: string;
  shapeId?: string;
  /** A vehicle's current trip that is not scheduled today (an added or off-schedule run), which the
   *  Services board shows as unscheduled rather than live. */
  unscheduled?: boolean;
};
