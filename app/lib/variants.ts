import {
  latAt,
  lonAt,
  pointCount,
  ShapeKind,
  type ShapePath,
} from "@/types/shape";
import { RouteType } from "@/types/gtfs";

// Start, mid and end coords plus point count: catches PTV re-issuing an identical shape under a new
// shape_id each service period (vpt-32 → vpt-45) without conflating different shapes that share ends.
const fingerprintCache = new WeakMap<ShapePath, string>();
export function shapeFingerprint(coords: ShapePath): string {
  const cached = fingerprintCache.get(coords);
  if (cached !== undefined) return cached;
  const fp = computeFingerprint(coords);
  fingerprintCache.set(coords, fp);
  return fp;
}

function computeFingerprint(coords: ShapePath): string {
  // Points, not array length (two numbers per point).
  const n = pointCount(coords);
  if (n === 0) return "";
  const mid = Math.floor(n / 2);
  return [
    latAt(coords, 0),
    lonAt(coords, 0),
    latAt(coords, mid),
    lonAt(coords, mid),
    latAt(coords, n - 1),
    lonAt(coords, n - 1),
    n,
  ].join("|");
}

/** @deprecated Use ShapeKind. Kept as an alias so the many importers can migrate in one step. */
export type VariantKind = ShapeKind;

// Manual override: shape_ids always treated as main. Empty; the rules below cover the known cases.
export const MAIN_SHAPE_IDS = new Set<string>();

/** Whether a shape is its route's main one, for every route icon (filter, vehicles, info panel,
 *  departures). Main if any of:
 *
 *   · its stop pattern is the busiest for its (route_id, direction);
 *   · ingest tagged it is_main (PTV sometimes tags a less-served shape while another pattern runs more
 *     trips, route 59);
 *   · it is in the same variant as one of those. Otherwise a variant row and its members disagree: route
 *     6 outbound merges 3-6-vpt-6.2.H (is_main) with 3.2.H and 5.2.H, the row's representative is 3.2.H,
 *     and consumers asking about it badged the route's main variant "6a".
 *
 *  Plus MAIN_SHAPE_IDS. Memoise on shapeMetaMap; a shape not in the set gets the "a" suffix and the
 *  "alternative service" hatch (see useLayerVisibility). */
export function computeMainShapeIds(
  shapeMetaMap: Map<
    string,
    {
      direction: number;
      isMain: boolean;
      mergeGroup?: number | null;
      parentGroup?: number | null;
      pattern: number;
      routeId: string;
      trips: number;
    }
  >,
): Set<string> {
  const best = new Map<string, { pattern: number; trips: number }>(); // (route|dir) → busiest pattern
  for (const m of shapeMetaMap.values()) {
    const key = `${m.routeId}|${m.direction}`;
    const cur = best.get(key);
    if (!cur || m.trips > cur.trips)
      best.set(key, { trips: m.trips, pattern: m.pattern });
  }
  const main = new Set<string>();
  for (const [sid, m] of shapeMetaMap) {
    const b = best.get(`${m.routeId}|${m.direction}`);
    if (m.isMain || (b && m.pattern === b.pattern) || MAIN_SHAPE_IDS.has(sid))
      main.add(sid);
  }
  // ...and everything in a variant with one of them (the route 6 case above).
  const keys = variantKeys(shapeMetaMap);
  const mainKeys = new Set<string>();
  for (const sid of main) {
    const key = keys.get(sid);
    if (key != null) mainKeys.add(key);
  }
  for (const sid of shapeMetaMap.keys()) {
    const key = keys.get(sid);
    if (key != null && mainKeys.has(key)) main.add(sid);
  }
  return main;
}

/**
 * How good a shape is as its route's representative, higher being better. Shared by the selected-route
 * highlight, the stop layer and the TramTracker run matcher so they agree. A main shape outranks any
 * alternative; within a kind, the busier wins.
 */
export function routeRepScore(meta: {
  kind?: VariantKind;
  trips?: number;
}): number {
  return (meta.kind === ShapeKind.Default ? 1e6 : 0) + (meta.trips ?? 0);
}

type VariantMeta = {
  direction: number;
  mergeGroup?: number | null;
  parentGroup?: number | null;
  pattern: number;
  routeId: string;
};

/** A shape's key before express/all-stops merging: its parent-station group when it has one (merges
 *  trains' platform-only variants; trams and buses have no parent stations), otherwise its stop pattern.
 *  null when it has no usable pattern. */
function baseKeyOf(m: VariantMeta | undefined): string | null {
  if (!m) return null;
  if (m.parentGroup != null) return `pg:${m.parentGroup}`;
  return m.pattern >= 0 ? `p:${m.pattern}` : null;
}

/**
 * shape_id → its variant key: what the filter list, map highlight, vehicle filter and services all group
 * by, so a variant behaves as one everywhere.
 *
 * A union (union-find) of two groupings, because neither subsumes the other and keying on either alone
 * would split what the other joined:
 *
 *  · the parent-station group: a train's platform-only variants, and the several route_ids Victorian GTFS
 *    splits one service across;
 *  · the merge group: an express onto the all-stops variant sharing its path and headsign (merge_group in
 *    scripts/build-skips.ts). Without it route 59 to Airport West showed two unsuffixed main entries.
 *
 * Merge groups are global pattern ids, so they match across route_ids (nine span several, e.g. routes
 * 903, 679, 742). Memoised on the map's identity, which changes only on a refetch.
 */
const variantKeyCache = new WeakMap<
  Map<string, VariantMeta>,
  Map<string, string>
