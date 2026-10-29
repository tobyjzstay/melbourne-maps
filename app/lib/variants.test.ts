import { ShapeKind } from "@/types/shape";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { RouteType } from "@/types/gtfs";
import {
  drawnShapeIds,
  fansOutToVariant,
  mergeGroupShapeIds,
  routeRepScore,
  variantKeyOf,
  isMainShape,
  variantKeys,
  variantSuffix,
} from "./variants";

type Meta =
  Parameters<typeof variantKeys>[0] extends Map<string, infer V> ? V : never;

const meta = (over: Partial<Meta> & { pattern: number }): Meta => ({
  routeId: "R",
  direction: 0,
  mergeGroup: null,
  parentGroup: null,
  ...over,
});

/** A metadata map from `shapeId: [pattern, mergeGroup, parentGroup]` triples. */
const mapOf = (
  shapes: Record<string, [number, number | null, number | null]>,
) =>
  new Map(
    Object.entries(shapes).map(
      ([shapeId, [pattern, mergeGroup, parentGroup]]) => [
        shapeId,
        meta({ pattern, mergeGroup, parentGroup }),
      ],
    ),
  );

/** Which shapes end up in the same variant, as sorted groups. */
const grouping = (map: Parameters<typeof variantKeys>[0]) => {
  const byKey = new Map<string, string[]>();
  for (const [shapeId, key] of variantKeys(map))
    (byKey.get(key) ?? byKey.set(key, []).get(key)!).push(shapeId);
  return [...byKey.values()]
    .map((group) => group.sort())
    .sort((a, b) => a[0].localeCompare(b[0]));
};

describe("variantKeys", () => {
  // The bug this exists for: route 59 to Airport West rendered TWO entries with no variant suffix,
  // because the express pattern won the busiest-pattern rule while its all-stops twin carried PTV's
  // is_main flag. Ingest had already grouped them (merge_group), and nothing read it.
  test("59: merges an express onto the all-stops variant it shares a merge group with", () => {
    // express (pattern 1828) and all-stops (1837), both merge_group 1837, different stop sequences
    // and therefore different parent groups.
    const groups = grouping(
      mapOf({ express: [1828, 1837, 3086], allStops: [1837, 1837, 3091] }),
    );
    assert.deepEqual(groups, [["allStops", "express"]]);
  });

  test("leaves patterns with no merge group apart", () => {
    const groups = grouping(
      mapOf({ full: [1741, null, 3091], shortWorking: [1739, null, 3080] }),
    );
    assert.deepEqual(groups, [["full"], ["shortWorking"]]);
  });

  test("still collapses a parent-station group on its own", () => {
    const groups = grouping(
      mapOf({ platform1: [10, null, 42], platform2: [11, null, 42] }),
    );
    assert.deepEqual(groups, [["platform1", "platform2"]]);
  });

  // Union, not precedence. Keying on the merge group alone would have split these two apart again,
  // since only one of them carries it.
  test("a merge group never splits what a parent group joined", () => {
    const groups = grouping(
      mapOf({ a: [10, null, 42], b: [11, 99, 42], c: [99, 99, 77] }),
    );
    assert.deepEqual(groups, [["a", "b", "c"]], "all three are one variant");
  });

  // A merge group's value is a global pattern id, so the ones spanning several route_ids are one
  // service split across contracts (routes 903, 679, 742) — which is exactly what should collapse.
  test("903: merges a service split across route_ids", () => {
    const split = new Map([
      [
        "a",
        meta({
          routeId: "17-903",
          pattern: 316,
          mergeGroup: 316,
          parentGroup: 1,
        }),
      ],
      [
        "b",
        meta({
          routeId: "35-903",
          pattern: 320,
          mergeGroup: 316,
          parentGroup: 2,
        }),
      ],
    ]);
    assert.deepEqual(grouping(split), [["a", "b"]]);
  });

  test("a shape with no usable pattern gets no key", () => {
    const map = mapOf({ nameless: [-1, null, null] });
    assert.equal(variantKeys(map).get("nameless"), undefined);
    assert.equal(variantKeyOf("nameless", map), null);
  });

  test("chains a merge group through more than two patterns", () => {
    const groups = grouping(
      mapOf({ a: [1, 3, 10], b: [2, 3, 11], c: [3, 3, 12] }),
    );
    assert.deepEqual(groups, [["a", "b", "c"]]);
  });

  test("memoises on the map it was given", () => {
    const map = mapOf({ a: [1, null, 1] });
    assert.equal(variantKeys(map), variantKeys(map));
  });
});

