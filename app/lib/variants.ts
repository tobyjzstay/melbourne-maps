import { Direction } from "@/types/gtfs";
import { Shape } from "@/types/gtfs/shape";
import { Trip } from "@/types/gtfs/trip";
import { RouteType } from "@/types/gtfs/route";

// Fingerprint using start, mid, end coords + point count. Catches PTV's habit
// of re-issuing identical shapes under new shape_ids each service period
// (vpt-32 → vpt-45 etc.) while staying robust to genuinely different shapes
// that share a start/end.
export function shapeFingerprint(coords: Shape[]): string {
  const n = coords.length;
  if (n === 0) return "";
  const sorted = coords.slice().sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence);
  const mid = sorted[Math.floor(n / 2)];
  return [
    sorted[0].shape_pt_lat,
    sorted[0].shape_pt_lon,
    mid.shape_pt_lat,
    mid.shape_pt_lon,
    sorted[n - 1].shape_pt_lat,
    sorted[n - 1].shape_pt_lon,
    n,
  ].join("|");
}

// A geometry's role within its route:
//  main  = the most-served geometry in its direction (renders with no suffix)
//  depot = geometry whose trips mostly run to/from a depot ("d")
//  other = any other variant ("a")
export type VariantKind = "main" | "depot" | "other";

/** Suffix appended to a route number for a variant of the given kind.
 *  Only trams use a/d suffixes; all other modes return "". */
export function variantSuffix(kind: VariantKind | undefined, routeType: number): string {
  if (routeType !== RouteType.Tram) return "";
  return kind === "depot" ? "d" : kind === "other" ? "a" : "";
}

// GTFS stop_ids of the stops where a route terminates at a depot. A trip is a
// depot trip when its last stop is one of these. (Verified against the current
// GTFS shape_stops — the routes that terminate at each are noted.)
//
// Most depots have an explicit "… Tram Depot" stop. Kew and Preston depots have
// none in the feed; their short-workings terminate at ordinary stops at the
// depot (Kew: Barkers Rd at High/Church St; Preston: the High St/Plenty Rd/
// Miller St junction). Validated against tramdetective.wongm.com/depots.php:
// only routes that actually run a passenger short-working terminating at a
// depot are listed — routes a depot merely supplies (deadhead only) are not.
export const DEPOT_STOP_IDS = new Set<string>([
  "18396", "19072", // Glenhuntly Tram Depot/Glenhuntly Rd — 67 (18396 is a terminus)
  "19264", "19602", // Essendon Tram Depot/Mt Alexander Rd — 58/59 (both termini)
  "19369", "19721", // Southbank Tram Depot/Light Rail — 12/58 (19721 is a terminus)
  "19443", "19759", // Camberwell Tram Depot/Riversdale Rd — 70/75 (both termini)
  "20532", "20533", // Malvern Tram Depot/Glenferrie Rd — 16 (both termini)
  "16767", "16747", // Glenferrie Rd/High St — Malvern depot short-working, 6d
  "16720", "17319", // Brunswick Tram Depot/Sydney Rd (currently pass-through only)
  "17318",          // Moreland Rd/Sydney Rd — Brunswick depot short-working, 19d
  "18343",          // Barkers Rd/Church St — Kew depot, 48d
  "19389", "19742", // Findon Cres/Barkers Rd & Barkers Rd/High St — Kew depot, 109d
  "4204", "6103",   // Miller St/High St & Dundas St/Plenty Rd — Preston depot, 86d
]);

// True when `sub` is exactly the tail of `full` — i.e. the same stops, aligned
// at the end. A short-working that just starts later (but keeps every remaining
// stop through to the same terminus) is a tail of the main route.
function isTail(sub: string[], full: string[]): boolean {
  if (sub.length === 0 || sub.length > full.length) return false;
  for (let i = 1; i <= sub.length; i++) {
    if (sub[sub.length - i] !== full[full.length - i]) return false;
  }
  return true;
}

/**
 * Classify every shape_id by its geometry's role within its route, so any
 * RouteIcon (filters, information, live vehicles) can suffix consistently.
 *
 * Trips are grouped per route by geometry fingerprint (many shape_ids share one
 * geometry). Within each direction the most-served geometry is the "main" route.
 * A geometry then gets no suffix when it runs to the normal terminus along the
 * normal stops (even if it starts later — a tail of the main), mirroring how a
 * real tram's destination sign is unchanged by a later start. It's:
 *   depot ("d") — when it terminates at a known depot stop;
 *   other ("a") — when it deviates from the main route's stops, or ends at a
 *                 different (non-depot) terminus;
 *   main ("")   — the main geometry itself, or a tail of it.
 */