>();
export function variantKeys(
  meta: Map<string, VariantMeta>,
): Map<string, string> {
  const cached = variantKeyCache.get(meta);
  if (cached) return cached;

  const parent = new Map<string, string>();
  const find = (key: string): string => {
    let root = key;
    while (parent.get(root) !== root) {
      parent.set(root, parent.get(parent.get(root)!)!); // halve the path as we climb
      root = parent.get(root)!;
    }
    return root;
  };
  const seed = (key: string) => {
    if (!parent.has(key)) parent.set(key, key);
    return key;
  };
  const union = (a: string, b: string) => {
    const rootA = find(seed(a));
    const rootB = find(seed(b));
    if (rootA !== rootB) parent.set(rootA, rootB);
  };

  const firstOfMergeGroup = new Map<number, string>();
  for (const m of meta.values()) {
    const base = baseKeyOf(m);
    if (base == null) continue;
    seed(base);
    if (m.mergeGroup == null) continue;
    const first = firstOfMergeGroup.get(m.mergeGroup);
    if (first === undefined) firstOfMergeGroup.set(m.mergeGroup, base);
    else union(first, base);
  }

  const out = new Map<string, string>();
  for (const [shapeId, m] of meta) {
    const base = baseKeyOf(m);
    if (base != null) out.set(shapeId, find(base));
  }
  variantKeyCache.set(meta, out);
  return out;
}

/** null when the shape has no groupable pattern; it then stands alone. */
export function variantKeyOf(
  shapeId: string | null | undefined,
  meta: Map<string, VariantMeta>,
): string | null {
  return (shapeId && variantKeys(meta).get(shapeId)) ?? null;
}

/** Every shape_id in `shapeId`'s variant, itself included; `[shapeId]` when it has no groupable
 *  pattern. */
export function mergeGroupShapeIds(
  shapeId: string | null | undefined,
  meta: Map<string, VariantMeta>,
): string[] {
  if (!shapeId) return [];
  const keys = variantKeys(meta);
  const key = keys.get(shapeId);
  if (key == null) return [shapeId];
  const out: string[] = [];
  for (const [sid] of meta) if (keys.get(sid) === key) out.push(sid);
  return out.length ? out : [shapeId];
}

/** The shapes a selection actually draws, one per distinct line.
 *
 *  A variant is mostly reissues of one path (route 96 outbound: six ids, 5.3.H to 10.3.H, one geometry),
 *  so dedupe by `geom`, the exact path identity ingest assigns. A genuine merge (route 59's express and
 *  all-stops twin) has two paths and keeps both. `preferred` represents its own line so a vehicle's chip
 *  names its trip's shape; a shape with no `geom` stands alone. */
export function drawnShapeIds(
  shapeIds: readonly string[],
  meta: Map<string, { geom?: number }>,
  preferred?: string | null,
): string[] {
  const byGeom = new Map<number, string>();
  const out: string[] = [];
  for (const shapeId of shapeIds) {
    const geom = meta.get(shapeId)?.geom;
    if (geom == null) {
      out.push(shapeId);
      continue;
    }
    const held = byGeom.get(geom);
    if (held == null) byGeom.set(geom, shapeId);
    else if (shapeId === preferred) byGeom.set(geom, shapeId);
  }
  return [...out, ...byGeom.values()];
}

/**
 * Whether a selection stands for its whole merged variant or only the one service it names. A
 * route/variant row does: the map must show every line the filter row stands for. A vehicle or a clicked
 * departure does not: it is on one shape (a metro tram on 2-PKM-vpt-1.1.H fanned out to 56 reissued
 * shape_ids of the same line).
 *
 * The highlight, its geometry fetch, direction ticks, vehicle markers and debug chips all ask here. The
 * vehicle is tested before the trip because the tram-run matcher can inject a trip into a vehicle
 * selection.
 */
export function fansOutToVariant(selection: {
  departure?: unknown;
  trip?: unknown;
  vehicle?: unknown;
}): boolean {
  if (selection.departure || selection.vehicle) return false;
  return !!selection.trip;
}

/**
 * Whether this shape, or any of its variant's reissues, is the route's main path. One answer so the
 * filter rows, stop board, services board and panel header can't disagree.
 *
 * `mainShapeIds` is derived from the lazily filled `shapeDetails` (shapes someone has looked at, not the
 * network's ~12k), so a missing id may just be unfetched. Only shapes in `shapeDetails` are judged;
 * `undefined` means none were, so claim nothing. (A stop board fetches no shapes, and every row read
 * "86a".) Any judged member counts, since a variant's shape_ids are one service.
 */
export function isMainShape(
  shapeIds: string | readonly string[] | null | undefined,
  shapeDetails: ReadonlyMap<string, unknown> | null | undefined,
  mainShapeIds: ReadonlySet<string> | null | undefined,
): boolean | undefined {
  const ids =
    typeof shapeIds === "string" ? [shapeIds] : (shapeIds ?? []);
  const judged = ids.filter((id) => shapeDetails?.has(id));
  if (judged.length === 0) return undefined;
  return judged.some((id) => !!mainShapeIds?.has(id));
}

/**
 * "d" for a depot run, "a" for any other alternative, "" for the main route. Only trams are suffixed.
 *
 * A suffix needs evidence: only `isMain === false` earns one, and `undefined` (not known) stays plain. A
 * wrong "86a" asserts a service that doesn't exist, where "86" is at worst less specific (route 86: four
 * reissues, one flagged main, so three quarters of its fleet read "86a").
 *
 * Archived shapes are passed `false` on purpose, so a dropped variant can't pose as its replacement.
 * Callers that don't know must pass `undefined`, not `?? false`.
 */
export function variantSuffix(
  kind: VariantKind | undefined,
  routeType: number,
  isMain: boolean | undefined,
): string {
  if (routeType !== RouteType.Tram) return "";
  if (isMain !== false) return "";
  return kind === ShapeKind.Depot ? "d" : "a";
}
