import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { lruGet, lruSet } from "./lru";

describe("lruSet", () => {
  test("drops the least recently used key past the cap", () => {
    const map = new Map<string, number>();
    lruSet(map, "a", 1, 2);
    lruSet(map, "b", 2, 2);
    lruGet(map, "a");
    lruSet(map, "c", 3, 2);
    assert.deepEqual([...map.keys()], ["a", "c"]);
  });
});

describe("lruGet", () => {
  test("counts a stored null as a hit", () => {
    const map = new Map<string, number | null>([["missing-trip", null]]);
    assert.equal(lruGet(map, "missing-trip"), null);
    assert.equal(lruGet(map, "other"), undefined);
  });
});
