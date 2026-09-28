import React from "react";
import { MapSettingsContext } from "../hooks/useMapSettings";
import type { Point } from "../lib/geo";
import { insertMapLayerBefore } from "../lib/layer-order";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { REPLACE_SEGMENTS } from "../lib/shape-fixes";
import { ZIndexLayer } from "../lib/z-index";
import { MapContext } from "./maps";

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
const FIXES = {
  type: "FeatureCollection" as const,
  features: REPLACE_SEGMENTS.flatMap(({ match, replacement }) =>
    [
      { kind: "deleted" as const, runs: differingRuns(match, replacement) },
      { kind: "added" as const, runs: differingRuns(replacement, match) },
    ].flatMap(({ kind, runs }) =>
      runs.map((run) => ({
        type: "Feature" as const,
        properties: { kind },
        geometry: {
          type: "LineString" as const,
          coordinates: run.map((point) => [point.longitude, point.latitude]),
        },
      })),
    ),
  ),
};

/** The shape corrections in app/lib/shape-fixes.ts, drawn as a diff. Debug only.
 *
 *  The corrections are applied at INGEST, so by the time a shape reaches the map the broken run is gone
 *  and there is nothing on screen to say a correction happened there at all. Red dotted is track the
 *  correction removed — it is on no line the map draws, which is the point of it. Green is track it
 *  added, and should sit exactly under the line that is drawn there now.
 *
 *  A fix that changes nothing draws nothing, which is a finding in itself: see `pnpm check:shape-fixes`.
 *
 *  Over the route lines but under the stops, since the lines are what it is about. */
export function ShapeFixes() {
  const { map } = React.useContext(MapContext);
  const { debugMode } = React.useContext(MapSettingsContext);
  const enabled = process.env.NODE_ENV === "development" && debugMode;
  const builtRef = React.useRef(false);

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
      return;
    }
    if (!enabled) return;

    map.addSource(SOURCE, { type: "geojson", data: FIXES });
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
  }, [map, enabled]);

  return null;
}
