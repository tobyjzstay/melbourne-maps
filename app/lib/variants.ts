import { RouteType } from "@/types/gtfs/route";
import { Shape } from "@/types/gtfs/shape";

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
// Classification is computed server-side (ingest → shapes.kind) and delivered via
// the main-shapes metadata; the client only maps kind → suffix here.
export type VariantKind = "main" | "depot" | "other";

/** Suffix appended to a route number for a variant of the given kind.
 *  Only trams use a/d suffixes; all other modes return "". */
export function variantSuffix(kind: VariantKind | undefined, routeType: number): string {
  if (routeType !== RouteType.Tram) return "";
  return kind === "depot" ? "d" : kind === "other" ? "a" : "";
}
