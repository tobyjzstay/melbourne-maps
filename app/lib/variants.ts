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

type VariantMeta = {
  route_id: string;
  direction: number;
  pattern: number;
  mergeGroup?: number | null;
  parentGroup?: number | null;
};

/** Stable key for the variant a shape belongs to AFTER grouping: its PARENT-station group when it has
 *  one (patterns sharing the same route+direction+parent-station sequence collapse — this merges trains'
 *  platform-only variants but leaves trams/buses per-pattern, since they have no parent stations),
 *  otherwise its stop-pattern. null when the shape has no usable pattern (then it groups by exact shape
 *  id only). This is the single key the filter list, map highlight, vehicle filter and services all
 *  group by, so a grouped variant behaves as one everywhere. */
export function variantKeyOf(m: VariantMeta | undefined): string | null {
  if (!m) return null;
  if (m.parentGroup != null) return `pg:${m.parentGroup}`;
  return m.pattern >= 0 ? `p:${m.pattern}` : null;
}

/** Every shape_id in the same merged variant as `shapeId` (itself included) — one selection fans out
 *  to all its shapes' geometry, vehicles and services. Falls back to just `[shapeId]` when it has no
 *  groupable pattern. Matched globally (not route-scoped) so PTV's split-across-route_id variants
 *  still collapse, mirroring the existing pattern match. */
export function mergeGroupShapeIds(
  shapeId: string | null | undefined,
  meta: Map<string, VariantMeta>,
): string[] {
  if (!shapeId) return [];
  const key = variantKeyOf(meta.get(shapeId));
  if (key == null) return [shapeId];
  const out: string[] = [];
  for (const [sid, m] of meta) if (variantKeyOf(m) === key) out.push(sid);
  return out.length ? out : [shapeId];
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
