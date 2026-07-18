import { Route } from "@/types/gtfs/route";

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
  if (na !== nb) return (isNaN(na) ? Infinity : na) - (isNaN(nb) ? Infinity : nb);
  return (a.route_short_name ?? "").localeCompare(b.route_short_name ?? "");
}
