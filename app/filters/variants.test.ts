import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Direction, Shape, Trip } from "@/types/gtfs";
import { ShapeMeta } from "../util";
import { buildVariants } from "./variants";

const meta = (over: Partial<ShapeMeta>): ShapeMeta =>
  ({
    route_id: "R",
    trip_id: "",
    headsign: "Airport West",
    direction: 0,
    kind: "other",
    pattern: 0,
    trips: 0,
    days: 0,
    duration: 0,
    isMain: false,
    skips: false,
    mergeGroup: null,
    parentGroup: null,
    ...over,
  }) as ShapeMeta;

const trip = (shapeId: string): Trip =>
  ({
    trip_id: `t-${shapeId}`,
    route_id: "R",
    shape_id: shapeId,
    trip_headsign: "Airport West",
    direction_id: Direction.Outbound,
    service_id: "",
    // route_id is a generated union of every real route, so a stand-in has to go via unknown.
  }) as unknown as Trip;

const build = (shapes: Record<string, ShapeMeta>) =>
  buildVariants(
    Object.keys(shapes).map(trip),
    new Map<string, Shape[]>(),
    new Map(Object.entries(shapes)),
    null,
  );

describe("buildVariants", () => {
  // Route 59 to Airport West: the express (1828) and the all-stops variant (1837) share a merge group,
  // so they are ONE entry — before this they were two, both rendering without a variant suffix.
  test("59: an express and its all-stops twin are one variant", () => {
    const variants = build({
      express: meta({
        pattern: 1828,
        mergeGroup: 1837,
        parentGroup: 3086,
        skips: true,
      }),
      allStops: meta({
        pattern: 1837,
        mergeGroup: 1837,
        parentGroup: 3091,
        kind: "main",
      }),
    });
    assert.equal(variants.length, 1);
    assert.deepEqual(variants[0].shapeIds.sort(), ["allStops", "express"]);
  });

  // The representative's trip is what the stop list and timeline are drawn from, so it has to be the
  // member that stops everywhere — otherwise merging silently hides the stops the express runs past.
  test("represents a merged variant by its all-stops member", () => {
    const variants = build({
      express: meta({
        pattern: 1828,
        mergeGroup: 1837,
        parentGroup: 3086,
        skips: true,
      }),
      allStops: meta({ pattern: 1837, mergeGroup: 1837, parentGroup: 3091 }),
    });
    assert.equal(variants[0].trip.shape_id, "allStops");
  });

  // Measured over the payload: 64 merge groups have no kind:"main" member at all and another 44 have
  // one that itself skips, so preferring "main" would pick an express in both cases.
  test("prefers the all-stops member over a main one that skips", () => {
    const variants = build({
      expressMain: meta({
        pattern: 440,
        mergeGroup: 442,
        parentGroup: 266,
        kind: "main",
        skips: true,
      }),
      allStops: meta({ pattern: 442, mergeGroup: 442, parentGroup: 268 }),
    });
    assert.equal(variants[0].trip.shape_id, "allStops");
  });

  test("still prefers a main shape when nothing was merged", () => {
    const variants = build({
      plain: meta({ pattern: 10, parentGroup: 42 }),
      main: meta({ pattern: 11, parentGroup: 42, kind: "main" }),
    });
    assert.equal(variants.length, 1);
    assert.equal(variants[0].trip.shape_id, "main");
  });

  test("keeps genuinely distinct patterns apart", () => {
    const variants = build({
      full: meta({ pattern: 1741, parentGroup: 3091, kind: "main" }),
      shortWorking: meta({ pattern: 1739, parentGroup: 3080, kind: "main" }),
    });
    assert.equal(variants.length, 2);
  });

  test("unions the trip count and shape ids of a merged variant", () => {
    const variants = build({
      express: meta({ pattern: 1828, mergeGroup: 1837, parentGroup: 3086 }),
      allStops: meta({ pattern: 1837, mergeGroup: 1837, parentGroup: 3091 }),
      reissue: meta({ pattern: 1837, mergeGroup: 1837, parentGroup: 3091 }),
    });
    assert.equal(variants.length, 1);
    assert.equal(variants[0].tripCount, 3);
    assert.equal(variants[0].shapeIds.length, 3);
  });
});