export function buildVariantKinds(
  tripMap: Map<string, Trip>,
  shapesMap: Map<string, Shape[]>,
  stopIdsByShape: Map<string, string[]> | null,
): Map<string, VariantKind> {
  type Group = {
    direction: Direction;
    tripCount: number;
    shapeIds: Set<string>;
    stops: string[]; // ordered GTFS stop_ids of this geometry
  };
  // route_id → fingerprint → group
  const byRoute = new Map<string, Map<string, Group>>();
  // Cache fingerprints by shape_id — buses have many trips per shape, so this
  // turns an O(trips) fingerprint pass into O(shapes).
  const fpCache = new Map<string, string>();

  // Shapes not yet in shapesMap — classified in a second pass once the loaded
  // shapes have determined the main geometry per route+direction. Only collected
  // when stop data is available (trams), since bus variants never show a suffix.
  const unloaded = new Map<string, { routeId: string; direction: Direction; stops: string[] }>();

  for (const trip of tripMap.values()) {
    if (!trip.shape_id) continue;
    const coords = shapesMap.get(trip.shape_id);
    if (!coords) {
      if (!unloaded.has(trip.shape_id) && stopIdsByShape) {
        const stops = stopIdsByShape.get(trip.shape_id);
        if (stops?.length) {
          unloaded.set(trip.shape_id, {
            routeId: trip.route_id,
            direction: trip.direction_id ?? Direction.Outbound,
            stops,
          });
        }
      }
      continue;
    }
    let fp = fpCache.get(trip.shape_id);
    if (fp === undefined) {
      fp = shapeFingerprint(coords);
      fpCache.set(trip.shape_id, fp);
    }
    let groups = byRoute.get(trip.route_id);
    if (!groups) {
      groups = new Map();
      byRoute.set(trip.route_id, groups);
    }
    let g = groups.get(fp);
    if (!g) {
      g = {
        direction: trip.direction_id ?? Direction.Outbound,
        tripCount: 0,
        shapeIds: new Set(),
        stops: stopIdsByShape?.get(trip.shape_id) ?? [],
      };
      groups.set(fp, g);
    }
    g.tripCount++;
    g.shapeIds.add(trip.shape_id);
  }

  const terminus = (g: Group) => (g.stops.length ? g.stops[g.stops.length - 1] : null);

  const kinds = new Map<string, VariantKind>();
  // Remember the main group per (routeId, direction) for the second pass.
  const mainByRouteDir = new Map<string, Group>(); // key: `${routeId}:${direction}`

  for (const [routeId, groups] of byRoute) {
    // Most-served geometry per direction = the main route for that direction.
    const mainByDirection = new Map<Direction, Group>();
    for (const g of groups.values()) {
      const cur = mainByDirection.get(g.direction);
      if (!cur || g.tripCount > cur.tripCount) mainByDirection.set(g.direction, g);
    }
    for (const [dir, main] of mainByDirection) {
      mainByRouteDir.set(`${routeId}:${dir}`, main);
    }
    for (const g of groups.values()) {
      const main = mainByDirection.get(g.direction);
      const end = terminus(g);
      let kind: VariantKind;
      if (main && g === main) {
        kind = "main"; // the dominant geometry is always the unsuffixed route
      } else if (end && DEPOT_STOP_IDS.has(end)) {
        kind = "depot"; // ends at a depot
      } else if (main && isTail(g.stops, main.stops)) {
        kind = "main"; // same stops to the same terminus, just a later start
      } else {
        kind = "other"; // deviates in stops, or ends somewhere else
      }
      for (const shapeId of g.shapeIds) kinds.set(shapeId, kind);
    }
  }

  // Second pass: classify shapes not yet in shapesMap using stop-based heuristics.
  // Produces the same depot/tail/other classification without needing the geometry.
  for (const [shapeId, { routeId, direction, stops }] of unloaded) {
    const main = mainByRouteDir.get(`${routeId}:${direction}`);
    const end = stops[stops.length - 1];
    let kind: VariantKind;
    if (DEPOT_STOP_IDS.has(end)) {
      kind = "depot";
    } else if (main && isTail(stops, main.stops)) {
      kind = "main";
    } else {
      kind = "other";
    }
    kinds.set(shapeId, kind);
  }

  return kinds;
}
