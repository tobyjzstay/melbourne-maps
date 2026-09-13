import assert from "node:assert/strict";
import test from "node:test";
import { runDirection, splitRecordedRuns } from "./tram-runs";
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
  stops: { minute: number; routeNo?: string; stopId: string }[],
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

// Stops sharing a predicted minute carry no order between them, so neither the run's direction nor its
// end may be read off a pair of them. Tram 2075's turnaround on route 70 is the case: its inbound leg
// arrived three-to-a-minute, ASCENDING the outbound axis inside each minute while descending it overall.
//
//   19:02  pos 59        <- the terminus, end of the outbound run
//   19:03  pos 56 57 58  <- one minute, ascending
//   19:04  pos 54 55     <- one minute, ascending
//   19:05  pos 52 53 …   <- and on down
//
// The splitter learned "climbing" from the 56→57→58 tie group, then read each genuinely-further-back
// minute as another reversal: one inbound run became three, of 3, 2 and 49 stops.
test("2075: a tie group neither sets the direction nor ends the run", () => {
  const axis = Array.from({ length: 60 }, (_, index) => `p${index}`);
  const runs = splitRecordedRuns(
    heard([
      { stopId: "p56", minute: 51, routeNo: "70" },
      { stopId: "p58", minute: 52, routeNo: "70" },
      { stopId: "p59", minute: 62, routeNo: "70" },
      // The turnaround: one real boundary here, and none after it.
      { stopId: "p56", minute: 63, routeNo: "70" },
      { stopId: "p57", minute: 63, routeNo: "70" },
      { stopId: "p58", minute: 63, routeNo: "70" },
      { stopId: "p54", minute: 64, routeNo: "70" },
      { stopId: "p55", minute: 64, routeNo: "70" },
      { stopId: "p52", minute: 65, routeNo: "70" },
      { stopId: "p53", minute: 65, routeNo: "70" },
      { stopId: "p50", minute: 66, routeNo: "70" },
    ]),
    positions(axis),
  );
  assert.equal(runs.length, 2, "outbound, then the whole inbound leg");
  assert.equal(runs[0].stops.length, 3);
  assert.equal(runs[1].stops.length, 8);
});

// The reversal it must still catch: a genuine turnaround, where each step back is its own minute.
test("a sustained reversal over real steps still ends the run", () => {
  const runs = splitRecordedRuns(
    heard([
      { stopId: "a", minute: 1 },
      { stopId: "b", minute: 2 },
      { stopId: "d", minute: 3 },
      { stopId: "c", minute: 4 },
      { stopId: "b", minute: 5 },
      { stopId: "a", minute: 6 },
    ]),
    positions(AXIS),
  );
  assert.equal(runs.length, 2);
  assert.equal(runs[0].stops.length, 3);
  assert.equal(runs[1].stops.length, 3);
});

// Stops sharing a time have to be ordered ALONG the run, because nothing else can order them: the store
// returns them by stop_id, which on a run descending the axis is backwards. Tram 2075's inbound leg came
// back 56,57,58 / 54,55 / 52,53 — ascending inside each minute while descending overall — so the debug
// chart drew a spike at every tied minute and outOfOrderCount called 53 of its 58 stops out of order.
test("2075: tied stops are ordered along a descending run", () => {
  const axis = Array.from({ length: 60 }, (_, index) => `p${index}`);
  const [run] = splitRecordedRuns(
    heard([
      { stopId: "p58", minute: 1, routeNo: "70" },
      { stopId: "p56", minute: 2, routeNo: "70" },
      { stopId: "p57", minute: 2, routeNo: "70" },
      { stopId: "p54", minute: 3, routeNo: "70" },
      { stopId: "p55", minute: 3, routeNo: "70" },
    ]),
    positions(axis),
  );
  assert.deepEqual(
    run.stops.map((stop) => stop.stopId),
    ["p58", "p57", "p56", "p55", "p54"],
  );
});

test("tied stops are ordered along an ascending run too", () => {
  const [run] = splitRecordedRuns(
    heard([
      { stopId: "a", minute: 1 },
      { stopId: "c", minute: 2 },
      { stopId: "b", minute: 2 },
      { stopId: "e", minute: 3 },
      { stopId: "d", minute: 3 },
    ]),
    positions(AXIS),
  );
  assert.deepEqual(
    run.stops.map((stop) => stop.stopId),
    ["a", "b", "c", "d", "e"],
  );
});

// With no direction settled — a run that is one tie group — there is nothing to order along, and
// inventing one would be worse than leaving the store's.
test("a run with no direction leaves tied stops as they came", () => {
  const [run] = splitRecordedRuns(
    heard([
      { stopId: "c", minute: 1 },
      { stopId: "a", minute: 1 },
      { stopId: "b", minute: 1 },
    ]),
    positions(AXIS),
  );
  assert.deepEqual(
    run.stops.map((stop) => stop.stopId),
    ["c", "a", "b"],
  );
});

// The direction has to survive one odd step. Tram 2075's 05:49 run opened with a BOARD speaking about
// Camberwell Junction, one stop behind the tram, so the first pair read −1 for a run that then climbed
// nineteen stops: every tie was sorted backwards and 19 of its 21 stops were called out of order.
test("2075: one step backwards does not decide the direction", () => {
  const axis = Array.from({ length: 60 }, (_, index) => `p${index}`);
  const [run] = splitRecordedRuns(
    heard([
      { stopId: "p40", minute: 1, routeNo: "70" },
      { stopId: "p39", minute: 2, routeNo: "70" }, // the board, one stop behind
      { stopId: "p41", minute: 3, routeNo: "70" },
      { stopId: "p43", minute: 4, routeNo: "70" },
      { stopId: "p42", minute: 4, routeNo: "70" },
      { stopId: "p44", minute: 5, routeNo: "70" },
    ]),
    positions(axis),
  );
  // The tie is ordered along the run — ascending — rather than against it.
  assert.deepEqual(
    run.stops.map((stop) => stop.stopId),
    ["p40", "p39", "p41", "p42", "p43", "p44"],
  );
});

test("runDirection reads a descending run as descending", () => {
  const stops = heard([
    { stopId: "p58", minute: 1, routeNo: "70" },
    { stopId: "p57", minute: 2, routeNo: "70" },
    { stopId: "p56", minute: 3, routeNo: "70" },
  ]).map((stop, index) => ({ ...stop, position: 58 - index }));
  assert.equal(runDirection(stops), -1);
});

test("runDirection says nothing when nothing steps", () => {
  assert.equal(
    runDirection([
      { at: 1, position: 5 },
      { at: 1, position: 9 },
    ]),
    0,
  );
  assert.equal(runDirection([]), 0);
});
