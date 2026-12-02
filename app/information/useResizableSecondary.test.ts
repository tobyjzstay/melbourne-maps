import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  listFloor,
  MAX_LIST_ROWS,
  PANE_FLOOR_MOBILE,
} from "./useResizableSecondary";

// listFloor reads a media query. useLayoutMode caches one MediaQueryList per query and updates from its
// `change` event, so the stub hands back the listener to flip it; re-stubbing matchMedia later is
// ignored.
let coarse = false;
const listeners = new Set<(event: { matches: boolean }) => void>();
(globalThis as { window?: unknown }).window = {
  matchMedia: (media: string) => ({
    media,
    // COMPACT is "(min-width: 840px) and (pointer: fine)": true for a mouse in a wide window.
    get matches() {
      return !coarse;
    },
    addEventListener: (
      _type: string,
      fn: (event: { matches: boolean }) => void,
    ) => listeners.add(fn),
    removeEventListener: (
      _type: string,
      fn: (event: { matches: boolean }) => void,
    ) => listeners.delete(fn),
  }),
};
const setCoarse = (value: boolean) => {
  coarse = value;
  for (const fn of listeners) fn({ matches: !coarse });
};

// The import is hoisted above the stub, which is safe: neither module touches `window` at import time.

describe("listFloor", () => {
  test("counts the row height a MOUSE actually renders", () => {
    setCoarse(false);
    assert.equal(listFloor(), 120); // 5 rows x 24px
  });

  test("counts the row height a FINGER actually renders", () => {
    setCoarse(true);
    assert.equal(listFloor(), 160); // 5 rows x 32px
  });

  // Regression: the floor was a constant 120, so a touch tablet (32px rows in the side panel) kept 3.75
  // rows.
  test("keeps MAX_LIST_ROWS whole rows either way, never a fraction", () => {
    for (const [pointerIsCoarse, rowHeight] of [
      [false, 24],
      [true, 32],
    ] as const) {
      setCoarse(pointerIsCoarse);
      assert.equal(listFloor() / rowHeight, MAX_LIST_ROWS);
    }
  });

  test("the mobile sheet's own allowance is unaffected by the pointer", () => {
    // The sheet only exists below md, where nothing is compact.
    setCoarse(false);
    assert.equal(PANE_FLOOR_MOBILE, 160);
    setCoarse(true);
    assert.equal(PANE_FLOOR_MOBILE, 160);
  });
});
