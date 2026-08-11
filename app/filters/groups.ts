import { Feed } from "@/types/feed";
import { Route } from "@/types/gtfs";

export const NO_NETWORK_FEEDS: Set<Feed> = new Set([
  Feed.Bus,
  Feed.RegionalBus,
  Feed.Coach,
  Feed.Interstate,
  Feed.SkyBus,
  Feed.SRL,
  Feed.MAR,
]);

// PTV lists rail-replacement buses as their own routes within the train feed,
// tagged with this short name (route_ids end in "-R"). Most carry no shapes (so no
// variants), but they're still real routes — surface them in a separate section
// rather than mixed among the real lines.
export const isReplacementBus = (route: Route): boolean =>
  route.route_short_name === "Replacement Bus";

export function groupKey(route: Route): string {
  const feed = route.feed ?? String(route.route_type);
  return [feed, route.route_short_name ?? "", route.route_long_name ?? ""].join(
    "\x1f",
  );
}
