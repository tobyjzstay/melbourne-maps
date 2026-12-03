import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cache } from "./shared-cache";
import { putBounded } from "./bounded-cache";

describe("putBounded", () => {
  test("drops the family's oldest entry past the cap", () => {
    for (const key of ["a", "b", "c"])
      putBounded("test:cap", `cap:${key}`, key, 60_000, 2);
    assert.equal(cache.get("cap:a"), null);
    assert.equal(cache.get("cap:b"), "b");
    assert.equal(cache.get("cap:c"), "c");
  });

  test("counts a re-put key once, as the newest", () => {
    putBounded("test:reput", "reput:a", 1, 60_000, 2);
    putBounded("test:reput", "reput:b", 2, 60_000, 2);
    putBounded("test:reput", "reput:a", 3, 60_000, 2);
    putBounded("test:reput", "reput:c", 4, 60_000, 2);
    assert.equal(cache.get("reput:b"), null);
    assert.equal(cache.get("reput:a"), 3);
    assert.equal(cache.get("reput:c"), 4);
  });

  test("leaves other families alone", () => {
    putBounded("test:one", "one:a", "a", 60_000, 1);
    putBounded("test:two", "two:a", "a", 60_000, 1);
    putBounded("test:two", "two:b", "b", 60_000, 1);
    assert.equal(cache.get("one:a"), "a");
    cache.clear();
  });
});
