import { COLORS } from "../constants";
import type { Route } from "@/types/route";
import type { Stop } from "@/types/stop";
import {
  latAt,
  lonAt,
  pointCount,
  type ShapePath,
  type ShapeRender,
} from "@/types/shape";
import {
  Bearing,
  bearing,
  closestPointOnShape,
  haversine,
  roundCoord,
  toCardinal,
  type Point,
} from "./geo";
import { routeStackOrder } from "./route-geojson";

/** Cardinal → single-letter code, for the compact per-stop label-direction map. */
const CARDINAL_LETTER: Record<string, string> = {
  [Bearing.North]: "N",
  [Bearing.East]: "E",
  [Bearing.South]: "S",
  [Bearing.West]: "W",
};

export type RouteTicks = {
  features: object[];
  /** stop_id → the cardinal its name label sits on, away from the line. */
  stopDirs: Record<string, string>;
};

const EMPTY: RouteTicks = { features: [], stopDirs: {} };

/** One shape's finished contribution: the tick features it draws, and the label directions it claims.
 *  `path` and `fields` are kept so a later call can tell whether this entry still describes that shape
 *  — both are stable instances (the path comes from the shape store, the fields value passes through
 *  `tickFields` unchanged), so identity is the honest test and no deep compare is needed. */
type ShapeTicks = {
  dirs: { bearing: number; sortKey: number; stopId: string }[];
  features: object[];
  fields: ShapeRender;
  path: ShapePath;
};

/** Per-shape results, carried between calls — this is the whole point of the cache.
 *
 *  A selection adds shape detail to `shapeDetails`, which makes `tickFields` a new Map and re-runs this
 *  function. Recomputing every shape to account for that cost 32,418,437 point visits across 2,042
 *  shapes — 162 ms of unbroken main thread, measured on a production build, which is a visible hitch on
 *  every click. Keyed by shape id and validated by `path`/`fields` identity, so only the shapes whose
 *  detail actually landed are recomputed: measured at 26 shapes and 13 ms for a tram route (96, 109 and
 *  58 all agreed), against the whole network before. A single vehicle touches fewer still, though that
 *  case has not been measured on the fixed build.
 *
 *  The trade is memory for time: the ~71k feature objects stay alive between calls instead of being
 *  rebuilt and collected each run. They were allocated on every call before, so this is the same peak
 *  with less churn — and `prune` keeps the cache to what is actually on screen. */
const shapeCache = new Map<string, ShapeTicks>();
/** The stop and route tables the cache was built against. Both feed every entry (stop coordinates, the
 *  route's colour and stacking order) and neither is tracked per entry, so a new instance of either
 *  invalidates the lot. They change when a mode is switched on, not on a selection. */
let cachedStopMap: Map<string, Stop> | null = null;
let cachedRouteMap: Map<string, Route> | null = null;
/** The last answer, returned BY IDENTITY when nothing changed. Downstream memos key off `stopDirs`
 *  (see liveStopFeatures in app/map/stops.tsx), so handing back an equal-but-new object would rebuild
 *  and re-send the whole stops source on every call — the cascade this cache exists to stop. */
let lastIds: string[] = [];
let lastResult: RouteTicks = EMPTY;

/** Everything one shape contributes, computed once. The expensive part is `closestPointOnShape`, which
 *  scans the whole polyline per stop. */
function ticksForShape(
  shapeId: string,
  path: ShapePath,
  points: Point[],
  fields: ShapeRender,
  route: Route,
  stopMap: Map<string, Stop>,
): ShapeTicks {
  const features: object[] = [];
  const dirs: ShapeTicks["dirs"] = [];
  const feed = route.feed ?? String(route.type);
  const color = route.color ? `#${route.color}` : COLORS.unknown.color;
  // The same stacking key the polylines use (see buildRoutesGeoJSON), so overlapping ticks stack
  // like — and under — the lines they belong to.
  const sortKey = -routeStackOrder(feed, fields.routeId);
  const stopIds = fields.stopIds ?? [];

  for (let index = 0; index < stopIds.length; index++) {
    const stop = stopMap.get(stopIds[index]);
    if (stop?.lat == null || stop.lon == null) continue;
    const at = { latitude: stop.lat, longitude: stop.lon };
    const foot = closestPointOnShape(at, points);
    if (!foot) continue;
    const terminus = index === 0 || index === stopIds.length - 1;

    // Direction from the line toward the stop: where the name label goes (opposite the tick). Only
    // browse-drawn shapes drive it — a variant shown on selection alone must not flip a label side.
    const towardBearing = bearing(foot, at);
    if (fields.mainLine === true)
      dirs.push({ bearing: towardBearing, sortKey, stopId: stopIds[index] });

    // A normal tick sits at the nearest polyline point pointing at the stop; a terminus cap sits at
    // the polyline END nearest the stop, perpendicular to the end segment so it caps the tip.
    let markPoint = foot;
    let markBearing = towardBearing;
    if (terminus) {
      const start = points[0];
      const end = points[points.length - 1];
      const atStart = haversine(at, start) <= haversine(at, end);
      markPoint = atStart ? start : end;
      const adjacent = atStart ? points[1] : points[points.length - 2];
      markBearing = bearing(markPoint, adjacent) + 90;
    }

    features.push({
      type: "Feature",
      properties: {
        bearing: Math.round(((markBearing + 360) % 360) * 10) / 10,
        color,
        sortKey,
        feed,
        route_id: fields.routeId,
        shape_id: shapeId,
        // The stable key a selection matches its drawn shapes by, so reissues sharing one physical
        // path all resolve to the same tick.
        geom: fields.geom,
        main_line: fields.mainLine === true,
        terminus,
      },
      geometry: {
        type: "Point",
        coordinates: [
          roundCoord(markPoint.longitude),
          roundCoord(markPoint.latitude),
        ],
      },
    });
  }
  return { dirs, features, fields, path };
}

