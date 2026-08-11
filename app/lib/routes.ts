import { Route } from "@/types/gtfs";
import { COLORS } from "../constants";

// Route colours, normalised to "#rrggbb" (the GTFS values omit the "#"), with PTV fallbacks.
export function getRouteColors(route: Route) {
  const norm = (c?: string) =>
    c ? (c.startsWith("#") ? c : `#${c}`) : undefined;
  const color = norm(route.route_color) ?? COLORS.unknownRoute;
  const textColor = norm(route.route_text_color) ?? COLORS.white;
  return {
    backgroundColor: color,
    polylineColor: color,
    textColor,
  };
}

/** Human route number from a GTFS route id, e.g. "aus:vic:vic-03-30:" → "30". */
export function routeNumber(routeId?: string): string {
  if (!routeId) return "?";
  const segment = routeId.split(":").filter(Boolean).pop() ?? "";
  return (segment.split("-").pop() || "?").toUpperCase();
}

/** Sort comparator: numeric route number ascending, then alphabetical. */
export function compareRouteNumber(a: Route, b: Route): number {
  const na = parseInt(a.route_short_name ?? "", 10);
  const nb = parseInt(b.route_short_name ?? "", 10);
  if (na !== nb)
    return (isNaN(na) ? Infinity : na) - (isNaN(nb) ? Infinity : nb);
  return (a.route_short_name ?? "").localeCompare(b.route_short_name ?? "");
}
