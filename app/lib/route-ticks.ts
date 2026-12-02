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
  /** stop_id → the cardinal its label sits on, away from the line. */
  stopDirs: Record<string, string>;
};

const EMPTY: RouteTicks = { features: [], stopDirs: {} };

/** One shape's finished contribution. `path` and `fields` are stable instances (shape store; passed
 *  through `tickFields`), so identity tells whether the entry still describes the shape. */
type ShapeTicks = {
  dirs: { bearing: number; sortKey: number; stopId: string }[];
  features: object[];
  fields: ShapeRender;
  path: ShapePath;
};

/** Per-shape results carried between calls. A selection makes `tickFields` a new Map; recomputing every
 *  shape cost 32,418,437 point visits across 2,042 shapes, 162 ms of main thread per click on a
 *  production build. Validated by `path`/`fields` identity, only changed shapes recompute (26 shapes,
 *  13 ms for a tram route).
 *
 *  Memory for time: the ~71k feature objects stay alive between calls (same peak, less churn); `prune`
 *  bounds the cache to what is on screen. */
const shapeCache = new Map<string, ShapeTicks>();
/** Every entry depends on these (stop coordinates, route colour and stacking) without tracking them, so
 *  a new instance of either invalidates the lot. They change on a mode switch, not a selection. */
let cachedStopMap: Map<string, Stop> | null = null;
let cachedRouteMap: Map<string, Route> | null = null;
/** The last answer, returned by identity when nothing changed: downstream memos key off `stopDirs`
 *  (liveStopFeatures in app/map/stops.tsx), and a new object would re-send the whole stops source. */
let lastIds: string[] = [];
let lastResult: RouteTicks = EMPTY;

/** The expensive part is `closestPointOnShape`, which scans the whole polyline per stop. */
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
  // The polylines' stacking key (buildRoutesGeoJSON), so ticks stack like, and under, their lines.
  const sortKey = -routeStackOrder(feed, fields.routeId);
  const stopIds = fields.stopIds ?? [];

  for (let index = 0; index < stopIds.length; index++) {
    const stop = stopMap.get(stopIds[index]);
    if (stop?.lat == null || stop.lon == null) continue;
    const at = { latitude: stop.lat, longitude: stop.lon };
    const foot = closestPointOnShape(at, points);
    if (!foot) continue;
    const terminus = index === 0 || index === stopIds.length - 1;

    // From the line toward the stop: the label goes opposite the tick. Only browse-drawn shapes drive
    // it, so a variant shown only on selection can't flip a label side.
    const towardBearing = bearing(foot, at);
    if (fields.mainLine === true)
      dirs.push({ bearing: towardBearing, sortKey, stopId: stopIds[index] });

    // A terminus cap sits at the polyline end nearest the stop, perpendicular to the end segment.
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
        // A selection matches its drawn shapes by this, so reissues of one physical path resolve to the
        // same tick.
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

/** Keeps the cache bounded by what is on screen, not every mode the session ever switched on. */
function prune(live: string[]): void {
  if (shapeCache.size === live.length) return;
  const keep = new Set(live);
  for (const shapeId of shapeCache.keys())
    if (!keep.has(shapeId)) shapeCache.delete(shapeId);
}

/** Test seam: forget everything carried between calls. Production relies on the stop/route identity
 *  check. */
export function resetRouteTickCache(): void {
  shapeCache.clear();
  cachedStopMap = null;
  cachedRouteMap = null;
  lastIds = [];
  lastResult = EMPTY;
}

/** Cached by array identity: a shape's path is a stable instance, and this reruns on every mode toggle
 *  or selection. */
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
 * bearing toward the stop and the route's colour. First and last stops get a terminus cap at the
 * polyline end, across the line.
 *
 * Computed here, not fetched: the inputs (each shape's `stopIds`, 1 KB gzipped) are already on the
 * client, while the server's output was 120,818 features (1.28 MB gzipped) of which a default view
 * draws 3,858. Scoped by what is passed in, i.e. what is on screen.
 */
export function buildRouteTicks(
  shapesMap: Map<string, ShapePath> | null,
  shapeFields: Map<string, ShapeRender> | null,
  stopMap: Map<string, Stop> | null,
  routeMap: Map<string, Route> | null,
): RouteTicks {
  if (!shapesMap || !shapeFields || !stopMap || !routeMap) return EMPTY;

  // A new stop or route table: every cached tick is stale.
  if (stopMap !== cachedStopMap || routeMap !== cachedRouteMap) {
    shapeCache.clear();
    cachedStopMap = stopMap;
    cachedRouteMap = routeMap;
    lastIds = [];
    lastResult = EMPTY;
  }

  // Pass one: update entries whose path or fields changed. `ids` is the contributing shapes, in
  // shapesMap's order.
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

  // Same shapes, same order, nothing recomputed: hand back the same object so the `stopDirs` memos
  // don't fire.
  if (
    !recomputed &&
    ids.length === lastIds.length &&
    ids.every((shapeId, index) => shapeId === lastIds[index])
  )
    return lastResult;

  prune(ids);

  // Pass two: concatenate in shapesMap's order. The stopDir tie-break is a strict `>`, so the first
  // shape at a stop keeps the label side; reorder this and labels silently flip.
  const features: object[] = [];
  // Per-stop label side (PTV MSG p.162), from the top-priority (visible, highest sortKey) route's tick
  // there, so it matches the tick drawn.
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
