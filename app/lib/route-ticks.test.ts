import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Route } from "@/types/route";
import type { Stop } from "@/types/stop";
import {
  bearing,
  closestPointOnShape,
  haversine,
  roundCoord,
  toCardinal,
  Bearing,
} from "./geo";
import {
  latAt,
  lonAt,
  pointCount,
  type ShapePath,
  type ShapeRender,
} from "@/types/shape";
import { COLORS } from "../constants";
import { routeStackOrder } from "./route-geojson";
import { buildRouteTicks, resetRouteTickCache } from "./route-ticks";

// ─── A reference implementation ───────────────────────────────────────────────────────────────────
// The function as it was before the per-shape cache: one nested loop, nothing carried between calls.
// Kept here so the cache is checked against the behaviour it replaced rather than against itself — a
// cache that is wrong in the same way twice would pass any test written only in terms of the new code.
const CARDINAL_LETTER: Record<string, string> = {
  [Bearing.North]: "N",
  [Bearing.East]: "E",
  [Bearing.South]: "S",
  [Bearing.West]: "W",
};

function referenceTicks(
  shapesMap: Map<string, ShapePath>,
  shapeFields: Map<string, ShapeRender>,
  stopMap: Map<string, Stop>,
  routeMap: Map<string, Route>,
) {
  const features: object[] = [];
  const stopDir = new Map<string, { bearing: number; sortKey: number }>();
  for (const [shapeId, path] of shapesMap) {
    const fields = shapeFields.get(shapeId);
    if (!fields?.stopIds?.length) continue;
    const route = routeMap.get(fields.routeId);
    if (!route) continue;
    const points = Array.from({ length: pointCount(path) }, (_, index) => ({
      latitude: latAt(path, index),
      longitude: lonAt(path, index),
    }));
    if (points.length < 2) continue;
    const feed = route.feed ?? String(route.type);
    const color = route.color ? `#${route.color}` : COLORS.unknown.color;
    const sortKey = -routeStackOrder(feed, fields.routeId);
    const stopIds = fields.stopIds;
    for (let index = 0; index < stopIds.length; index++) {
      const stop = stopMap.get(stopIds[index]);
      if (stop?.lat == null || stop.lon == null) continue;
      const at = { latitude: stop.lat, longitude: stop.lon };
      const foot = closestPointOnShape(at, points);
      if (!foot) continue;
      const terminus = index === 0 || index === stopIds.length - 1;
      const towardBearing = bearing(foot, at);
      const previous = stopDir.get(stopIds[index]);
      if (fields.mainLine === true && (!previous || sortKey > previous.sortKey))
        stopDir.set(stopIds[index], { bearing: towardBearing, sortKey });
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

// ─── Fixtures ─────────────────────────────────────────────────────────────────────────────────────
// Two routes of DIFFERENT types, so routeStackOrder gives them different sortKeys and the tie-break
// below is a real contest rather than two equal claims.
const routeMap = new Map<string, Route>([
  [
    "TRAM",
    { id: "TRAM", feed: "3", type: 0, color: "78BE20" } as unknown as Route,
  ],
  [
    "TRAIN",
    { id: "TRAIN", feed: "2", type: 2, color: "0072CE" } as unknown as Route,
  ],
]);

const stopMap = new Map<string, Stop>([
  ["s1", { id: "s1", lat: -37.8, lon: 144.95 }],
  ["s2", { id: "s2", lat: -37.81, lon: 144.96 }],
  ["s3", { id: "s3", lat: -37.82, lon: 144.97 }],
  // Shared by both shapes below — this is the stop whose label side is contested.
  ["shared", { id: "shared", lat: -37.805, lon: 144.955 }],
  // Deliberately has no coordinates: the builder must skip it, not emit a tick at NaN.
  ["nocoord", { id: "nocoord" }],
]);

// Lat, lon, lat, lon … see ShapePath.
const tramPath: ShapePath = [-37.8, 144.95, -37.81, 144.96, -37.82, 144.97];
const trainPath: ShapePath = [-37.79, 144.94, -37.83, 144.98];

// Two variants of the SAME route, so they carry the same sortKey and the tie-break below is a genuine
// tie — the case the strict `>` decides, and the common one in the real data (tram variants sharing
// stops). One runs due east NORTH of `shared`, the other due east SOUTH of it, so the bearing each
// claims for that stop is opposite: whichever is seen first owns the label side.
const northOfShared: ShapePath = [-37.8, 144.95, -37.8, 144.96];
const southOfShared: ShapePath = [-37.81, 144.95, -37.81, 144.96];

// `geom` is the shape's physical-path id (a number — see ShapeDetail), carried onto every tick.
const fields = (
  routeId: string,
  stopIds: string[],
  mainLine: boolean,
  geom = 1,
): ShapeRender =>
  ({
    routeId,
    kind: "default",
    stopIds,
    mainLine,
    geom,
  }) as unknown as ShapeRender;

const tramFields = fields(
  "TRAM",
  ["s1", "shared", "s2", "nocoord", "s3"],
  true,
);
const trainFields = fields("TRAIN", ["s1", "shared", "s3"], true, 3);

const shapesMap = new Map<string, ShapePath>([
  ["tram-1", tramPath],
  ["train-1", trainPath],
]);
const fieldsMap = new Map<string, ShapeRender>([
  ["tram-1", tramFields],
  ["train-1", trainFields],
]);

/** What the caller does on every render: a NEW Map over the same field objects. This is the change
 *  that used to recompute the whole network, so every test goes through it. */
const remerged = (overrides?: Map<string, ShapeRender>) => {
  const merged = new Map(fieldsMap);
  for (const [id, value] of overrides ?? []) merged.set(id, value);
  return merged;
};

describe("buildRouteTicks", () => {
  test("buildRouteTicks matches the uncached reference on a first run", () => {
    resetRouteTickCache();
    assert.deepEqual(
      buildRouteTicks(shapesMap, remerged(), stopMap, routeMap),
      referenceTicks(shapesMap, fieldsMap, stopMap, routeMap),
    );
  });

  test("buildRouteTicks matches the reference when fields are re-merged unchanged", () => {
    resetRouteTickCache();
    buildRouteTicks(shapesMap, remerged(), stopMap, routeMap);
    // The selection case in miniature: same field objects, a fresh Map around them.
    assert.deepEqual(
      buildRouteTicks(shapesMap, remerged(), stopMap, routeMap),
      referenceTicks(shapesMap, fieldsMap, stopMap, routeMap),
    );
  });

  test("buildRouteTicks returns the same object when nothing changed", () => {
    resetRouteTickCache();
    const first = buildRouteTicks(shapesMap, remerged(), stopMap, routeMap);
    const second = buildRouteTicks(shapesMap, remerged(), stopMap, routeMap);
    // Identity, not equality: liveStopFeatures memoises on stopDirs, so a new object rebuilds and
    // re-sends the entire stops source for no reason.
    assert.equal(second, first);
    assert.equal(second.stopDirs, first.stopDirs);
  });

  test("buildRouteTicks matches the reference after ONE shape's fields are swapped", () => {
    resetRouteTickCache();
    buildRouteTicks(shapesMap, remerged(), stopMap, routeMap);
    // What a vehicle selection does: one shape gains detail, the rest are untouched.
    const swapped = fields("TRAM", ["s1", "shared", "s3"], true, 2);
    const nextFields = new Map(fieldsMap).set("tram-1", swapped);
    assert.deepEqual(
      buildRouteTicks(
        shapesMap,
        remerged(new Map([["tram-1", swapped]])),
        stopMap,
        routeMap,
      ),
      referenceTicks(shapesMap, nextFields, stopMap, routeMap),
    );
  });

  test("buildRouteTicks matches the reference after a shape is removed", () => {
    resetRouteTickCache();
    buildRouteTicks(shapesMap, remerged(), stopMap, routeMap);
    const fewer = new Map([["train-1", trainPath]]);
    assert.deepEqual(
      buildRouteTicks(fewer, remerged(), stopMap, routeMap),
      referenceTicks(fewer, fieldsMap, stopMap, routeMap),
    );
  });

  test("buildRouteTicks matches the reference after a shape is added back", () => {
    resetRouteTickCache();
    buildRouteTicks(
      new Map([["train-1", trainPath]]),
      remerged(),
      stopMap,
      routeMap,
    );
    assert.deepEqual(
      buildRouteTicks(shapesMap, remerged(), stopMap, routeMap),
      referenceTicks(shapesMap, fieldsMap, stopMap, routeMap),
    );
  });

  test("buildRouteTicks recomputes when the stop table is replaced", () => {
    resetRouteTickCache();
    buildRouteTicks(shapesMap, remerged(), stopMap, routeMap);
    // A stop moves. Nothing per-shape changed identity, so only the stopMap check can catch this.
    const moved = new Map(stopMap).set("s1", {
      id: "s1",
      lat: -37.5,
      lon: 144.5,
    });
    assert.deepEqual(
      buildRouteTicks(shapesMap, remerged(), moved, routeMap),
      referenceTicks(shapesMap, fieldsMap, moved, routeMap),
    );
  });

  test("buildRouteTicks recomputes when the route table is replaced", () => {
    resetRouteTickCache();
    buildRouteTicks(shapesMap, remerged(), stopMap, routeMap);
    const recoloured = new Map(routeMap).set("TRAM", {
      id: "TRAM",
      feed: "3",
      type: 0,
      color: "FFFFFF",
    } as unknown as Route);
    assert.deepEqual(
      buildRouteTicks(shapesMap, remerged(), stopMap, recoloured),
      referenceTicks(shapesMap, fieldsMap, stopMap, recoloured),
    );
  });

  test("buildRouteTicks keeps the shapesMap order that decides a tied label side", () => {
    // Two variants of one route: identical sortKey, both mainLine, opposite sides of `shared`. The
    // strict `>` means the FIRST one iterated keeps the stop, so reordering the map must flip the
    // label — and the cached path has to reproduce that, not serve whichever side it computed first.
    const tiedFields = new Map<string, ShapeRender>([
      ["north", fields("TRAM", ["s1", "shared", "s3"], true, 10)],
      ["south", fields("TRAM", ["s1", "shared", "s3"], true, 11)],
    ]);
    const forward = new Map<string, ShapePath>([
      ["north", northOfShared],
      ["south", southOfShared],
    ]);
    const reversed = new Map<string, ShapePath>([
      ["south", southOfShared],
      ["north", northOfShared],
    ]);

    resetRouteTickCache();
    const first = buildRouteTicks(
      forward,
      new Map(tiedFields),
      stopMap,
      routeMap,
    );
    // NO reset: the reorder has to go through the cache, which is where it could go wrong.
    const second = buildRouteTicks(
      reversed,
      new Map(tiedFields),
      stopMap,
      routeMap,
    );

    assert.deepEqual(
      first,
      referenceTicks(forward, tiedFields, stopMap, routeMap),
    );
    assert.deepEqual(
      second,
      referenceTicks(reversed, tiedFields, stopMap, routeMap),
    );
    // The line north of the stop points south at it, and vice versa. If these ever match, the tie is
    // not being decided by iteration order any more and the assertion above has stopped meaning much.
    assert.equal(first.stopDirs.shared, "S");
    assert.equal(second.stopDirs.shared, "N");
  });

  test("buildRouteTicks ignores a stop with no coordinates", () => {
    resetRouteTickCache();
    const result = buildRouteTicks(shapesMap, remerged(), stopMap, routeMap);
    assert.equal(result.stopDirs.nocoord, undefined);
    assert.ok(
      !JSON.stringify(result.features).includes("null,null"),
      "no tick should be emitted at a missing coordinate",
    );
  });
});
