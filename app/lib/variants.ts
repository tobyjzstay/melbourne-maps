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

const isDepotTrip = (t: Trip) => /depot/i.test(t.trip_headsign ?? "");

/**
 * Classify every shape_id by its geometry's role within its route, so any
 * RouteIcon (filters, information, live vehicles) can suffix consistently.
 *
 * Trips are grouped per route by geometry fingerprint (many shape_ids share
 * one geometry). Within each direction the most-served geometry is "main"; a
 * geometry is "depot" when the majority of its trips run to/from a depot;
 * everything else is "other".
 */
export function buildVariantKinds(
  tripMap: Map<string, Trip>,
  shapesMap: Map<string, Shape[]>,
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
    if (isDepotTrip(trip)) g.depotCount++;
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
