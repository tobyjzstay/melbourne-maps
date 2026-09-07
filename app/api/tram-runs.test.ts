import assert from "node:assert/strict";
import test from "node:test";
import { splitRecordedRuns } from "./tram-runs";
import type { HistoryStop } from "./tram-history";

// The splitter is the whole basis of reading a day back out of the archive: get the boundaries wrong and
// every run downstream is a fragment or a merge, and neither can be matched or tagged. Positions are
// injected, so these cases are the rule itself rather than any particular route's stop list.

const positions = (order: string[]) => {
  const map = new Map(order.map((stopId, index) => [stopId, index]));
  return () => (stopId: string) => map.get(stopId) ?? null;
};
/** Stops as the archive hands them over: receipt order, one prediction each. */
const heard = (
  stops: { stopId: string; minute: number; routeNo?: string }[],
): HistoryStop[] =>
  stops.map((stop, index) => ({
    stopId: stop.stopId,
    at: Date.UTC(2026, 8, 4, 10, stop.minute),
    heardAt: Date.UTC(2026, 8, 4, 10, 0) + index * 1000,
    routeNo: stop.routeNo ?? "58",
    source: "plan" as const,
    headboard: stop.routeNo ?? "58",
    headsign: "",
    up: null,
  }));

const AXIS = ["a", "b", "c", "d", "e", "f"];

test("splitRecordedRuns keeps a run climbing the positions whole", () => {
  const runs = splitRecordedRuns(
    heard([
      { stopId: "a", minute: 1 },
      { stopId: "b", minute: 3 },
      { stopId: "c", minute: 5 },
      { stopId: "d", minute: 7 },
    ]),
    positions(AXIS),
  );
  assert.equal(runs.length, 1);
  assert.equal(runs[0].stops.length, 4);
  assert.equal(runs[0].from, Date.UTC(2026, 8, 4, 10, 1));
  assert.equal(runs[0].to, Date.UTC(2026, 8, 4, 10, 7));
});

test("splitRecordedRuns keeps a run descending the positions whole", () => {
  // The inbound case: positions come from the outbound pattern, so this run walks them backwards. The
  // earlier rule read every step as a reversal and returned one run per stop.
  const runs = splitRecordedRuns(
    heard([
      { stopId: "e", minute: 1 },
      { stopId: "d", minute: 3 },
      { stopId: "c", minute: 5 },
      { stopId: "b", minute: 7 },
    ]),
    positions(AXIS),
  );
  assert.equal(runs.length, 1);
  assert.equal(runs[0].stops.length, 4);
});

test("splitRecordedRuns ignores one stop out of place", () => {
  // Two adjacent stops inverted — a transposed TramTracker pair, or one place under two records. The run
  // carries on, so nothing is split.
  const runs = splitRecordedRuns(
    heard([
      { stopId: "a", minute: 1 },
      { stopId: "c", minute: 3 },
      { stopId: "b", minute: 4 },
      { stopId: "d", minute: 6 },
      { stopId: "e", minute: 8 },
    ]),
    positions(AXIS),
  );
  assert.equal(runs.length, 1);
  assert.equal(runs[0].stops.length, 5);
});

test("splitRecordedRuns splits where the run turns back and stays back", () => {
  // A lap boundary: the tram reaches the end and starts again from the beginning.
  const runs = splitRecordedRuns(
    heard([
      { stopId: "a", minute: 1 },
      { stopId: "b", minute: 3 },
      { stopId: "c", minute: 5 },
      { stopId: "a", minute: 9 },
      { stopId: "b", minute: 11 },
      { stopId: "c", minute: 13 },
    ]),
    positions(AXIS),
  );
  assert.equal(runs.length, 2);
  assert.deepEqual(
    runs.map((run) => run.stops.length),
    [3, 3],
  );
});

test("splitRecordedRuns splits where the route changes", () => {
  const runs = splitRecordedRuns(
    heard([
      { stopId: "a", minute: 1 },
      { stopId: "b", minute: 3 },
      { stopId: "c", minute: 5, routeNo: "59" },
      { stopId: "d", minute: 7, routeNo: "59" },
    ]),
    positions(AXIS),
  );
  assert.deepEqual(
    runs.map((run) => run.routeNo),
    ["58", "59"],
  );
});

test("splitRecordedRuns orders a run by the time the tram was predicted there", () => {
  // Receipt order decides the boundaries; call order is what a reader — and the matcher — needs.
  const runs = splitRecordedRuns(
    heard([
      { stopId: "c", minute: 5 },
      { stopId: "d", minute: 7 },
      { stopId: "e", minute: 9 },
      { stopId: "f", minute: 11 },
    ]),
    positions(AXIS),
  );
  assert.deepEqual(
    runs[0].stops.map((stop) => stop.stopId),
    ["c", "d", "e", "f"],
  );
});

test("splitRecordedRuns leaves unplaceable stops in the run they arrived in", () => {
  // A stop no main pattern names has no position, so it can't say anything about direction — and must
  // not end the run it was heard in.
  const runs = splitRecordedRuns(
    heard([
      { stopId: "a", minute: 1 },
      { stopId: "zz", minute: 3 },
      { stopId: "b", minute: 5 },
    ]),
    positions(AXIS),
  );
  assert.equal(runs.length, 1);
  assert.equal(runs[0].stops.length, 3);
  assert.equal(runs[0].stops[1].position, null);
});
