import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { ScanRun } from "@/scripts/scan-tram-fleet";
import { mergePlans, sameRun } from "./history-sweep";

const T = (minutes: number) =>
  Date.parse("2026-09-10T08:00:00Z") + minutes * 60_000;

const run = (over: Partial<ScanRun> = {}): ScanRun =>
  ({
    vehicleNo: 2116,
    routeNo: "58",
    headBoardRouteNo: "58",
    up: true,
    atLayover: false,
    available: true,
    hasDisruption: false,
    hasSpecialEvent: false,
    stops: [],
    ...over,
  }) as ScanRun;

describe("sameRun", () => {
  test("a tram carrying on is the same run", () => {
    assert.equal(sameRun(run(), run()), true);
  });

  // The case it exists for: a plan spanning a turnaround anchors the stop-pattern match on where the
  // PREVIOUS run began, and the tram gets a trip from an hour ago.
  test("a turnaround is not", () => {
    assert.equal(sameRun(run(), run({ up: false })), false);
  });

  test("a change of service is not, even on the same route number", () => {
    assert.equal(sameRun(run(), run({ headBoardRouteNo: "58a" })), false);
    assert.equal(sameRun(run({ routeNo: "16" }), run()), false);
  });

  test("a missing frame is not a run", () => {
    assert.equal(sameRun(undefined, run()), false);
    assert.equal(sameRun(run(), undefined), false);
  });
});

describe("mergePlans", () => {
  const current = [
    { stopNo: 30, eta: T(5) },
    { stopNo: 40, eta: T(9) },
  ];

  test("puts the stops the tram has passed in front of the ones ahead", () => {
    const merged = mergePlans([{ stopNo: 20, eta: T(1) }], current);
    assert.deepEqual(
      merged.map((stop) => stop.stopNo),
      [20, 30, 40],
    );
  });

  // Without a stop behind it, the tram sits at the very start of its own plan and there is no leg to
  // interpolate along — which is the whole reason an earlier frame is read at all.
  test("an empty prior leaves the plan exactly as it came", () => {
    assert.deepEqual(mergePlans([], current), current);
  });

  test("the current frame is the fresher word on a stop both describe", () => {
    const merged = mergePlans(
      [{ stopNo: 30, eta: T(4) }],
      [{ stopNo: 30, eta: T(6) }],
    );
    assert.deepEqual(merged, [{ stopNo: 30, eta: T(6) }]);
  });

  // A prior entry at or beyond the current plan's first stop is one the current frame had the chance to
  // restate and didn't: the tram is no longer going there, or it belongs to the next run. Keeping it
  // would put a stop AHEAD of the tram into the stretch the leg is measured over.
  test("drops a prior stop the current frame has dropped", () => {
    const merged = mergePlans(
      [
        { stopNo: 20, eta: T(1) },
        { stopNo: 99, eta: T(7) },
      ],
      current,
    );
    assert.deepEqual(
      merged.map((stop) => stop.stopNo),
      [20, 30, 40],
    );
  });

  test("comes back in time order whatever order it went in", () => {
    const merged = mergePlans(
      [
        { stopNo: 10, eta: T(2) },
        { stopNo: 5, eta: T(0) },
      ],
      [{ stopNo: 40, eta: T(9) }],
    );
    assert.deepEqual(
      merged.map((stop) => stop.eta),
      [T(0), T(2), T(9)],
    );
  });
});
