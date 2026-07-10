import { Direction } from "@/types/common";
import { Shape } from "@/types/shapes";
import { Trip } from "@/types/trips";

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

/** Suffix appended to a route number for a variant of the given kind. */
export function variantSuffix(kind: VariantKind | undefined): string {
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

// A trip runs to a depot when its terminating stop (last stop of its shape's
// ordered stop list) is a known depot stop.
const isDepotTrip = (trip: Trip, stopIdsByShape: Map<string, string[]> | null) => {
  if (!trip.shape_id || !stopIdsByShape) return false;
  const stops = stopIdsByShape.get(trip.shape_id);
  if (!stops || stops.length === 0) return false;
  return DEPOT_STOP_IDS.has(stops[stops.length - 1]);
};

/**
 * Classify every shape_id by its geometry's role within its route, so any
 * RouteIcon (filters, information, live vehicles) can suffix consistently.
 *
 * Trips are grouped per route by geometry fingerprint (many shape_ids share
 * one geometry). Within each direction the most-served geometry is "main"; a
 * geometry is "depot" when the majority of its trips terminate at a depot
 * stop; everything else is "other".
 */
export function buildVariantKinds(
  tripMap: Map<string, Trip>,
  shapesMap: Map<string, Shape[]>,
  stopIdsByShape: Map<string, string[]> | null,
): Map<string, VariantKind> {
  type Group = {
    direction: Direction;
    tripCount: number;
    depotCount: number;
    shapeIds: Set<string>;
  };
  // route_id → fingerprint → group
  const byRoute = new Map<string, Map<string, Group>>();

  for (const trip of tripMap.values()) {
    if (!trip.shape_id) continue;
    const coords = shapesMap.get(trip.shape_id);
    if (!coords) continue;
    const fp = shapeFingerprint(coords);
    let groups = byRoute.get(trip.route_id);
    if (!groups) {
      groups = new Map();
      byRoute.set(trip.route_id, groups);
    }
    let g = groups.get(fp);
    if (!g) {
      g = { direction: trip.direction_id ?? Direction.OUTBOUND, tripCount: 0, depotCount: 0, shapeIds: new Set() };
      groups.set(fp, g);
    }
    g.tripCount++;
    if (isDepotTrip(trip, stopIdsByShape)) g.depotCount++;
    g.shapeIds.add(trip.shape_id);
  }

  const kinds = new Map<string, VariantKind>();
  for (const groups of byRoute.values()) {
    // Most-served geometry per direction = main.
    const mainByDirection = new Map<Direction, Group>();
    for (const g of groups.values()) {
      const cur = mainByDirection.get(g.direction);
      if (!cur || g.tripCount > cur.tripCount) mainByDirection.set(g.direction, g);
    }
    const mains = new Set(mainByDirection.values());
    for (const g of groups.values()) {
      const kind: VariantKind = mains.has(g)
        ? "main"
        : g.depotCount * 2 > g.tripCount
          ? "depot"
          : "other";
      for (const shapeId of g.shapeIds) kinds.set(shapeId, kind);
    }
  }
  return kinds;
}
