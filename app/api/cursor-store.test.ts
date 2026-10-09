import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createCursorStore } from "./cursor-store";

// The cursor is the whole protocol: a client sends back the instant it was told its copy was current,
// and the server answers from that alone. Every property below is one the wire format depends on —
// a cursor that moves when nothing changed means needless full re-sends, and one that DOESN'T move
// when something did means a client holding stale data forever.
describe("createCursorStore", () => {
  test("holds the cursor still when the answer is unchanged", () => {
    const store = createCursorStore<string[]>();
    const first = store.record("alerts", ["a", "b"], 1_000);
    const again = store.record("alerts", ["a", "b"], 2_000);
    assert.equal(again.changedAt, first.changedAt);
    // Re-recording is still a record: a TTL is measured against this, not against changedAt.
    assert.equal(store.recordedAt("alerts"), 2_000);
  });

  test("moves the cursor when the answer changes", () => {
    const store = createCursorStore<string[]>();
    store.record("alerts", ["a"], 1_000);
    const moved = store.record("alerts", ["a", "b"], 2_000);
    assert.equal(moved.changedAt, 2_000);
  });

  test("resolves a cursor naming the current state", () => {
    const store = createCursorStore<string[]>();
    const built = store.record("routes", ["1"], 1_000);
    assert.deepEqual(store.stateAt("routes", built.changedAt)?.data, ["1"]);
  });

  test("resolves a cursor naming a past state", () => {
    const store = createCursorStore<string[]>();
    const old = store.record("routes", ["1"], 1_000);
    store.record("routes", ["1", "2"], 2_000);
    store.record("routes", ["1", "2", "3"], 3_000);
    assert.deepEqual(store.stateAt("routes", old.changedAt)?.data, ["1"]);
  });

  test("gives up on a cursor past the history window", () => {
    const store = createCursorStore<number[]>({ history: 2 });
    const old = store.record("k", [0], 1_000);
    for (let step = 1; step <= 5; step++) store.record("k", [step], 1_000 + step);
    // Undefined is the instruction to send the whole thing — see stateAt.
    assert.equal(store.stateAt("k", old.changedAt), undefined);
  });

  test("gives up on a cursor it has never seen", () => {
    const store = createCursorStore<number[]>();
    store.record("k", [1], 1_000);
    // A cursor from a previous process, or an invented one.
    assert.equal(store.stateAt("k", 999), undefined);
    assert.equal(store.stateAt("never-recorded", 1_000), undefined);
  });

  test("keeps history per key rather than globally", () => {
    const store = createCursorStore<string>({ history: 1 });
    const tram = store.record("feed:0", "trams", 1_000);
    // Churn on a DIFFERENT key must not push this one's history out.
    store.record("feed:3", "buses-a", 2_000);
    store.record("feed:3", "buses-b", 3_000);
    store.record("feed:0", "trams-2", 4_000);
    assert.equal(store.stateAt("feed:0", tram.changedAt)?.data, "trams");
  });

  test("evicts the least recently recorded key past maxKeys", () => {
    const store = createCursorStore<string>({ maxKeys: 2 });
    store.record("a", "1", 1_000);
    store.record("b", "1", 2_000);
    store.record("c", "1", 3_000);
    assert.deepEqual(store.keys(), ["b", "c"]);
    assert.equal(store.current("a"), undefined);
  });

  test("counts re-recording a key as recent for eviction", () => {
    const store = createCursorStore<string>({ maxKeys: 2 });
    store.record("a", "1", 1_000);
    store.record("b", "1", 2_000);
    // Touching "a" must save it: a key being re-recorded is a key in use, whether or not its answer
    // changed. Without the re-insert in record(), an unchanging key would be evicted first.
    store.record("a", "1", 3_000);
    store.record("c", "1", 4_000);
    assert.deepEqual(store.keys(), ["a", "c"]);
  });

  test("forgets a key outright", () => {
    const store = createCursorStore<string>();
    const built = store.record("route:3-123", "x", 1_000);
    store.forget("route:3-123");
    assert.equal(store.current("route:3-123"), undefined);
    assert.equal(store.stateAt("route:3-123", built.changedAt), undefined);
  });

  test("tells key order apart from value order", () => {
    // The hash is over JSON, so these are genuinely different answers — the caller sorts before
    // recording where order is not meaningful (see buildRoutes).
    const store = createCursorStore<string[]>();
    store.record("k", ["a", "b"], 1_000);
    const reordered = store.record("k", ["b", "a"], 2_000);
    assert.equal(reordered.changedAt, 2_000);
  });
});
