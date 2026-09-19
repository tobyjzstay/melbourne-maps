import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  planEnded,
  planPosition,
  schedulePlan,
  scheduleDelayMs,
  type ScheduleStop,
} from "./scheduled-position";

// A three-stop trip: 10:00 depart, 10:05–10:06 dwell at the middle stop, 10:10 arrive.
const STOPS: ScheduleStop[] = [
  {
    stop_id: "A",
    stop_sequence: 1,
    arrival_time: "10:00:00",
    departure_time: "10:00:00",
  },
  {
    stop_id: "B",
    stop_sequence: 2,
    arrival_time: "10:05:00",
    departure_time: "10:06:00",
  },
  {
    stop_id: "C",
    stop_sequence: 3,
    arrival_time: "10:10:00",
    departure_time: "10:10:00",
  },
];
const DAY = "20260917"; // AEST, so 10:00 Melbourne is 00:00Z
const at = (hhmmss: string) => Date.parse(`2026-09-17T${hhmmss}+10:00`);

describe("schedulePlan", () => {
  test("schedulePlan — turns timetable strings into instants on the service date", () => {
    const plan = schedulePlan(STOPS, DAY);
    assert.equal(plan.length, 3);
    assert.equal(plan[0].arrive, at("10:00:00"));
    assert.equal(plan[2].arrive, at("10:10:00"));
  });

  test("schedulePlan — keeps the scheduled dwell rather than collapsing it", () => {
    const plan = schedulePlan(STOPS, DAY);
    assert.equal(plan[1].depart - plan[1].arrive, 60_000);
  });

  test("schedulePlan — a trip running past midnight stays on its service date", () => {
    // GTFS states 24:10 rather than rolling the date over, so this must land on the 18th.
    const plan = schedulePlan(
      [
        {
          stop_id: "A",
          stop_sequence: 1,
          arrival_time: "23:50:00",
          departure_time: "23:50:00",
        },
        {
          stop_id: "B",
          stop_sequence: 2,
          arrival_time: "24:10:00",
          departure_time: "24:10:00",
        },
      ],
      DAY,
    );
    assert.equal(plan[1].arrive - plan[0].arrive, 20 * 60_000);
    assert.equal(
      new Date(plan[1].arrive).toISOString(),
      "2026-09-17T14:10:00.000Z", // 00:10 on the 18th, Melbourne — AEST is UTC+10
    );
  });

  test("schedulePlan — orders by stop sequence whatever order the rows arrive in", () => {
    const plan = schedulePlan([STOPS[2], STOPS[0], STOPS[1]], DAY);
    assert.deepEqual(
      plan.map((stop) => stop.stopId),
      ["A", "B", "C"],
    );
  });

  test("schedulePlan — drops a stop with no times rather than inventing one", () => {
    const plan = schedulePlan(
      [
        ...STOPS,
        {
          stop_id: "D",
          stop_sequence: 4,
          arrival_time: null,
          departure_time: null,
        },
      ],
      DAY,
    );
    assert.equal(plan.length, 3);
  });

  test("schedulePlan — one time given stands for both", () => {
    const plan = schedulePlan(
      [{ stop_id: "A", stop_sequence: 1, departure_time: "10:00:00" }],
      DAY,
    );
    assert.equal(plan[0].arrive, plan[0].depart);
  });
});

describe("scheduleDelayMs", () => {
  const plan = schedulePlan(STOPS, DAY);

  test("scheduleDelayMs — at a published stop, that stop's delay stands", () => {
    const delays = [
      { delay: 30, stopSequence: 1 },
      { delay: 120, stopSequence: 2 },
      { delay: 600, stopSequence: 3 },
    ];
    // Stop 2 is due at 10:05 and running 2 minutes late, so 10:07 is exactly where the feed puts it.
    assert.equal(scheduleDelayMs(delays, plan, at("10:07:00")), 120_000);
  });

  test("scheduleDelayMs — between two published stops, interpolates", () => {
    const delays = [
      { delay: 120, stopSequence: 2 },
      { delay: 600, stopSequence: 3 },
    ];
    // Stop 2 lands at 10:07 (2m late) and stop 3 at 10:20 (10m late), 13 minutes apart. Halfway between
    // them — 10:13:30 — the run is 6 minutes late, not the 2 the stop behind it last said.
    assert.equal(scheduleDelayMs(delays, plan, at("10:13:30")), 360_000);
  });

  test("scheduleDelayMs — a run catching up interpolates downwards", () => {
    const delays = [
      { delay: 600, stopSequence: 2 },
      { delay: 120, stopSequence: 3 },
    ];
    // 10:15 (10m late) → 10:12 (2m late) reverses the order in time: the bracket is found by when the
    // feed expects the vehicle, not by stop sequence. Halfway back is 6 minutes late.
    assert.equal(scheduleDelayMs(delays, plan, at("10:13:30")), 360_000);
  });

  test("scheduleDelayMs — outside the bracket the nearest published delay stands", () => {
    const delays = [{ delay: 90, stopSequence: 3 }];
    // Nothing behind it to interpolate from...
    assert.equal(scheduleDelayMs(delays, plan, at("09:00:00")), 90_000);
    // ...and nothing ahead of it either.
    assert.equal(scheduleDelayMs(delays, plan, at("23:00:00")), 90_000);
  });

  test("scheduleDelayMs — a departure delay is measured against the departure", () => {
    // Stop B arrives 10:05 and departs 10:06. A 60s departure delay puts the vehicle there at 10:07,
    // where the same figure read as an arrival delay would have put it at 10:06 — a whole station stand
    // earlier. Only V/Line states such a dwell, and only V/Line publishes departure-only updates.
    const departure = [
      { delay: 60, from: "departure" as const, stopSequence: 2 },
      { delay: 60, from: "departure" as const, stopSequence: 3 },
    ];
    assert.equal(scheduleDelayMs(departure, plan, at("10:07:00")), 60_000);
    // Read as arrival delays the same stops bracket 10:07 differently: stop B lands at 10:06 and stop C
    // at 10:16, so 10:07 is a tenth of the way between them and the answer is interpolated rather than
    // either endpoint's.
    const arrival = [
      { delay: 60, from: "arrival" as const, stopSequence: 2 },
      { delay: 360, from: "arrival" as const, stopSequence: 3 },
    ];
    assert.equal(scheduleDelayMs(arrival, plan, at("10:07:00")), 90_000);
  });

  test("scheduleDelayMs — nothing published is null, not zero", () => {
    // The caller decides whether a pure-timetable position is worth drawing; V/Line is why.
    assert.equal(scheduleDelayMs([], plan, at("10:07:00")), null);
    assert.equal(
      scheduleDelayMs([{ delay: null, stopSequence: 2 }], plan, at("10:07:00")),
      null,
    );
  });

  test("scheduleDelayMs — running early is a negative delay, and kept", () => {
    assert.equal(
      scheduleDelayMs([{ delay: -45, stopSequence: 1 }], plan, at("10:02:00")),
      -45_000,
    );
  });
});