/** Drop entries for shapes no longer passed in, so the cache stays bounded by what is on screen rather
 *  than by every mode the session has ever switched on. */
function prune(live: string[]): void {
  if (shapeCache.size === live.length) return;
  const keep = new Set(live);
  for (const shapeId of shapeCache.keys())
    if (!keep.has(shapeId)) shapeCache.delete(shapeId);
}

/** Test seam: forget everything carried between calls. Production never needs it — the stop/route
 *  identity check below invalidates on its own — but a test that reuses the module must start clean. */
export function resetRouteTickCache(): void {
  shapeCache.clear();
  cachedStopMap = null;
  cachedRouteMap = null;
  lastIds = [];
  lastResult = EMPTY;
}

/** {lat,lon} points for a path, cached by array identity — the same WeakMap trick the other geometry
 *  readers use, and for the same reason: a shape's path is a stable instance, and this runs again
 *  whenever a mode is toggled or a selection resolves. */
const pathCache = new WeakMap<ShapePath, Point[]>();
function pointsOf(path: ShapePath): Point[] {
  let points = pathCache.get(path);
  if (!points) {
    points = Array.from({ length: pointCount(path) }, (_, index) => ({
      latitude: latAt(path, index),
      longitude: lonAt(path, index),
    }));
    pathCache.set(path, points);
  }
  return points;
}

/**
 * The direction ticks: at the polyline point nearest each of a shape's stops, a point tagged with the
 * bearing toward that stop and the route's colour. First and last stop get a terminus cap instead —
 * sitting at the polyline END nearest the stop, oriented across the line.
 *
 * COMPUTED HERE, not fetched. It is a pure function of the geometry, the stops it calls at and the
 * route's colour, every one of which the client already holds — so the server was shipping the OUTPUT
 * of something its inputs could answer. That output was 120,818 point features (1.28 MB gzipped, 37.9
 * MB decoded) covering the whole network, of which a default view draws 3,858; the inputs are the
 * `stopIds` on each shape, 1 KB gzipped for the same shapes. Over half the old payload was the shape's
 * route_id, colour and ids repeated onto all ~30 of its points.
 *
 * Scoped by what is PASSED IN rather than by a filter: shapes arrive a mode at a time and a selection
 * brings its own, so this computes ticks for what is on screen and nothing else.
 */
export function buildRouteTicks(
  shapesMap: Map<string, ShapePath> | null,
  shapeFields: Map<string, ShapeRender> | null,
  stopMap: Map<string, Stop> | null,
  routeMap: Map<string, Route> | null,
): RouteTicks {
  if (!shapesMap || !shapeFields || !stopMap || !routeMap) return EMPTY;

  // A new stop or route table means every cached tick was computed against stale inputs.
  if (stopMap !== cachedStopMap || routeMap !== cachedRouteMap) {
    shapeCache.clear();
    cachedStopMap = stopMap;
    cachedRouteMap = routeMap;
    lastIds = [];
    lastResult = EMPTY;
  }

  // Pass one: make sure every shape on screen has an up-to-date entry, computing only the ones whose
  // path or fields have actually changed. `ids` is the shapes that contribute, in shapesMap's order.
  const ids: string[] = [];
  let recomputed = false;
  for (const [shapeId, path] of shapesMap) {
    const fields = shapeFields.get(shapeId);
    if (!fields?.stopIds?.length) continue;
    const route = routeMap.get(fields.routeId);
    if (!route) continue;
    const points = pointsOf(path);
    if (points.length < 2) continue;

    ids.push(shapeId);
    const cached = shapeCache.get(shapeId);
    if (cached && cached.path === path && cached.fields === fields) continue;
    shapeCache.set(
      shapeId,
      ticksForShape(shapeId, path, points, fields, route, stopMap),
    );
    recomputed = true;
  }

  // Nothing recomputed and the same shapes in the same order ⇒ the same answer, handed back by
  // identity so the memos downstream of `stopDirs` do not fire.
  if (
    !recomputed &&
    ids.length === lastIds.length &&
    ids.every((shapeId, index) => shapeId === lastIds[index])
  )
    return lastResult;

  prune(ids);

  // Pass two: concatenate, IN shapesMap's ORDER. The stopDir pick below breaks ties with a strict `>`,
  // so the first shape seen at a stop keeps the label side — reorder this and labels silently flip.
  const features: object[] = [];
  // Per-stop label direction: the cardinal the name label is placed (away from the line, toward the
  // stop) so it sits opposite the tick — PTV MSG p.162. Taken from the top-priority (visible, highest
  // sortKey) route's tick at that stop, so it matches the tick actually drawn.
  const stopDir = new Map<string, { bearing: number; sortKey: number }>();
  for (const shapeId of ids) {
    const entry = shapeCache.get(shapeId);
    if (!entry) continue;
    for (const feature of entry.features) features.push(feature);
    for (const dir of entry.dirs) {
      const previous = stopDir.get(dir.stopId);
      if (!previous || dir.sortKey > previous.sortKey)
        stopDir.set(dir.stopId, { bearing: dir.bearing, sortKey: dir.sortKey });
    }
  }

  const stopDirs: Record<string, string> = {};
  for (const [stopId, dir] of stopDir)
    stopDirs[stopId] = CARDINAL_LETTER[toCardinal(dir.bearing)];
  lastIds = ids;
  lastResult = { features, stopDirs };
  return lastResult;
}
