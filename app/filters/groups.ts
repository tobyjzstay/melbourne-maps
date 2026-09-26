import { Feed } from "@/types/feed";
import { Route, RouteType } from "@/types/gtfs";
import { routeGroupKeys } from "../lib/route-group";

export const NO_NETWORK_FEEDS: Set<Feed> = new Set([
  Feed.Bus,
  Feed.RegionalBus,
  Feed.ReplacementBus,
  Feed.Coach,
  Feed.Interstate,
  Feed.SkyBus,
  Feed.SRL,
  Feed.MAR,
]);

// PTV lists rail-replacement buses as their own routes within the train feed. The ingest retags them to
// RouteType.ReplacementBus (from their "Replacement Bus" short_name / "-R" route_id), so detect by the
// typed route_type. Most carry no shapes (so no variants), but they're still real routes — surface them
// in a separate section rather than mixed among the real lines.
export const isReplacementBus = (route: Route): boolean =>
  route.route_type === RouteType.ReplacementBus;

/** The identity route_ids are grouped by — see app/lib/route-group.ts for the rule (name OR route_id
 *  body) and the evidence for it. Must stay in step with routeGroupKey in app/api/util.ts, which computes
 *  the same keys server-side for the variant grouping.
 *
 *  Takes the WHOLE route map, not just the route, because the grouping is a union: two routes can be
 *  joined through a third, so no answer exists for one route in isolation. Every caller passes the same
 *  full map and the result is memoised on it, so the keys agree everywhere and are computed once. */
const keyCache = new WeakMap<Map<string, Route>, Map<string, string>>();
export function groupKey(
  route: Route,
  routeMap: Map<string, Route> | null | undefined,
): string {
  let keys = routeMap ? keyCache.get(routeMap) : undefined;
  if (routeMap && !keys) {
    keys = routeGroupKeys(
      [...routeMap.values()].map((r) => ({
        routeId: r.route_id,
        feed: r.feed ?? String(r.route_type),
        shortName: r.route_short_name ?? "",
        longName: r.route_long_name ?? "",
      })),
    );
    keyCache.set(routeMap, keys);
  }
  // No map, or a route it doesn't hold: still keyed, it just groups alone.
  return (
    keys?.get(route.route_id) ??
    `n\x1f${route.feed ?? String(route.route_type)}\x1f${route.route_short_name ?? ""}\x1f${route.route_long_name ?? ""}`
  );
}

// The feeds a first-time visitor sees — trams, metro trains and regional trains. Everything else (buses,
// coaches, SkyBus, interstate, SRL, MAR) starts hidden.
export const DEFAULT_SHOWN_FEEDS = new Set<string>([
  Feed.Tram,
  Feed.Train,
  Feed.RegionalTrain,
]);

// route_ids to hide for that default view: any route outside a shown feed, plus every rail-replacement bus
// (they live in the metro-train feed but shouldn't show). Data-dependent, so it's computed from the loaded
// routes and applied only when the user has no saved selection yet — see maps.tsx.
export function defaultHiddenRouteIds(routes: Iterable<Route>): Set<string> {
  const hidden = new Set<string>();
  for (const route of routes) {
    const feed = route.feed ?? String(route.route_type);
    if (!DEFAULT_SHOWN_FEEDS.has(feed) || isReplacementBus(route))
      hidden.add(route.route_id);
  }
  return hidden;
}
