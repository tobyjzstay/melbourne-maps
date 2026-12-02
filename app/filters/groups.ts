import type { Route } from "@/types/route";
import { Feed } from "@/types/feed";
import { RouteType } from "@/types/gtfs";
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

// The ingest retags PTV's rail-replacement buses (listed as routes in the train feed) to
// RouteType.ReplacementBus. Most have no shapes, but they're real routes, so they get their own section
// rather than mixing with the lines.
export const isReplacementBus = (route: Route): boolean =>
  route.type === RouteType.ReplacementBus;

const keyCache = new WeakMap<Map<string, Route>, Map<string, string>>();
/** The identity route_ids are grouped by (rule and evidence in app/lib/route-group.ts; the server's
 *  variant grouping uses the same routeGroupKeys). Takes the whole route map because the grouping is a
 *  union: two routes can be joined through a third. Memoised per map. */
export function groupKey(
  route: Route,
  routeMap: Map<string, Route> | null | undefined,
): string {
  let keys = routeMap ? keyCache.get(routeMap) : undefined;
  if (routeMap && !keys) {
    keys = routeGroupKeys(
      [...routeMap.values()].map((r) => ({
        routeId: r.id,
        feed: r.feed ?? String(r.type),
        shortName: r.shortName ?? "",
        longName: r.longName ?? "",
      })),
    );
    keyCache.set(routeMap, keys);
  }
  // No map, or a route it doesn't hold: still keyed, it just groups alone.
  return (
    keys?.get(route.id) ??
    `n\x1f${route.feed ?? String(route.type)}\x1f${route.shortName ?? ""}\x1f${route.longName ?? ""}`
  );
}

// The feeds a first-time visitor sees: trams, metro and regional trains. Everything else starts hidden.
export const DEFAULT_SHOWN_FEEDS = new Set<string>([
  Feed.Tram,
  Feed.Train,
  Feed.RegionalTrain,
]);

// route_ids hidden in that default view: any route outside a shown feed, plus every rail-replacement bus
// (in the metro feed, but hidden). Applied only when the user has no saved selection yet (see maps.tsx).
export function defaultHiddenRouteIds(routes: Iterable<Route>): Set<string> {
  const hidden = new Set<string>();
  for (const route of routes) {
    const feed = route.feed ?? String(route.type);
    if (!DEFAULT_SHOWN_FEEDS.has(feed) || isReplacementBus(route))
      hidden.add(route.id);
  }
  return hidden;
}
