import maplibregl from "maplibre-gl";
import React from "react";
import { MapSettingsContext } from "../hooks/useMapSettings";
import type { Point } from "../lib/geo";
import { insertMapLayerBefore } from "../lib/layer-order";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { REPLACE_SEGMENTS } from "../lib/shape-fixes";
import { ZIndexLayer } from "../lib/z-index";
import { lineCoords } from "../lib/route-geojson";
import { MapContext, SelectedContext } from "./maps";

const SOURCE = SOURCES.shapeFixes;

// Red is track a correction removes, green is track it adds.
const DELETED_COLOR = "#cf202f"; // --color-safety-red
const ADDED_COLOR = "#00843d"; // --color-safety-green

/** Undirected (the key sorts its ends): a shared run traversed the other way is the same track.
 *  1e-6 degrees is ~0.1 m, and a fix's two sides share coordinates, so equal points match exactly. */
const edgeKey = (from: Point, to: Point) => {
  const round = (point: Point) =>
    `${point.latitude.toFixed(6)},${point.longitude.toFixed(6)}`;
  const [a, b] = [round(from), round(to)].sort();
  return `${a}|${b}`;
};

const edgeKeys = (points: Point[]) => {
  const keys = new Set<string>();
  for (let i = 1; i < points.length; i++)
    keys.add(edgeKey(points[i - 1], points[i]));
  return keys;
};

/** The edges of `points` that `other` lacks, as LineStrings, consecutive ones joined into one line. */
function differingRuns(points: Point[], other: Point[]) {
  const otherKeys = edgeKeys(other);
  const runs: Point[][] = [];
  let run: Point[] = [];
  for (let i = 1; i < points.length; i++) {
    if (otherKeys.has(edgeKey(points[i - 1], points[i]))) {
      run = [];
      continue;
    }
    if (run.length === 0) run.push(points[i - 1]);
    run.push(points[i]);
    if (run.length === 2) runs.push(run);
  }
  return runs;
}

/** Each fix as the diff between its two sides: edges only the match has, and edges only the
 *  replacement has. A match is authored a point or two wider than the damage to pin it to the right
 *  stretch, so drawing it whole painted "removed" over track that never moved.
 *
 *  Built once at import: the corrections are a hand-written list. */
const FIXES = REPLACE_SEGMENTS.flatMap(({ match, replacement }, index) => {
  // The match's first point is padding, so it survives the correction and lies on the drawn line; the
  // removed run doesn't. So the anchor answers "is this fix's shape on screen".
  const anchor = match[0];
  return [
    { kind: "deleted" as const, runs: differingRuns(match, replacement) },
    { kind: "added" as const, runs: differingRuns(replacement, match) },
  ].flatMap(({ kind, runs }) =>
    runs.map((run) => ({
      anchor,
      feature: {
        type: "Feature" as const,
        properties: { fix: index, kind },
        geometry: {
          type: "LineString" as const,
          coordinates: run.map((point) => [point.longitude, point.latitude]),
        },
      },
    })),
  );
});

// Wide enough for a corridor merge's anchor, where the two alignments are a few metres apart and the
// drawn one may be either.
const ANCHOR_M = 60;
// ~500 m cells: the anchor test asks its own cell and the eight around it.
const CELL = 0.005;
const cellKey = (latitude: number, longitude: number) =>
  `${Math.round(latitude / CELL)},${Math.round(longitude / CELL)}`;

const METRES_PER_LAT = 110540;
const metresPerLon = (latitude: number) =>
  111320 * Math.cos((latitude * Math.PI) / 180);

function distanceToSegment(point: Point, a: Point, b: Point) {
  const k = metresPerLon(a.latitude);
  const bx = (b.longitude - a.longitude) * k;
  const by = (b.latitude - a.latitude) * METRES_PER_LAT;
  const px = (point.longitude - a.longitude) * k;
  const py = (point.latitude - a.latitude) * METRES_PER_LAT;
  const l2 = bx * bx + by * by;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / l2));
  return Math.hypot(px - t * bx, py - t * by);
}

