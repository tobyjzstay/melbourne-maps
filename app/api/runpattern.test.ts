import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { RunStop } from "@/types/runpattern";
import { patternOffsetMs } from "./runpattern";

// PTV's run pattern and our GTFS timetable describe the same service, so they have to agree about when it
// runs. Across 46 live services (tram, metro, V/Line, bus, coach) the median residual between them was 0
// minutes every single time — which makes a non-zero median a reliable sign that the bridge landed on the
// wrong run, or anchored the right one to the wrong stop.
describe("patternOffsetMs", () => {
  const DATE = "20260911";
  // The 20:25 Frankston out of Flinders Street, the run that exposed the anchoring bug.
  const SCHEDULE = new Map<number, string>([
    [1181, "20:04:00"], // Southern Cross — where PTV's run begins
    [1071, "20:25:00"], // Flinders Street — where the GTFS trip begins
    [1162, "20:28:00"], // Richmond
    [1155, "20:35:00"], // Toorak
    [1080, "20:39:00"], // Malvern
  ]);

  const stopAt = (stopId: number, utc: string | null): RunStop => ({
    sequence: 0,
    stopId,
    stopName: String(stopId),
    lat: null,
    lon: null,
    scheduled: utc,
    estimated: null,
    platform: null,
  });

  const pattern = (shiftMinutes: number): RunStop[] =>
    [...SCHEDULE].map(([stopId, time]) => {
      const [h, m] = time.split(":").map(Number);
      const utc = Date.UTC(2026, 8, 11, h - 10, m + shiftMinutes);
      return stopAt(stopId, new Date(utc).toISOString());
    });

  test("an aligned pattern measures zero", () => {
    assert.equal(patternOffsetMs(pattern(0), SCHEDULE, DATE), 0);
  });

  test("1029T: the City Loop anchor slid the whole pattern 21 minutes early", () => {
    assert.equal(patternOffsetMs(pattern(-21), SCHEDULE, DATE), -21 * 60_000);
  });

  test("a lone disagreeing stop doesn't move the median", () => {
    const stops = pattern(0);
    stops[2] = stopAt(1162, "2026-09-11T13:00:00.000Z"); // Richmond, 3h out
    assert.equal(patternOffsetMs(stops, SCHEDULE, DATE), 0);
  });

  test("stops the schedule doesn't name are skipped", () => {
    const stops = [...pattern(0), stopAt(9999, "2026-09-11T23:00:00.000Z")];
    assert.equal(patternOffsetMs(stops, SCHEDULE, DATE), 0);
  });

  test("too small an overlap measures nothing", () => {
    assert.equal(patternOffsetMs(pattern(0).slice(0, 2), SCHEDULE, DATE), null);
    assert.equal(patternOffsetMs(pattern(0), new Map(), DATE), null);
    assert.equal(patternOffsetMs(pattern(0), null, DATE), null);
  });

  test("a pattern with no scheduled times measures nothing", () => {
    const stops = [...SCHEDULE.keys()].map((stopId) => stopAt(stopId, null));
    assert.equal(patternOffsetMs(stops, SCHEDULE, DATE), null);
  });

  // PTV's pattern endpoint isn't date-aware: an already-finished run comes back a day ahead. The
  // realignment normally absorbs that, and this is what the guard sees if it ever doesn't.
  test("a pattern returned for the wrong day is a day out", () => {
    assert.equal(patternOffsetMs(pattern(1440), SCHEDULE, DATE), 1440 * 60_000);
  });

  // After-midnight services carry times past 24:00 on the previous service day; they must not be read as
  // a 24-hour offset.
  test("after-midnight times belong to the service day", () => {
    const schedule = new Map<number, string>([
      [1071, "24:10:00"],
      [1162, "24:14:00"],
      [1155, "24:21:00"],
    ]);
    const stops = [
      stopAt(1071, "2026-09-11T14:10:00.000Z"),
      stopAt(1162, "2026-09-11T14:14:00.000Z"),
      stopAt(1155, "2026-09-11T14:21:00.000Z"),
    ];
    assert.equal(patternOffsetMs(stops, schedule, DATE), 0);
  });
});
