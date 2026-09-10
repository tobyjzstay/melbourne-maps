import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  listFloor,
  MAX_LIST_ROWS,
  PANE_FLOOR_MOBILE,
} from "./useResizableSecondary";

// A tiny window stub, because listFloor's answer comes from a media query and the point of the test is
// the branch a headless run can't otherwise reach. useLayoutMode keeps ONE MediaQueryList per query for
// the whole app and updates its cached value from the `change` event, so the stub has to hand back the
// listener for the test to flip it — re-stubbing matchMedia later would be ignored, the query having
// already been created and cached.
let coarse = false;
const listeners = new Set<(event: { matches: boolean }) => void>();
(globalThis as { window?: unknown }).window = {
  matchMedia: (media: string) => ({
    media,
    // COMPACT is "(min-width: 840px) and (pointer: fine)" — true for a mouse in a wide window.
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

// A plain import is safe even though it is hoisted above the stub: neither this module nor useLayoutMode
// touches `window` at import time — the query is created on first use — and the stub above is assigned
// before any test body runs.

describe("listFloor", () => {
  test("counts the row height a MOUSE actually renders", () => {
    setCoarse(false);
    assert.equal(listFloor(), 120); // 5 rows x 24px
  });

  test("counts the row height a FINGER actually renders", () => {
    setCoarse(true);
    assert.equal(listFloor(), 160); // 5 rows x 32px
  });

  // The bug this replaced: the floor was the constant 120 whatever was pointing at the screen, so a
  // touch tablet — which renders 32px rows in the same side panel a mouse gets 24px rows in — kept
  // 3.75 rows of list where it promised five.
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
    // The sheet only exists below md, where nothing is compact, so its 5-row allowance is a constant.
    setCoarse(false);
    assert.equal(PANE_FLOOR_MOBILE, 160);
    setCoarse(true);
    assert.equal(PANE_FLOOR_MOBILE, 160);
  });
});
