import { Feed } from "@/types/feed";
import { Route, RouteType } from "@/types/gtfs";

export const NO_NETWORK_FEEDS: Set<Feed> = new Set([
  Feed.Bus,
  Feed.RegionalBus,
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

export function groupKey(route: Route): string {
  const feed = route.feed ?? String(route.route_type);
  return [feed, route.route_short_name ?? "", route.route_long_name ?? ""].join(
    "\x1f",
  );
}

// The feeds a first-time visitor sees — trams, metro trains and regional trains. Everything else (buses,
// coaches, SkyBus, interstate, SRL, MAR) starts hidden.
const DEFAULT_SHOWN_FEEDS = new Set<string>([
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
