import type { RouteId } from "@/generated/route-ids";
import type { Feed } from "@/types/feed";
import type { Agency, Color, RouteType, Text } from "@/types/gtfs";

/** A route as THIS APP holds and serves it — what /api/routes answers with.
 *
 *  The feed's own record is `GtfsRoute`; only the parser, the validators and the ingest deal in that.
 *  The difference is small but it is the same difference as `Stop` vs `GtfsStop`: `feed` is ours, not
 *  PTV's, and burying it among the GTFS fields made a fact about our pipeline read like one about the
 *  operator's data.
 *
 *  Unlike stops there is no list/detail split: 1,110 routes come to 0.22 MB, and every field is read for
 *  every route (the filter list, the map's colours, every badge). Nothing here is worth holding back. */
/** When a route runs, compactly enough to ship for the whole network — what the filter list's status
 *  dot is computed from before the route's shapes have been fetched. Built by getRouteSchedules; see
 *  there for what it deliberately cannot say. */
export type RouteSchedule = {
  /** The longest representative trip on the route, in MINUTES. */
  duration: number;
  /** First departure, minutes since service midnight, Mon=0 … Sun=6. -1 where there is no service.
   *  May exceed 1440: a 25:14 trip is 1514 on its own service day. */
  first: number[];
  /** Last departure, same units. */
  last: number[];
};

export type Route = {
  /** Present on a handful of routes only — the feed states it per-route rather than per-agency. */
  agencyId?: Agency["agency_id"];
  /** Hex without the "#", as the feed states it. */
  color: Color;
  /** Which source feed (folder) this route came from — the app's mode key, NOT a GTFS concept. Routes of
   *  the same folder group together even where route_type is shared with another mode, which is what
   *  keeps SkyBus apart from metropolitan buses. */
  feed?: Feed;
  /** Whether any shape in the feed belongs to this route. A route with none draws nothing and cannot be
   *  toggled, so the filter drops it from the list and from its mode's all/some/none checkbox.
   *
   *  Here rather than derived from a shapes payload because it is a fact about the ROUTE, and the
   *  alternative was downloading every shape in the network to work it out. */
  hasShape?: boolean;
  id: RouteId;
  longName?: Text;
  shortName?: Text;
  textColor: Color;
  type: RouteType;
};
