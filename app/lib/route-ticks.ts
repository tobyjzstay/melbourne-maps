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

  const features: object[] = [];
  // Per-stop label direction: the cardinal the name label is placed (away from the line, toward the
  // stop) so it sits opposite the tick — PTV MSG p.162. Taken from the top-priority (visible, highest
  // sortKey) route's tick at that stop, so it matches the tick actually drawn.
  const stopDir = new Map<string, { bearing: number; sortKey: number }>();

  for (const [shapeId, path] of shapesMap) {
    const fields = shapeFields.get(shapeId);
    if (!fields?.stopIds?.length) continue;
    const route = routeMap.get(fields.routeId);
    if (!route) continue;
    const points = pointsOf(path);
    if (points.length < 2) continue;

    const feed = route.feed ?? String(route.type);
    const color = route.color ? `#${route.color}` : COLORS.unknown.color;
    // The same stacking key the polylines use (see buildRoutesGeoJSON), so overlapping ticks stack
    // like — and under — the lines they belong to.
    const sortKey = -routeStackOrder(feed, fields.routeId);
    const stopIds = fields.stopIds;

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
      const previous = stopDir.get(stopIds[index]);
      if (fields.mainLine === true && (!previous || sortKey > previous.sortKey))
        stopDir.set(stopIds[index], { bearing: towardBearing, sortKey });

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
  }

  const stopDirs: Record<string, string> = {};
  for (const [stopId, dir] of stopDir)
    stopDirs[stopId] = CARDINAL_LETTER[toCardinal(dir.bearing)];
  return { features, stopDirs };
}
