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

// Diff colours, and nothing else: red is track the correction takes out, green is track it puts in.
const DELETED_COLOR = "#cf202f"; // --color-safety-red
const ADDED_COLOR = "#00843d"; // --color-safety-green

/** One edge of a polyline, keyed by its endpoints so the two sides of a fix can be compared as sets.
 *
 *  Undirected — the key sorts its ends — because a shared run traversed the other way is still the same
 *  piece of track, and 1e-6 degrees is ~0.1 m, far below anything that is a real difference. A fix's two
 *  sides are authored from the same coordinates, so equal points are equal to the digit anyway. */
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

/** The edges of `points` that the `other` side of the fix does not have, as LineStrings — consecutive
 *  ones joined, so a removed run draws as one line rather than as a row of two-point stubs. */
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

/** Each fix as the DIFF between its two sides: the edges only the match has, and the edges only the
 *  replacement has.
 *
 *  Not the two runs whole, which is what this drew first. A match is authored a point or two wider than
 *  the damage — the padding is how it pins itself to the right stretch of track — and those shared edges
 *  are in the replacement too, so drawing the match entire painted "removed" over track that never went
 *  anywhere. What is left after the shared edges cancel is the correction itself.
 *
 *  Static: the corrections are a hand-written list, not data, so it is built once at import. */
const FIXES = REPLACE_SEGMENTS.flatMap(({ match, replacement }, index) => {
  // The anchor is the first point of the match: the padding vertex, which by construction survives the
  // correction and therefore lies on the line the map draws. The removed run does NOT — that is the
  // whole point of it — so it is the anchor, not the geometry, that answers "is this fix's shape on
  // screen".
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

// How close a drawn line has to pass an anchor for the fix to be about a line that is on screen. Wide
// enough for the anchor of a corridor merge, where the two alignments are a few metres apart and the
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

/** The shape corrections in app/lib/shape-fixes.ts, drawn as a diff — for the lines on screen. Debug only.
 *
 *  The corrections are applied at INGEST, so by the time a shape reaches the map the broken run is gone
 *  and there is nothing on screen to say a correction happened there at all. Red dotted is track the
 *  correction removed — it is on no line the map draws, which is the point of it. Green is track it
 *  added, and should sit exactly under the line that is drawn there now.
 *
 *  A fix whose own line is not being drawn — its mode unticked, or another route selected — draws
 *  nothing either: a correction floating away from the line it corrects says nothing about anything.
 *
 *  Over the route lines but under the stops, since the lines are what it is about. */
export function ShapeFixes() {
  const { hiddenIds, map, shapeMetaMap, shapesMap } =
    React.useContext(MapContext);
  const { selected } = React.useContext(SelectedContext);
  const { debugMode } = React.useContext(MapSettingsContext);
  const enabled = process.env.NODE_ENV === "development" && debugMode;
  const builtRef = React.useRef(false);

  // The lines the map is drawing, as a grid of segments. `main_line` and "route not hidden" is the same
  // pair of conditions the routes-line filter applies (see useLayerVisibility); a selection replaces
  // both, since it hides the base lines and draws its own shape instead.
  const drawn = React.useMemo(() => {
    const grid = new Map<string, [Point, Point][]>();
    if (!enabled || !shapesMap || !shapeMetaMap) return grid;
    const selectedShapeId = selected.trip?.shape_id;
    const isolated = !!(selected.trip ?? selected.vehicle ?? selected.departure); // prettier-ignore
    for (const [shapeId, shape] of shapesMap) {
      if (isolated) {
        if (shapeId !== selectedShapeId) continue;
      } else {
        const meta = shapeMetaMap.get(shapeId);
        if (!meta?.mainLine || hiddenIds.has(meta.route_id)) continue;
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
  }, [enabled, hiddenIds, selected, shapeMetaMap, shapesMap]);

  // Only the fixes whose own line is one of those.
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
    // Built once and then hidden, rather than torn down: the geometry never changes, so re-adding it on
    // every toggle would buy nothing.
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
    // Added first, removed on top: where a fix swaps one alignment for a parallel one the two run within
    // metres of each other, and the removed side is the one with nothing else on the map to show it.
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
        // Round caps on a zero-length dash are how a line-layer draws DOTS.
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
