import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Status } from "../components/StatusDot";
import { Variant } from "./types";
import { routeStatus, variantStatus } from "./status";

// A Wednesday, 10:00 Melbourne. Departures are minutes since service midnight, so 600 is 10:00.
const WEDNESDAY_10AM = Date.parse("2026-09-09T00:00:00Z"); // 10:00 AEST
const WED = 2; // Mon=0
const MINUTE = 600;

const week = (day: number, departures: number[]) =>
  Array.from({ length: 7 }, (_, index) => (index === day ? departures : []));

/** One merged pattern's timetable: its departures, and how long ITS trips take. */
const schedule = (departures: number[][], durationMin = 30) => ({
  departures,
  duration: durationMin * 60,
});

const variant = (over: Partial<Variant> = {}): Variant =>
  ({
    direction: 0,
    trip: { shape_id: "s1" },
    tripCount: 1,
    shapeIds: ["s1"],
    days: 1 << WED,
    // Departed 10 minutes ago on a 30-minute run, so it is mid-run at 10:00.
    schedules: [schedule(week(WED, [MINUTE - 10]))],
    hasSchedule: true,
    ...over,
  }) as unknown as Variant;

const NONE = new Set<string>();
const LIVE_SHAPE = new Set(["s1"]);

describe("variantStatus", () => {
  test("a GTFS-R vehicle on a scheduled variant is LIVE", () => {
    assert.equal(
      variantStatus(variant(), LIVE_SHAPE, NONE, NONE, WEDNESDAY_10AM),
      Status.LIVE,
    );
  });

  // The case the tracker set was added for: TramTracker can see a tram the GTFS-R feed has lost. 98 of
  // 334 trams were in exactly this state when this was written, and they lit no dot at all before.
  test("a TramTracker-only vehicle on a scheduled variant is LIVE", () => {
    assert.equal(
      variantStatus(variant(), NONE, LIVE_SHAPE, NONE, WEDNESDAY_10AM),
      Status.LIVE,
    );
  });

  // The two sources no longer rank against each other — either one means we know the variant is running
  // now, and the estimate is the more accurate of the two on position (see status.ts).
  test("either live source alone gives a variant the same dot", () => {
    assert.equal(
      variantStatus(variant(), LIVE_SHAPE, LIVE_SHAPE, NONE, WEDNESDAY_10AM),
      Status.LIVE,
    );
    assert.equal(
      variantStatus(variant(), LIVE_SHAPE, NONE, NONE, WEDNESDAY_10AM),
      variantStatus(variant(), NONE, LIVE_SHAPE, NONE, WEDNESDAY_10AM),
    );
  });

  test("a live vehicle on a variant with no service today is UNSCHEDULED", () => {
    const notToday = variant({ schedules: [schedule(week(WED, []))], days: 0 });
    assert.equal(
      variantStatus(notToday, LIVE_SHAPE, NONE, NONE, WEDNESDAY_10AM),
      Status.UNSCHEDULED,
    );
    assert.equal(
      variantStatus(notToday, NONE, LIVE_SHAPE, NONE, WEDNESDAY_10AM),
      Status.UNSCHEDULED,
    );
  });

  // A NAMED vehicle placed from a prediction with nothing corroborating it: we know what is running
  // and not where. A ghost — a trip with no vehicle at all — is deliberately NOT this; it contributes
  // no shape to any of these sets and falls through to the timetable.
  test("a vehicle we can name but not place is RUNNING", () => {
    assert.equal(
      variantStatus(variant(), NONE, NONE, LIVE_SHAPE, WEDNESDAY_10AM),
      Status.RUNNING,
    );
  });

  test("a sighting outranks one we cannot place", () => {
    assert.equal(
      variantStatus(variant(), LIVE_SHAPE, NONE, LIVE_SHAPE, WEDNESDAY_10AM),
      Status.LIVE,
    );
  });

  test("no vehicle but mid-run on the timetable is SCHEDULED", () => {
    assert.equal(
      variantStatus(variant(), NONE, NONE, NONE, WEDNESDAY_10AM),
      Status.SCHEDULED,
    );
  });

  // "Don't show upcoming services as an upcoming status dot."
  test("a service departing later today gets no dot", () => {
    const later = variant({ schedules: [schedule(week(WED, [MINUTE + 120]))] });
    assert.equal(variantStatus(later, NONE, NONE, NONE, WEDNESDAY_10AM), null);
  });

  test("a variant with nothing today gets no dot", () => {
    const idle = variant({ schedules: [schedule(week(WED, []))], days: 0 });
    assert.equal(variantStatus(idle, NONE, NONE, NONE, WEDNESDAY_10AM), null);
  });

  // A trip that spilled past midnight is still a scheduled service, not an off-schedule extra.
  test("yesterday's after-midnight tail still counts as scheduled", () => {
    const overnight = variant({
      schedules: [schedule(week(WED - 1, [1440 + MINUTE - 10]))],
    });
    assert.equal(
      variantStatus(overnight, LIVE_SHAPE, NONE, NONE, WEDNESDAY_10AM),
      Status.LIVE,
    );
  });

  // The Warrnambool line, scaled down. Its down variant merges three patterns whose trips take 192 to
  // 215 minutes. At 22:53 the 19:25 service (192 min) had been in for 16 minutes and nothing else was
  // out, but the variant's departures were unioned and measured against the LONGEST member — so 19:25 +
  // 215 min said 23:00 and the row kept a grey SCHEDULED dot against an empty Services list.
  test("WBL: a short pattern's service is not held running by a longer one", () => {
    const merged = variant({
      schedules: [
        schedule(week(WED, [MINUTE - 20]), 10), // arrived 10 minutes ago
        schedule(week(WED, [MINUTE + 180]), 60), // this evening, nowhere near running
      ],
    });
    assert.equal(variantStatus(merged, NONE, NONE, NONE, WEDNESDAY_10AM), null);
  });

  test("each pattern is still judged on its own window", () => {
    const merged = variant({
      schedules: [
        schedule(week(WED, [MINUTE - 20]), 10), // done
        schedule(week(WED, [MINUTE - 20]), 60), // still out
      ],
    });
    assert.equal(
      variantStatus(merged, NONE, NONE, NONE, WEDNESDAY_10AM),
      Status.SCHEDULED,
    );
  });

  // A pattern with no representative timing can't say how long its trips take, so it can't claim to be
  // mid-run — but it still counts as service today, which is what keeps a vehicle on it LIVE.
  test("a pattern with no duration ran today but is never running", () => {
    const untimed = variant({
      schedules: [schedule(week(WED, [MINUTE - 10]), 0)],
    });
    assert.equal(
      variantStatus(untimed, NONE, NONE, NONE, WEDNESDAY_10AM),
      null,
    );
    assert.equal(
      variantStatus(untimed, LIVE_SHAPE, NONE, NONE, WEDNESDAY_10AM),
      Status.LIVE,
    );
  });

  // Patternless variants can't tell mid-run from later, so they only claim a dot when a vehicle is on
  // them — never a bare SCHEDULED from a weekday mask.
  test("a variant with no loaded timetable needs a vehicle to get a dot", () => {
    const patternless = variant({ hasSchedule: false });
    assert.equal(
      variantStatus(patternless, NONE, NONE, NONE, WEDNESDAY_10AM),
      null,
      "no vehicle, no dot",
    );
    assert.equal(
      variantStatus(patternless, LIVE_SHAPE, NONE, NONE, WEDNESDAY_10AM),
      Status.LIVE,
    );
  });
});

describe("routeStatus", () => {
  test("takes the highest-priority status among its variants", () => {
    const tracked = variant({ shapeIds: ["s1"] });
    const untracked = variant({ shapeIds: ["s2"] });
    assert.equal(
      routeStatus([untracked, tracked], LIVE_SHAPE, NONE, NONE, WEDNESDAY_10AM),
      Status.LIVE,
      "one live variant makes the route live",
    );
  });

  test("a route with only TramTracker evidence is LIVE", () => {
    assert.equal(
      routeStatus([variant()], NONE, LIVE_SHAPE, NONE, WEDNESDAY_10AM),
      Status.LIVE,
    );
  });

  test("a route with nothing running gets no dot", () => {
    const idle = variant({ schedules: [schedule(week(WED, []))], days: 0 });
    assert.equal(routeStatus([idle], NONE, NONE, NONE, WEDNESDAY_10AM), null);
    assert.equal(routeStatus([], NONE, NONE, NONE, WEDNESDAY_10AM), null);
  });
});
