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

// A variant collects every shape_id that shares its path, and PTV reissues those ids constantly. So
// "stale" has to mean the whole group is gone from the current feed, not that one id in it is.
describe("buildVariants — archived shapes", () => {
  test("a variant whose shapes are all archived is stale", () => {
    const variants = build({
      gone: meta({ pattern: 500, archived: { geom: 1 } }),
      goneToo: meta({ pattern: 500, archived: { geom: 1 } }), // same geometry → same row
    });
    assert.equal(variants.length, 1);
    assert.equal(variants[0].archived, true);
  });

  test("one surviving shape keeps the whole variant current", () => {
    const variants = build({
      reissued: meta({ pattern: 500, archived: { geom: 1 } }),
      current: meta({ pattern: 500 }), // same pattern → same variant
    });
    assert.equal(variants.length, 1);
    assert.equal(
      variants[0].archived,
      false,
      "the feed still runs this path under a new id",
    );
  });

  test("a live-only variant is never stale", () => {
    const variants = build({ current: meta({ pattern: 500 }) });
    assert.equal(variants[0].archived, false);
  });

  // The City Circle case, one level up: a route is stale when every variant it has is. That rule lives in
  // RouteRow, and this pins the input it reads — two directions, both archived.
  test("a route whose every variant is archived has no current variant", () => {
    const variants = build({
      up: meta({ pattern: 500, archived: { geom: 1 } }),
      down: meta({ pattern: 501, archived: { geom: 2 }, direction: 1 }),
    });
    assert.equal(variants.length, 2);
    assert.equal(
      variants.every((variant) => variant.archived),
      true,
    );
  });
});

// The rule the archive rests on: a path that is not EXACTLY a live one gets its own row, and one that is
// exactly a live one is never sent at all. Grouping keys on the payload's geometry index, which the
// server assigns byte for byte — not on shapeFingerprint, which is start|mid|end|count and would merge
// two archived paths that differ only in the middle.
describe("buildVariants — archived paths group exactly", () => {
  test("two archived paths that differ are two rows", () => {
    const variants = build({
      august: meta({ pattern: -1, archived: { geom: 7 } }),
      september: meta({ pattern: -1, archived: { geom: 8 } }),
    });
    assert.equal(variants.length, 2);
    assert.equal(
      variants.every((variant) => variant.archived),
      true,
    );
  });

  test("two archived shapes of the identical path are one row", () => {
    const variants = build({
      reissued: meta({ pattern: -1, archived: { geom: 7 } }),
      sameAgain: meta({ pattern: -1, archived: { geom: 7 } }),
    });
    assert.equal(variants.length, 1);
    assert.deepEqual(variants[0].shapeIds.sort(), ["reissued", "sameAgain"]);
  });
});