describe("mergeGroupShapeIds", () => {
  test("fans a selection out to every shape in the merged variant", () => {
    const map = mapOf({
      express: [1828, 1837, 3086],
      allStops: [1837, 1837, 3091],
      reissue: [1837, 1837, 3091],
      other: [1832, null, 3088],
    });
    assert.deepEqual(mergeGroupShapeIds("express", map).sort(), [
      "allStops",
      "express",
      "reissue",
    ]);
    assert.deepEqual(mergeGroupShapeIds("other", map), ["other"]);
  });

  test("falls back to the shape alone when it has no pattern", () => {
    assert.deepEqual(
      mergeGroupShapeIds("nameless", mapOf({ nameless: [-1, null, null] })),
      ["nameless"],
    );
  });

  test("returns nothing for no shape", () => {
    assert.deepEqual(mergeGroupShapeIds(null, mapOf({})), []);
  });
});

// Which selections stand for a whole merged variant. Route 59's express and all-stops mains are ONE row
// in the filter list, so picking that row has to bring every line it stands for. A VEHICLE is on one
// shape and brings only that one.
describe("fansOutToVariant", () => {
  const trip = { trip_id: "t" };
  const vehicle = { vehicle: { id: "2119" } };
  const departure = { tripId: "t" };

  test("a route/variant row fans out", () => {
    assert.equal(fansOutToVariant({ trip }), true);
  });

  test("a selected vehicle keeps to the one shape it is on", () => {
    assert.equal(fansOutToVariant({ vehicle }), false);
  });

  // The tram-run matcher injects the scheduled trip it matched onto a vehicle selection, so a vehicle
  // can acquire a trip after the fact — it is still a vehicle, and still one shape.
  test("a vehicle that has gained a trip still keeps to its shape", () => {
    assert.equal(fansOutToVariant({ trip, vehicle }), false);
  });

  test("a clicked departure keeps to its own service", () => {
    assert.equal(fansOutToVariant({ departure }), false);
    assert.equal(fansOutToVariant({ trip, departure }), false);
    assert.equal(fansOutToVariant({ vehicle, departure }), false);
  });

  test("a stop-only selection has no variant to fan out to", () => {
    assert.equal(fansOutToVariant({}), false);
  });
});

// The representative score decides which shape speaks for a route — the selected-route highlight, the
// stop layer and the TramTracker matcher all ask it, so they cannot disagree. Its whole job is to keep
// a per-feed judgement (kind, trips) from being compared across feeds.
describe("routeRepScore", () => {
  const live = (kind: ShapeKind, trips: number) => ({ kind, trips });
  const archived = (kind: ShapeKind, trips: number) => ({
    kind,
    trips,
    archived: { geom: 1 },
  });

  test("prefers a main shape over a busier alternative in the same feed", () => {
    assert.ok(
      routeRepScore(live(ShapeKind.Default, 10)) > routeRepScore(live(ShapeKind.Alternative, 900)),
    );
  });

  test("prefers the busier of two shapes of the same kind", () => {
    assert.ok(
      routeRepScore(live(ShapeKind.Alternative, 90)) > routeRepScore(live(ShapeKind.Alternative, 10)),
    );
  });

  // Route 82: main in the March 2025 feed with far more trips than the current run, yet it no longer
  // serves a stop the route has since gained. 17 routes were being represented this way.
  test("82: a current shape outranks an archived one that was main in its own feed", () => {
    assert.ok(
      routeRepScore(live(ShapeKind.Alternative, 1)) > routeRepScore(archived(ShapeKind.Default, 642)),
    );
  });

  test("archived shapes are still ranked against each other", () => {
    assert.ok(
      routeRepScore(archived(ShapeKind.Default, 5)) >
        routeRepScore(archived(ShapeKind.Alternative, 500)),
    );
  });

  // The separation has to hold whatever the trip counts are, because they come from different weeks and
  // nothing bounds them. 284 routes have no current shape at all and are represented by an archived one
  // regardless of its score — the callers take the best they see, not the best above some floor.
  test("no trip count lets an archived shape outrank a current one", () => {
    assert.ok(
      routeRepScore(live(ShapeKind.Alternative, 0)) > routeRepScore(archived(ShapeKind.Default, 1e8)),
    );
  });
});

