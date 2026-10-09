import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { transit_realtime } from "gtfs-realtime-bindings";
import { parseIncrementality } from "./incrementality";

const { Incrementality } = transit_realtime.FeedHeader;

// The enum is GTFS-R's, and it is NUMERIC — 0 or 1 in the JSON body and in the query string alike.
// Every bug this guards against is the same one: something comparing it against a string, which is
// always false and silently turns every response into a full one.
describe("incrementality", () => {
  test("keeps the feed's own values", () => {
    assert.equal(Incrementality.FULL_DATASET, 0);
    assert.equal(Incrementality.DIFFERENTIAL, 1);
  });

  test("reads the enum's value off a query string", () => {
    assert.equal(parseIncrementality("1"), Incrementality.DIFFERENTIAL);
    assert.equal(parseIncrementality("0"), Incrementality.FULL_DATASET);
  });

  test("falls back to FULL_DATASET for anything else", () => {
    // Full is the answer that is always SAFE: a client that gets the whole thing when it asked for a
    // patch has wasted bandwidth; the reverse leaves it patching something it does not hold.
    //
    // The names are in here deliberately. `?incrementality=DIFFERENTIAL` was the spelling for one
    // revision, so a stale client could still send it — and it must read as "full", not as a number
    // (Number("DIFFERENTIAL") is NaN, which is the behaviour being pinned).
    for (const raw of [null, undefined, "", "diff", "full", "DIFFERENTIAL", "2", "-1"])
      assert.equal(
        parseIncrementality(raw),
        Incrementality.FULL_DATASET,
        String(raw),
      );
  });

  test("round-trips through the query string a client builds", () => {
    // The client interpolates the enum directly: `?incrementality=${Incrementality.DIFFERENTIAL}`.
    for (const value of [Incrementality.FULL_DATASET, Incrementality.DIFFERENTIAL])
      assert.equal(parseIncrementality(`${value}`), value);
  });

  test("survives JSON, which is how it reaches the client", () => {
    const wire = JSON.parse(
      JSON.stringify({ incrementality: Incrementality.DIFFERENTIAL }),
    );
    assert.equal(wire.incrementality, 1);
    // The thing adopting the feed's own type exists to prevent.
    assert.notEqual(wire.incrementality as unknown, "diff");
  });
});
