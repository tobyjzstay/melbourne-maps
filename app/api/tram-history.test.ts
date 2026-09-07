import assert from "node:assert/strict";
import test from "node:test";
import { recordCall } from "./tram-history";
import type { HistoryStop } from "./tram-history";

// How a stream of predictions is cut into the calls a tram actually made. Get this wrong in either
// direction and a day of archive is unusable: merge the calls and route 30's whole morning collapses onto
// its last lap, split them and two laps come back as forty.

const call = (
  minute: number,
  heardMinute: number,
  source: "plan" | "board" = "board",
): HistoryStop => ({
  stopId: "18052",
  at: Date.UTC(2026, 8, 5, 6, minute),
  heardAt: Date.UTC(2026, 8, 5, 5, heardMinute),
  routeNo: "30",
  source,
  headboard: "30",
  headsign: "Central Pier Docklands",
  up: null,
});

test("recordCall keeps one call while the prediction is refined", () => {
  const calls: HistoryStop[] = [];
  recordCall(calls, call(14, 25));
  recordCall(calls, call(14, 27));
  recordCall(calls, call(15, 33));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].at, Date.UTC(2026, 8, 5, 6, 15));
  assert.equal(calls[0].heardAt, Date.UTC(2026, 8, 5, 5, 33));
});

test("recordCall opens a second call a lap later", () => {
  const calls: HistoryStop[] = [];
  recordCall(calls, call(14, 25));
  recordCall(calls, call(55, 25));
  assert.deepEqual(
    calls.map((one) => one.at),
    [Date.UTC(2026, 8, 5, 6, 14), Date.UTC(2026, 8, 5, 6, 55)],
  );
});

test("recordCall holds two laps apart however often the board names both", () => {
  // The regression: one scan lists a tram twice when two of its laps are inside the board's horizon, so
  // mentions do NOT arrive in the order the tram makes them. Nearest-call matching is what survives it —
  // "join the most recent call" made every scan open another one.
  const calls: HistoryStop[] = [];
  for (let scan = 25; scan < 45; scan += 2) {
    recordCall(calls, call(14, scan));
    recordCall(calls, call(55, scan));
  }
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((one) => one.at),
    [Date.UTC(2026, 8, 5, 6, 14), Date.UTC(2026, 8, 5, 6, 55)],
  );
});

test("recordCall lets a later scan have the last word, not a later arrival", () => {
  // Both mentions of one scan are heard at the same instant; the earlier-heard one must not overwrite
  // what a later scan said.
  const calls: HistoryStop[] = [];
  recordCall(calls, call(14, 40));
  recordCall(calls, { ...call(13, 30), at: Date.UTC(2026, 8, 5, 6, 13) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].at, Date.UTC(2026, 8, 5, 6, 14));
});

test("recordCall records which endpoint the winning word came from", () => {
  // A board's word first, then the tram's own plan a scan later: the plan is what is being shown, so the
  // plan is what the stop is attributed to.
  const calls: HistoryStop[] = [];
  recordCall(calls, call(14, 25, "board"));
  recordCall(calls, call(14, 27, "plan"));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].source, "plan");
  // And not the other way round: an older board word must not take the attribution back.
  recordCall(calls, call(14, 26, "board"));
  assert.equal(calls[0].source, "plan");
});
