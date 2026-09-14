import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  addPolyline,
  createArcStore,
  resolvePolyline,
  storedPoints,
} from "./arcs";

// Route geometry is stored as references to shared runs of coordinates, so the same track is held once
// however many routes drive over it and however many weekly feeds re-cut it. The property that has to
// hold above all others: whatever goes in comes back out unchanged, no matter what was stored before it.
describe("arc store", () => {
  /** [lat, lon, …] from a compact "x,y x,y" spec, so the cases below read as shapes. */
  const line = (spec: string): number[] =>
    spec
      .trim()
      .split(/\s+/)
      .flatMap((pair) => pair.split(",").map(Number));

  test("a lone polyline is stored whole and comes back unchanged", () => {
    const store = createArcStore();
    const swanston = line("0,0 0,1 0,2 0,3");
    const ids = addPolyline(store, swanston);
    assert.equal(ids.length, 1);
    assert.deepEqual(resolvePolyline(store, ids), swanston);
    assert.equal(storedPoints(store), 4);
  });

  test("a second route down the same street adds no points", () => {
    const store = createArcStore();
    const first = addPolyline(store, line("0,0 0,1 0,2"));
    const before = storedPoints(store);
    const second = addPolyline(store, line("0,0 0,1 0,2"));
    assert.equal(storedPoints(store), before, "stored nothing new");
    assert.deepEqual(second, first, "and reuses the same arc");
  });

  test("the same street in the opposite direction reuses the arc reversed", () => {
    const store = createArcStore();
    addPolyline(store, line("0,0 0,1 0,2"));
    const before = storedPoints(store);
    const back = addPolyline(store, line("0,2 0,1 0,0"));
    assert.equal(storedPoints(store), before);
    assert.deepEqual(back, [-1]);
    assert.deepEqual(resolvePolyline(store, back), line("0,2 0,1 0,0"));
  });

  // Arcs meet end-to-end, so an arc boundary costs one duplicated point — the join belongs to both
  // sides. That is the whole overhead of the scheme, and the cases below count it explicitly rather
  // than pretending sharing is free.
  //
  // Swanston Street: several routes share the middle and peel off at each end.
  test("a shared middle is stored once, the tails and joins separately", () => {
    const store = createArcStore();
    const shared = line("0,10 0,11 0,12");
    addPolyline(store, [...line("0,8 0,9"), ...shared]);
    const before = storedPoints(store);
    const other = addPolyline(store, [...shared, ...line("0,13 0,14")]);
    assert.deepEqual(resolvePolyline(store, other), [
      ...shared,
      ...line("0,13 0,14"),
    ]);
    // The new tail is two points; the other two are joins — one where the first line was split to free
    // the shared middle, one where the new tail meets it. The shared middle itself is not copied.
    assert.equal(storedPoints(store) - before, 4);
  });

  // The weekly re-cut: next week's zip publishes a truncation of a corridor under a fresh shape_id.
  test("a truncation of a stored line copies no track", () => {
    const store = createArcStore();
    addPolyline(store, line("0,0 0,1 0,2 0,3 0,4"));
    const before = storedPoints(store);
    const shortened = addPolyline(store, line("0,1 0,2 0,3"));
    // Two cuts to free the middle, so two join points — and not one coordinate of track copied.
    assert.equal(storedPoints(store) - before, 2);
    assert.deepEqual(resolvePolyline(store, shortened), line("0,1 0,2 0,3"));
  });

  test("an extension stores only the track that is actually new", () => {
    const store = createArcStore();
    addPolyline(store, line("0,0 0,1 0,2"));
    const before = storedPoints(store);
    const extended = addPolyline(store, line("0,0 0,1 0,2 0,3 0,4"));
    // Two genuinely new points, plus the join where the extension meets what was already held.
    assert.equal(storedPoints(store) - before, 3);
    assert.deepEqual(
      resolvePolyline(store, extended),
      line("0,0 0,1 0,2 0,3 0,4"),
    );
  });

  // A split has to leave the ids already handed out working, or last week's shapes break when this
  // week's arrives. They are forwarded rather than rewritten.
  test("ids issued before a split still resolve afterwards", () => {
    const store = createArcStore();
    const original = addPolyline(store, line("0,0 0,1 0,2 0,3"));
    addPolyline(store, line("0,1 0,2 5,5")); // diverges mid-arc, forcing two splits
    assert.deepEqual(resolvePolyline(store, original), line("0,0 0,1 0,2 0,3"));
  });

  test("a branch splits the trunk at the junction", () => {
    const store = createArcStore();
    const trunk = addPolyline(store, line("0,0 0,1 0,2 0,3"));
    const branch = addPolyline(store, line("0,1 1,1 2,1"));
    assert.deepEqual(resolvePolyline(store, trunk), line("0,0 0,1 0,2 0,3"));
    assert.deepEqual(resolvePolyline(store, branch), line("0,1 1,1 2,1"));
    // The trunk is untouched — the branch leaves it at a point, so there is nothing to cut. The branch
    // costs its own two points plus the junction it starts from.
    assert.equal(storedPoints(store), 7);
  });

  test("a line crossing another at a point keeps both intact", () => {
    const store = createArcStore();
    const across = addPolyline(store, line("0,0 0,1 0,2"));
    const down = addPolyline(store, line("-1,1 0,1 1,1"));
    assert.deepEqual(resolvePolyline(store, across), line("0,0 0,1 0,2"));
    assert.deepEqual(resolvePolyline(store, down), line("-1,1 0,1 1,1"));
  });

  test("a line that revisits a point resolves unchanged", () => {
    const store = createArcStore();
    const loop = line("0,0 0,1 1,1 1,0 0,0");
    const ids = addPolyline(store, loop);
    assert.deepEqual(resolvePolyline(store, ids), loop);
  });

  test("a doubling-back line resolves unchanged", () => {
    const store = createArcStore();
    const there = line("0,0 0,1 0,2 0,1 0,0");
    const ids = addPolyline(store, there);
    assert.deepEqual(resolvePolyline(store, ids), there);
  });

  test("two points are a line; one point is not", () => {
    const store = createArcStore();
    assert.deepEqual(addPolyline(store, line("0,0")), []);
    const pair = addPolyline(store, line("0,0 0,1"));
    assert.deepEqual(resolvePolyline(store, pair), line("0,0 0,1"));
  });

  // The guarantee the ingest rests on: any order, any overlap, everything still round-trips.
  test("every polyline round-trips whatever else is in the store", () => {
    const specs = [
      "0,0 0,1 0,2 0,3 0,4",
      "0,2 0,3 0,4 0,5",
      "0,4 0,3 0,2 0,1",
      "0,1 1,1 2,1 2,2",
      "2,2 2,1 1,1 0,1 0,0",
      "0,0 0,1 0,2 1,2 2,2",
      "5,5 5,6 5,7",
      "0,3 0,4 5,5 5,6",
    ];
    const store = createArcStore();
    const stored = specs.map(
      (spec) => [spec, addPolyline(store, line(spec))] as const,
    );
    // Resolved AFTER every later insertion has had its chance to split things underneath them.
    for (const [spec, ids] of stored)
      assert.deepEqual(resolvePolyline(store, ids), line(spec), spec);
  });

  test("re-adding an identical corpus stores nothing new", () => {
    const specs = [
      "0,0 0,1 0,2 0,3",
      "0,1 1,1 2,1",
      "0,2 0,3 0,4",
      "2,1 2,2 2,3",
    ];
    const store = createArcStore();
    for (const spec of specs) addPolyline(store, line(spec));
    const before = storedPoints(store);
    for (const spec of specs) {
      const ids = addPolyline(store, line(spec));
      assert.deepEqual(resolvePolyline(store, ids), line(spec));
    }
    assert.equal(
      storedPoints(store),
      before,
      "a re-ingest of the same feed is free",
    );
  });
});