/** Debug only: the shape corrections in app/lib/shape-fixes.ts, drawn as a diff for the lines on
 *  screen. They are applied at ingest, so otherwise nothing shows a correction happened. Red dotted is
 *  removed track (on no drawn line); green is added track and should sit under the drawn line.
 *
 *  A fix whose line isn't drawn (mode unticked, another route selected) draws nothing. Over the route
 *  lines, under the stops. */
export function ShapeFixes() {
  const { hiddenIds, map, shapeDetails, shapesMap } =
    React.useContext(MapContext);
  const { selected } = React.useContext(SelectedContext);
  const { debugMode } = React.useContext(MapSettingsContext);
  const enabled = process.env.NODE_ENV === "development" && debugMode;
  const builtRef = React.useRef(false);

  // `main_line` and "route not hidden" are the routes-line filter's conditions (see useLayerVisibility);
  // a selection replaces both, since it hides the base lines and draws its own shape.
  const drawn = React.useMemo(() => {
    const grid = new Map<string, [Point, Point][]>();
    if (!enabled || !shapesMap || !shapeDetails) return grid;
    const selectedShapeId = selected.trip?.shape_id;
    const isolated = !!(selected.trip ?? selected.vehicle ?? selected.departure); // prettier-ignore
    for (const [shapeId, shape] of shapesMap) {
      if (isolated) {
        if (shapeId !== selectedShapeId) continue;
      } else {
        const meta = shapeDetails.get(shapeId);
        if (!meta?.mainLine || hiddenIds.has(meta.routeId)) continue;
      }
      const points = lineCoords(shape).map(([longitude, latitude]) => ({
        latitude,
        longitude,
      }));
      for (let i = 1; i < points.length; i++) {
        const segment: [Point, Point] = [points[i - 1], points[i]];
        for (const point of segment) {
          const key = cellKey(point.latitude, point.longitude);
          (grid.get(key) ?? grid.set(key, []).get(key)!).push(segment);
        }
      }
    }
    return grid;
  }, [enabled, hiddenIds, selected, shapeDetails, shapesMap]);

  const data = React.useMemo(() => {
    const onScreen = ({ anchor }: (typeof FIXES)[number]) => {
      const [latCell, lonCell] = cellKey(anchor.latitude, anchor.longitude)
        .split(",")
        .map(Number);
      for (let dLat = -1; dLat <= 1; dLat++)
        for (let dLon = -1; dLon <= 1; dLon++)
          for (const [a, b] of drawn.get(
            `${latCell + dLat},${lonCell + dLon}`,
          ) ?? [])
            if (distanceToSegment(anchor, a, b) <= ANCHOR_M) return true;
      return false;
    };
    return {
      type: "FeatureCollection" as const,
      features: FIXES.filter(onScreen).map((entry) => entry.feature),
    };
  }, [drawn]);

  React.useEffect(() => {
    if (!map) return;
    // Built once and then hidden: the geometry never changes.
    if (builtRef.current) {
      for (const layer of Object.values(LAYERS.shapeFixes))
        map.setLayoutProperty(
          layer,
          "visibility",
          enabled ? "visible" : "none",
        );
      (map.getSource(SOURCE) as maplibregl.GeoJSONSource | undefined)?.setData(
        data,
      );
      return;
    }
    if (!enabled) return;

    map.addSource(SOURCE, { type: "geojson", data });
    // Added first, removed on top: where a fix swaps an alignment for a parallel one, the removed side is
    // the one with nothing else on the map to show it.
    map.addLayer(
      {
        id: LAYERS.shapeFixes.added,
        type: "line",
        source: SOURCE,
        filter: ["==", ["get", "kind"], "added"],
        paint: {
          "line-color": ADDED_COLOR,
          "line-opacity": 0.9,
          "line-width": 3,
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    map.addLayer(
      {
        id: LAYERS.shapeFixes.deleted,
        type: "line",
        source: SOURCE,
        filter: ["==", ["get", "kind"], "deleted"],
        // Round caps on a zero-length dash draw dots.
        layout: { "line-cap": "round" },
        paint: {
          "line-color": DELETED_COLOR,
          "line-dasharray": [0, 1.8],
          "line-opacity": 0.9,
          "line-width": 4,
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.STOP),
    );
    builtRef.current = true;
  }, [map, enabled, data]);

  return null;
}
