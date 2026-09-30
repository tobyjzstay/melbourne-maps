import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { frameForRun } from "./util";

/** The two service-day frames every Services query runs against: today, and yesterday's after-midnight
 *  tail (a whole day further back on the clock). Real dates, so a wrong pick is readable. */
const TODAY = { dateStr: "20261001", offsetSec: 0 };
const YESTERDAY = { dateStr: "20260930", offsetSec: 86_400 };
const FRAMES = [TODAY, YESTERDAY];

const at = (hours: number, minutes: number) => hours * 3600 + minutes * 60;

describe("frameForRun — which service day a run is timed against", () => {
  test("picks today for a run whose window contains now", () => {
    // The 09:53 Upfield → Flinders St leg, at 10:00. Only today's frame is eligible.
    const frame = frameForRun([TODAY], at(9, 53), at(10, 30), at(10, 0));
    assert.equal(frame?.dateStr, "20261001");
  });

  test("24:03: prefers yesterday's tail while the run is in progress", () => {
    // Block 2721's Cranbourne leg departs "24:03" on the 30 Sep service day. At 00:05 on 1 Oct the
    // train is on it — but its service runs Thursday too, so today's frame is eligible as well and
    // used to win, stamping 24:03 onto 1 Oct: the row read 2 Oct 00:03, a full day out.
    const frame = frameForRun(FRAMES, at(24, 3), at(24, 40), at(0, 5));
    assert.equal(frame?.dateStr, "20260930");
  });

  test("24:03: prefers yesterday's tail in the minutes before departure", () => {
    // 00:02, one minute out. No frame contains it, so the nearest start decides — 60 seconds away on
    // yesterday's timeline against most of a day away on today's.
    const frame = frameForRun(FRAMES, at(24, 3), at(24, 40), at(0, 2));
    assert.equal(frame?.dateStr, "20260930");
  });

  test("a daytime run is unaffected by the yesterday frame", () => {
    const frame = frameForRun(FRAMES, at(9, 53), at(10, 30), at(10, 0));
    assert.equal(frame?.dateStr, "20261001");
  });

  test("treats a trip with no end time as instantaneous", () => {
    // endSec null → the window is [start, start], so containment still works at the departure second.
    const frame = frameForRun(FRAMES, at(24, 3), null, at(0, 3));
    assert.equal(frame?.dateStr, "20260930");
  });

  test("returns undefined when no frame is eligible", () => {
    assert.equal(frameForRun([], at(9, 53), at(10, 30), at(10, 0)), undefined);
  });
});