describe("planPosition", () => {
  const plan = schedulePlan(STOPS, DAY);

  test("planPosition — halfway along a leg reads halfway", () => {
    // 10:02:30 is 150s into the 300s first leg.
    const where = planPosition(plan, 0, at("10:02:30"));
    assert.equal(where?.from.stopId, "A");
    assert.equal(where?.to.stopId, "B");
    assert.ok(Math.abs((where?.progress ?? 0) - 0.5) < 1e-9);
  });

  test("planPosition — a scheduled dwell holds it at the stop, not creeping past it", () => {
    const where = planPosition(plan, 0, at("10:05:30"));
    assert.equal(where?.from.stopId, "B");
    assert.equal(where?.progress, 0);
  });

  test("planPosition — lateness shifts the whole plan, not just the next stop", () => {
    // Two minutes late, so at 10:04:30 it is only where 10:02:30 would have had it.
    const late = planPosition(plan, 120_000, at("10:04:30"));
    const onTime = planPosition(plan, 0, at("10:02:30"));
    assert.equal(late?.from.stopId, onTime?.from.stopId);
    assert.ok(Math.abs((late?.progress ?? 0) - (onTime?.progress ?? 1)) < 1e-9);
  });

  test("planPosition — says nothing outside the trip's own span", () => {
    assert.equal(planPosition(plan, 0, at("09:59:00")), null);
    assert.equal(planPosition(plan, 0, at("10:11:00")), null);
    // And a late trip's span moves with it: at 10:11 a 2-minute-late run is still on its last leg.
    assert.ok(planPosition(plan, 120_000, at("10:11:00")));
  });

  test("planPosition — refuses a plan with nothing to interpolate between", () => {
    assert.equal(planPosition([], 0, at("10:02:00")), null);
    assert.equal(planPosition(plan.slice(0, 1), 0, at("10:02:00")), null);
  });

  test("planPosition — progress never leaves [0, 1]", () => {
    for (let minute = 0; minute <= 10; minute++) {
      const where = planPosition(
        plan,
        0,
        at(`10:0${minute}:00`.replace("10:010", "10:10")),
      );
      if (!where) continue;
      assert.ok(where.progress >= 0 && where.progress <= 1, `minute ${minute}`);
    }
  });
});

describe("planEnded", () => {
  const plan = schedulePlan(STOPS, DAY);

  test("planEnded — false while the run is still going", () => {
    assert.equal(planEnded(plan, 0, at("10:05:00")), false);
    // And on the last arrival itself: due in, not yet done.
    assert.equal(planEnded(plan, 0, at("10:10:00")), false);
  });

  test("planEnded — true once the last arrival is behind us", () => {
    assert.equal(planEnded(plan, 0, at("10:10:01")), true);
  });

  test("planEnded — a late run is not called finished early", () => {
    // 10:12 is two minutes past the booked arrival, and this run is five minutes down.
    assert.equal(planEnded(plan, 300_000, at("10:12:00")), false);
    assert.equal(planEnded(plan, 300_000, at("10:15:01")), true);
  });

  test("planEnded — the grace period holds the answer back", () => {
    assert.equal(planEnded(plan, 0, at("10:12:00"), 300_000), false);
    assert.equal(planEnded(plan, 0, at("10:15:01"), 300_000), true);
  });

  test("planEnded — an empty plan claims nothing", () => {
    assert.equal(planEnded([], 0, at("23:59:00")), false);
  });
});
