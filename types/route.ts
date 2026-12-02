import type { RouteId } from "@/generated/route-ids";
import type { Feed } from "@/types/feed";
import type { Agency, Color, RouteType, Text } from "@/types/gtfs";

/** When a route runs, compact enough to ship for the whole network: the filter list's status dot, before
 *  the route's shapes are fetched. Built by getRouteSchedules; see there for what it can't say. */
export type RouteSchedule = {
  /** The longest representative trip on the route, in minutes. */
  duration: number;
  /** First departure, minutes since service midnight, Mon=0 … Sun=6. -1 where there is no service.
   *  May exceed 1440: a 25:14 trip is 1514 on its own service day. */
  first: number[];
  /** Last departure, same units. */
  last: number[];
};

/** A route as the app serves it (/api/routes); the feed's own record is `GtfsRoute`. No list/detail
 *  split, unlike stops: 1,110 routes come to 0.22 MB and every field is read for every route. */
export type Route = {
  /** On a handful of routes only: the feed states it per-route rather than per-agency. */
  agencyId?: Agency["agency_id"];
  /** Hex without the "#", as the feed states it. */
  color: Color;
  /** The source feed folder: the app's mode key, not a GTFS concept. Keeps SkyBus apart from
   *  metropolitan buses despite a shared route_type. */
  feed?: Feed;
  /** A route with no shape draws nothing and can't be toggled, so the filter drops it. Sent per route so
   *  the client needn't download every shape to work it out. */
  hasShape?: boolean;
  id: RouteId;
  longName?: Text;
  shortName?: Text;
  textColor: Color;
  type: RouteType;
};
