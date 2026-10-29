import {
  latAt,
  lonAt,
  pointCount,
  ShapeKind,
  type ShapePath,
} from "@/types/shape";
import { RouteType } from "@/types/gtfs";

// Fingerprint using start, mid, end coords + point count. Catches PTV's habit
// of re-issuing identical shapes under new shape_ids each service period
// (vpt-32 → vpt-45 etc.) while staying robust to genuinely different shapes
// that share a start/end.
const fingerprintCache = new WeakMap<ShapePath, string>();
export function shapeFingerprint(coords: ShapePath): string {
  const cached = fingerprintCache.get(coords);
  if (cached !== undefined) return cached;
  const fp = computeFingerprint(coords);
  fingerprintCache.set(coords, fp);
  return fp;
}

function computeFingerprint(coords: ShapePath): string {
  // POINTS, not array length — the array holds two numbers per point, and `n` goes into the
  // fingerprint, so counting coordinates here would change what it means.
  const n = pointCount(coords);
  if (n === 0) return "";
  // No sort: a ShapePath is already in sequence order. It used to sort by shape_pt_sequence, which the
  // decoder set to the array index — sorting an array into the order it was already in.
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

// A geometry's role within its route:
//  main  = the most-served geometry in its direction (renders with no suffix)
//  depot = geometry whose trips mostly run to/from a depot ("d")
//  other = any other variant ("a")
// Classification is computed server-side (ingest → shapes.kind) and delivered via
// the main-shapes metadata; the client only maps kind → suffix here.
/** @deprecated Use ShapeKind. Kept as an alias so the many importers can migrate in one step. */
export type VariantKind = ShapeKind;

// Manual escape hatch: shape_ids always treated as a main route, on top of the rules below. Empty
// by default — the busiest-pattern + ingest-is_main rules already cover the known cases.
export const MAIN_SHAPE_IDS = new Set<string>();

/** The single source of truth for "is this shape the main route", used by every route icon (filter,
 *  vehicles, info panel, departures). A shape is main if ANY of:
 *
 *   · its stop-pattern is the busiest for its (route_id, direction) — the trip-count rule the filter's
 *     list sorts by;
 *   · the ingest tagged it as is_main (the single winner, not its tails). Both are kept because PTV
 *     sometimes tags a less-served shape as is_main while a different pattern runs more trips (route 59);
 *   · it is in the same VARIANT as one of those — the reissues and merged twins the filter list shows as
 *     a single row. Without this the set disagreed with the row that stands for it: route 6 outbound
 *     merges 3-6-vpt-6.2.H (is_main, 659 trips) with 3-6-vpt-3.2.H and 5.2.H (465), buildVariants picks
 *     the merge group's base pattern — 3.2.H — as the row's representative, and every consumer that
 *     asked about THAT shape called the route's own main variant "6a", while RouteVariants (which asks
 *     of the whole set) called it "6". Trams running a reissue were badged "6a" for the same reason.
 *
 *  Plus any MAIN_SHAPE_IDS override. Memoise on shapeMetaMap; a shape not in the set gets the "a"
 *  suffix, and its line the "alternative service" hatch (see useLayerVisibility). */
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
  // ...and everything grouped with one of them. A variant is the statement that these shapes are one
  // service, so the answer has to be the same for every member of it — see the route 6 case above.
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
 * How good a shape is as its ROUTE's representative, higher being better — the choice the selected-route
 * highlight, the stop layer and the TramTracker run matcher all make, and the reason they agree.
 *
 * `kind` and `trips` are both computed WITHIN one GTFS publication: ingest picks each feed's busiest
 * shape per route and direction and calls it main, and the trip count is that feed's own. Comparing them
 * across publications — which is what the merged shape map invites — lets a withdrawn pattern speak for
 * a route that still runs, because it happened to carry more trips in the week it was published. Route
 * 82's archived run did exactly that: main in its own feed with 642 trips, against a current run with
 * fewer, even though it no longer serves a stop the route has since gained. 17 routes were affected.
 *
 * So a shape the feed STILL RUNS outranks any archived one outright, and the per-feed scoring only
 * decides between shapes of the same vintage. Archived shapes are still scored rather than skipped,
 * because 284 routes have no current shape at all — a withdrawn route has none but its archived ones,
 * and something has to represent it.
 */
export function routeRepScore(meta: {
  archived?: unknown;
  kind?: VariantKind;
  trips?: number;
}): number {
  return (
    (meta.archived ? 0 : 1e9) +
    (meta.kind === ShapeKind.Default ? 1e6 : 0) +
    (meta.trips ?? 0)
  );
}

type VariantMeta = {
  direction: number;
  mergeGroup?: number | null;
  parentGroup?: number | null;
  pattern: number;
  routeId: string;
};

/** A shape's key BEFORE express/all-stops merging: its PARENT-station group when it has one (patterns
 *  sharing the same route+direction+parent-station sequence collapse — this merges trains' platform-only
 *  variants but leaves trams/buses per-pattern, since they have no parent stations), otherwise its
 *  stop-pattern. null when the shape has no usable pattern (then it groups by exact shape id only). */
function baseKeyOf(m: VariantMeta | undefined): string | null {
  if (!m) return null;
  if (m.parentGroup != null) return `pg:${m.parentGroup}`;
  return m.pattern >= 0 ? `p:${m.pattern}` : null;
}

/**
 * shape_id → the key of the variant it belongs to after grouping. The single key the filter list, map
 * highlight, vehicle filter and services all group by, so a grouped variant behaves as one everywhere.
 *
 * Two things are unioned, and it has to be a union rather than a precedence order because neither
 * subsumes the other:
 *
 *  · the PARENT-STATION group, which collapses a train's platform-only variants and the several
 *    route_ids Victorian GTFS splits one service across;
 *  · the MERGE GROUP, which collapses an express onto the all-stops variant it shares a physical path
 *    and headsign with (ingest decides this — see merge_group in scripts/build-skips.ts, where a
 *    pattern's skipped stops are reinserted before the paths are compared).
 *
 * The second was computed, stored and delivered but never read, which is why route 59 to Airport West
 * showed TWO entries with no variant suffix: the express pattern won the busiest-pattern rule while its
 * all-stops twin carried PTV's is_main flag, so both rendered as the main route. Union-find rather than
 * "merge group wins", because keying on the merge group alone would SPLIT patterns a parent group had
 * already brought together. Unioning can only ever merge more, never less.
 *
 * Merge groups are matched globally, not per route_id: a merge group's value is a global pattern id, so
 * the nine that span several route_ids are one service split across contracts (routes 903, 679, 742) —
 * exactly the case the parent group already collapses from the other side.
 *
 * Memoised on the map's identity: it is rebuilt only when the metadata is refetched, and every caller
 * asks per shape, per render.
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

/** The variant key for one shape. null when it has no groupable pattern — it then stands alone. */
export function variantKeyOf(
  shapeId: string | null | undefined,
  meta: Map<string, VariantMeta>,
): string | null {
  return (shapeId && variantKeys(meta).get(shapeId)) ?? null;
}

/** Every shape_id in the same merged variant as `shapeId` (itself included) — one selection fans out
 *  to all its shapes' geometry, vehicles and services. Falls back to just `[shapeId]` when it has no
 *  groupable pattern. */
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

/** The shapes a selection actually DRAWS, one per distinct line.
 *
 *  A variant's group is mostly REISSUES: PTV files the same physical path under a new shape_id each
 *  service period, so route 96's outbound group is six ids — 5.3.H through 10.3.H — and one geometry.
 *  The map draws all six, exactly on top of each other, and the debug chip listing them read as six
 *  lines where there is one. Deduped by `geom`, which is the exact identity the ingest assigns to a
 *  path, that group collapses to the single id the vehicle is on.
 *
 *  What it does NOT collapse is a genuine merge. Route 59's express and its all-stops twin are one
 *  variant with two different paths, and the map really does draw both, so both are named.
 *
 *  `preferred` — the selection's own shape — is kept as the representative of its own line, so a
 *  vehicle's chip names the shape its trip is on rather than whichever reissue sorted first. A shape
 *  with no geometry id stands alone, since nothing says it shares a path with anything.
 */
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
 * Does this selection stand for a whole merged VARIANT, or only for the one service it names?
 *
 * A ROUTE/VARIANT ROW does. The merge is precisely the statement that those shapes are one thing —
 * route 59's express and its all-stops twin are a single row in the filter list — so picking that row
 * has to reveal every line it stands for, or the map contradicts the list that sent you there.
 *
 * A VEHICLE DOES NOT. It is on one shape, and that is the shape to draw. It used to fan out on the same
 * argument as the row, which read well and measured badly: a metro tram selected on 2-PKM-vpt-1.1.H
 * pulled its whole group — 56 shape_ids, one headsign, 16 patterns — because PTV reissues the same path
 * under a new id every service period and the grouping collapses them. Drawing 56 copies of one line is
 * not showing you more of the service; it is showing you the same service 56 times.
 *
 * A clicked DEPARTURE does not either. That is one specific service on one specific trip, chosen from a
 * list of them, so it keeps its own shape and its own vehicle.
 *
 * The one place this rule is written down — the highlight, its geometry fetch, the direction ticks, the
 * vehicle markers and the debug chips all ask here, so they cannot drift apart. A vehicle selection can
 * GAIN a trip after the fact (the tram-run matcher injects the scheduled trip it matched), which is why
 * the vehicle is tested before the trip rather than after.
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
 * Is this shape — or any of its variant's reissues — the route's main path?
 *
 * THE ONE ANSWER, so the filter rows, the stop board, the services board and the panel header cannot
 * disagree about the same service. Each of them used to spell it differently, and three of the four
 * spellings flattened to a boolean:
 *
 *     variant.shapeIds.some((id) => mainShapeIds.has(id))     // filters
 *     !!d.shapeId && !!mainShapeIds?.has(d.shapeId)           // stop/services board
 *     !!shapeId && mainShapeIds.has(shapeId)                  // panel header
 *
 * `mainShapeIds` is derived from `shapeDetails`, which is LAZILY FILLED — it holds the shapes someone
 * has looked at, not the network's ~12k. So `has()` returning false means either "judged, and not the
 * main path" or "never fetched", and variantSuffix treats the first as a licence to append "a". A stop
 * board fetches no shapes at all, which is why every scheduled row on one read "86a", "70a", "35a".
 *
 * `shapeDetails` is therefore the presence test and the SET is only consulted for shapes it has judged.
 * `undefined` means exactly that: nothing has looked, so claim nothing.
 *
 * ANY MEMBER COUNTS. A variant is the statement that these shape_ids are one service (PTV reissues a
 * path per service period), so the answer has to be the same for all of them — which is also why the
 * filters already spelled it `.some()`.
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
 * Suffix appended to a route number for a variant: "d" for a depot run, "a" for any other
 * alternative, "" for the main route. Only trams are suffixed; other modes return "".
 *
 * PLAIN IS THE DEFAULT, AND A SUFFIX NEEDS EVIDENCE. `isMain` is deliberately tri-state and only an
 * explicit `false` earns one:
 *
 *   true       this is the route's main path            → ""
 *   undefined  nothing has said either way              → ""   ← the default
 *   false      KNOWN not to be the main path            → "d" / "a"
 *
 * It used to suffix on `!isMain`, which collapsed "not main" and "not known" into the same answer and
 * made "a" the fallback for every uncertainty. That is a bad direction to be wrong in: a tram badged
 * "86a" asserts a service that does not exist, where a tram badged "86" is at worst less specific.
 * Route 86 is what found it — four reissues of one path, one flagged main, so three quarters of the
 * fleet on that route read "86a" (see classifyShapes, where is_main is now decided per pattern).
 *
 * `false` still means a suffix, and that is load-bearing rather than a leftover: an ARCHIVED shape is
 * handed `isMain: false` on purpose, so a variant the current feed has dropped cannot present itself
 * as the route that replaced it (see gtfs-layers, classifyDropped). Callers that genuinely do not
 * know must pass `undefined` — NOT `?? false`, which is the same assertion as the archive's.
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
