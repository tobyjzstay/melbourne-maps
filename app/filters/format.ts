import { RouteType } from "@/types/gtfs";

// Numeric-aware comparison of route icon codes: "2" before "10", bare numbers
// before lettered codes, letters lexicographic. Orders routes within a mode and
// variants within a route.
export function compareIconText(a: string, b: string): number {
  const am = a.match(/^(\d+)(.*)/);
  const bm = b.match(/^(\d+)(.*)/);
  if (am && bm)
    return (
      parseInt(am[1], 10) - parseInt(bm[1], 10) || am[2].localeCompare(bm[2])
    );
  if (am) return -1;
  if (bm) return 1;
  return a.localeCompare(b);
}

// Display name for a route/variant. Tram long names carry a "… - Stop D123"
// suffix that's noise in the list — strip it.
export function getName(
  route_type: RouteType,
  name: string | undefined,
): string {
  switch (route_type) {
    case RouteType.Tram:
      name = name?.replace(/ - Stop D?\d+[A-Z]?$/, "");
      break;
    default:
      break;
  }
  return name ?? "N/A";
}
