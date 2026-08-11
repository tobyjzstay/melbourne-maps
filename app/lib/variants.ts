import { RouteType, Shape } from "@/types/gtfs";

// Fingerprint using start, mid, end coords + point count. Catches PTV's habit
// of re-issuing identical shapes under new shape_ids each service period
// (vpt-32 → vpt-45 etc.) while staying robust to genuinely different shapes
// that share a start/end.
const fingerprintCache = new WeakMap<Shape[], string>();
export function shapeFingerprint(coords: Shape[]): string {
  const cached = fingerprintCache.get(coords);
  if (cached !== undefined) return cached;
  const fp = computeFingerprint(coords);
  fingerprintCache.set(coords, fp);
  return fp;
}

function computeFingerprint(coords: Shape[]): string {
  const n = coords.length;
  if (n === 0) return "";
  const sorted = coords
    .slice()
    .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence);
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
// Classification is computed server-side (ingest → shapes.kind) and delivered via
// the main-shapes metadata; the client only maps kind → suffix here.
export type VariantKind = "main" | "depot" | "other";

// Manual escape hatch: shape_ids always treated as a main route, on top of the rules below. Empty
// by default — the busiest-pattern + ingest-is_main rules already cover the known cases.
export const MAIN_SHAPE_IDS = new Set<string>();

/** The single source of truth for "is this shape the main route", used by every route icon (filter,
 *  vehicles, info panel, departures). A shape is main if EITHER its stop-pattern is the busiest for
 *  its (route_id, direction) — the trip-count rule the filter's list sorts by — OR the ingest tagged
 *  it as is_main (the single winner, not its tails); plus any MAIN_SHAPE_IDS override. Both are kept
 *  because PTV sometimes tags a less-served shape as is_main while a different pattern runs more
 *  trips (e.g. route 59). Memoise on shapeMetaMap; a shape not in the set gets the "a" suffix. */
export function computeMainShapeIds(
  shapeMetaMap: Map<
    string,
    {
      route_id: string;
      direction: number;
      pattern: number;
      trips: number;
      isMain: boolean;
    }
  >,
): Set<string> {
  const best = new Map<string, { trips: number; pattern: number }>(); // (route|dir) → busiest pattern
  for (const m of shapeMetaMap.values()) {
    const key = `${m.route_id}|${m.direction}`;
    const cur = best.get(key);
    if (!cur || m.trips > cur.trips)
      best.set(key, { trips: m.trips, pattern: m.pattern });
  }
  const main = new Set<string>();
  for (const [sid, m] of shapeMetaMap) {
    const b = best.get(`${m.route_id}|${m.direction}`);
    if (m.isMain || (b && m.pattern === b.pattern) || MAIN_SHAPE_IDS.has(sid))
      main.add(sid);
  }
  return main;
}

/** Suffix appended to a route number for a variant. The main route (`isMain`) gets no suffix; a
 *  depot variant keeps "d"; anything else is an alternative and gets "a". Only trams are suffixed;
 *  other modes return "". */
export function variantSuffix(
  kind: VariantKind | undefined,
  routeType: number,
  isMain: boolean,
): string {
  if (routeType !== RouteType.Tram) return "";
  if (isMain) return "";
  return kind === "depot" ? "d" : "a";
}
