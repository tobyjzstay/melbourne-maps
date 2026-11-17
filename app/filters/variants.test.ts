import { ShapeKind } from "@/types/shape";
import type { ShapePath } from "@/types/shape";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ShapeDetail } from "@/types/shape";
import { buildVariants } from "./variants";

const meta = (over: Partial<ShapeDetail>): ShapeDetail =>
  ({
    id: "",
    routeId: "R",
    tripId: "",
    path: [],
    headsign: "Airport West",
    direction: 0,
    kind: ShapeKind.Alternative,
    pattern: 0,
    trips: 0,
    days: 0,
    duration: 0,
    isMain: false,
    skips: false,
    mergeGroup: null,
    parentGroup: null,
    ...over,
  }) as ShapeDetail;

// A ShapeDetail names its own shape_id, so the fixture's keys are stamped onto the records here —
// buildVariants reads `id` off the shape rather than being handed a parallel list of trips.
const build = (shapes: Record<string, ShapeDetail>) => {
  const withIds = new Map(
    Object.entries(shapes).map(([id, shape]) => [id, { ...shape, id }]),
  );
  return buildVariants(
    [...withIds.values()],
    new Map<string, ShapePath>(),
    withIds,
  );
};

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
        kind: ShapeKind.Default,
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
        kind: ShapeKind.Default,
        skips: true,
      }),
      allStops: meta({ pattern: 442, mergeGroup: 442, parentGroup: 268 }),
    });
    assert.equal(variants[0].trip.shape_id, "allStops");
  });

  test("still prefers a main shape when nothing was merged", () => {
    const variants = build({
      plain: meta({ pattern: 10, parentGroup: 42 }),
      main: meta({ pattern: 11, parentGroup: 42, kind: ShapeKind.Default }),
    });
    assert.equal(variants.length, 1);
    assert.equal(variants[0].trip.shape_id, "main");
  });

  test("keeps genuinely distinct patterns apart", () => {
    const variants = build({
      full: meta({ pattern: 1741, parentGroup: 3091, kind: ShapeKind.Default }),
      shortWorking: meta({ pattern: 1739, parentGroup: 3080, kind: ShapeKind.Default }),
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