// A variant's group is mostly the same path reissued under a new shape_id each service period; the map
// draws them on top of each other. See drawnShapeIds.
describe("drawnShapeIds", () => {
  const meta = new Map<string, { geom?: number }>([
    ["3-96-vpt-5.3.H", { geom: 777 }],
    ["3-96-vpt-8.3.H", { geom: 777 }],
    ["3-96-vpt-9.3.H", { geom: 777 }],
    ["3-59-express", { geom: 12 }],
    ["3-59-all-stops", { geom: 13 }],
    ["no-geometry", {}],
  ]);

  test("route 96: six reissues of one path collapse to one id", () => {
    assert.deepEqual(
      drawnShapeIds(
        ["3-96-vpt-5.3.H", "3-96-vpt-8.3.H", "3-96-vpt-9.3.H"],
        meta,
        "3-96-vpt-8.3.H",
      ),
      ["3-96-vpt-8.3.H"],
    );
  });

  test("the selection's own shape represents its line", () => {
    assert.deepEqual(
      drawnShapeIds(
        ["3-96-vpt-5.3.H", "3-96-vpt-9.3.H"],
        meta,
        "3-96-vpt-9.3.H",
      ),
      ["3-96-vpt-9.3.H"],
    );
  });

  // Route 59's express beside its all-stops twin: one variant, two paths, two lines drawn.
  test("a real merge keeps one id per path", () => {
    assert.deepEqual(
      drawnShapeIds(["3-59-express", "3-59-all-stops"], meta, null).sort(),
      ["3-59-all-stops", "3-59-express"],
    );
  });

  test("a shape with no geometry id stands alone", () => {
    assert.deepEqual(drawnShapeIds(["no-geometry", "3-96-vpt-5.3.H"], meta), [
      "no-geometry",
      "3-96-vpt-5.3.H",
    ]);
  });

  test("no shapes, nothing drawn", () => {
    assert.deepEqual(drawnShapeIds([], meta, null), []);
  });

  // PLAIN IS THE DEFAULT. A suffix asserts a service exists — "86a" on a route with no 86a is a
  // worse answer than a less specific "86" — so it is only earned by an explicit `isMain: false`.
  describe("variantSuffix", () => {
    const tram = RouteType.Tram;

    test("suffixes nothing on the main path", () => {
      assert.equal(variantSuffix(ShapeKind.Default, tram, true), "");
      assert.equal(variantSuffix(ShapeKind.Alternative, tram, true), "");
    });

    test("suffixes nothing when nothing has judged the shape", () => {
      // The route-86 case: four reissues of one path, is_main set on one of them. Before this, every
      // shape that had not won the tiebreak read as an alternative that does not exist.
      assert.equal(variantSuffix(ShapeKind.Default, tram, undefined), "");
      assert.equal(variantSuffix(ShapeKind.Alternative, tram, undefined), "");
      assert.equal(variantSuffix(undefined, tram, undefined), "");
    });

    test("suffixes when the shape is KNOWN not to be the main path", () => {
      // An archived variant is handed false on purpose, so a dropped path cannot present itself as
      // the route that replaced it — see classifyDropped.
      assert.equal(variantSuffix(ShapeKind.Alternative, tram, false), "a");
      assert.equal(variantSuffix(ShapeKind.Depot, tram, false), "d");
      assert.equal(variantSuffix(ShapeKind.Default, tram, false), "a");
    });

    test("never suffixes anything that is not a tram", () => {
      for (const type of [RouteType.Bus, RouteType.UrbanRail, RouteType.Rail])
        assert.equal(variantSuffix(ShapeKind.Alternative, type, false), "");
    });
  });

  // ONE ANSWER for the filter rows, the stop board, the services board and the panel header. The set
  // is derived from `shapeDetails`, which is lazily filled, so membership alone cannot tell "judged
  // and not main" from "never fetched" — and only the first may earn a suffix.
  describe("isMainShape", () => {
    const details = new Map<string, unknown>([
      ["3-86-vpt-6.1.H", {}],
      ["3-86-vpt-8.3.H", {}],
      ["3-86-vpt-5.6.H", {}],
    ]);
    const main = new Set(["3-86-vpt-6.1.H", "3-86-vpt-8.3.H"]);

    test("says nothing about a shape nothing has looked at", () => {
      // The stop-board case: it fetches no shapes, so every row used to read as an alternative.
      assert.equal(isMainShape("3-86-vpt-7.1.H", details, main), undefined);
      assert.equal(isMainShape("3-86-vpt-6.1.H", new Map(), main), undefined);
      assert.equal(isMainShape("3-86-vpt-6.1.H", null, main), undefined);
    });

    test("says nothing when there is no shape at all", () => {
      assert.equal(isMainShape(null, details, main), undefined);
      assert.equal(isMainShape(undefined, details, main), undefined);
      assert.equal(isMainShape([], details, main), undefined);
    });

    test("judges a shape it has looked at", () => {
      assert.equal(isMainShape("3-86-vpt-6.1.H", details, main), true);
      assert.equal(isMainShape("3-86-vpt-5.6.H", details, main), false);
    });

    test("treats a variant's reissues as one service", () => {
      // PTV reissues a path per service period; the filters pass the whole group. Any member being
      // main makes the variant main, so a row cannot disagree with the board beside it.
      assert.equal(
        isMainShape(["3-86-vpt-5.6.H", "3-86-vpt-6.1.H"], details, main),
        true,
      );
      assert.equal(isMainShape(["3-86-vpt-5.6.H"], details, main), false);
    });

    test("ignores members nothing has looked at", () => {
      // An unfetched sibling must not drag a judged group to false.
      assert.equal(
        isMainShape(["3-86-vpt-7.1.H", "3-86-vpt-6.1.H"], details, main),
        true,
      );
    });
  });
});
