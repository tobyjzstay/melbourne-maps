import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { processShared } from "./process-shared";

// Each test uses its own namespace: the store lives on globalThis for the life of the process, which is
// the point of it, so names would otherwise carry over between tests.

describe("processShared", () => {
  test("returns the same object to every caller", () => {
    const first = processShared("test:identity", "tracks", () => new Map());
    const second = processShared("test:identity", "tracks", () => new Map());
    assert.equal(first, second);
  });

  test("runs init only for the first caller", () => {
    let calls = 0;
    const init = () => {
      calls++;
      return { count: 0 };
    };
    processShared("test:init", "state", init);
    processShared("test:init", "state", init);
    assert.equal(calls, 1);
  });

  test("shares writes made through one caller with the others", () => {
    const writer = processShared("test:writes", "cycle", () => ({
      lastSweep: null as string | null,
    }));
    writer.lastSweep = "swept";
    const reader = processShared("test:writes", "cycle", () => ({
      lastSweep: null as string | null,
    }));
    assert.equal(reader.lastSweep, "swept");
  });

  test("keeps the same name in different namespaces apart", () => {
    const current = processShared("test:v2", "cache", () => ({ version: 2 }));
    const old = processShared("test:v1", "cache", () => ({ version: 1 }));
    assert.notEqual(current, old);
    assert.equal(current.version, 2);
    assert.equal(old.version, 1);
  });

  test("keeps a falsy stored value instead of re-running init", () => {
    let calls = 0;
    processShared("test:falsy", "count", () => {
      calls++;
      return 0;
    });
    const again = processShared("test:falsy", "count", () => {
      calls++;
      return 99;
    });
    assert.equal(again, 0);
    assert.equal(calls, 1);
  });
});
