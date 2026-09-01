import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  advanceProgress,
  currentLeg,
  ETA_PADDING_MS,
  interpolate,
  planOffset,
} from "./tram-progress";

const SECOND = 1000;
const at = (s: number) => s * SECOND;

describe("advanceProgress", () => {
  test("is half way when half the leg's time has passed", () => {
    // left the stop at 0:00 due at 1:00; at 0:30 it should be mid-leg
    const p = advanceProgress(0, at(0), at(30), at(60));
    assert.equal(Number(p.toFixed(3)), 0.5);
  });

  test("reaches the stop's vicinity as the ETA arrives", () => {
    let p = advanceProgress(0, at(0), at(30), at(60));
    p = advanceProgress(p, at(30), at(60), at(60));
    assert.ok(p > 0.9, `expected nearly there, got ${p}`);
  });

  test("a pushed-out ETA slows the tram instead of moving it backwards", () => {
    // 0:01 in, then the arrival is revised from 1:00 out to 2:00
    const early = advanceProgress(0, at(0), at(1), at(60));
    const later = advanceProgress(early, at(1), at(60), at(120));
    assert.ok(later > early, "progress must never go backwards");
    assert.equal(Number(later.toFixed(2)), 0.5); // still only half way, as the new ETA implies
  });

  test("never reaches the stop while the ETA keeps receding (Zeno)", () => {
    // every 30s the tram is told it's another 60s away, forever
    let p = 0;
    let now = 0;
    for (let i = 0; i < 200; i++) {
      const next = now + at(30);
      p = advanceProgress(p, now, next, next + at(60));
      now = next;
    }
    assert.ok(p < 1, "must never arrive on its own");
    assert.ok(p > 0.9, `should have crept close, got ${p}`);
  });

  test("progress is monotonic across an arbitrary sequence of revisions", () => {
    const etas = [60, 90, 45, 200, 30, 500, 10, 120];
    let p = 0;
    let now = 0;
    for (const offset of etas) {
      const next = now + at(7);
      const advanced = advanceProgress(p, now, next, next + at(offset));
      assert.ok(advanced >= p, `went backwards: ${p} -> ${advanced}`);
      p = advanced;
      now = next;
    }
  });

  test("creeps forward rather than arriving when the tram is overdue", () => {
    const p = advanceProgress(0.8, at(0), at(30), at(-10)); // ETA already past
    assert.ok(p > 0.8 && p < 1, `expected a creep, got ${p}`);
  });

  test("stands still when no time has passed", () => {
    assert.equal(advanceProgress(0.4, at(10), at(10), at(60)), 0.4);
  });
});

describe("interpolate", () => {
  test("returns the midpoint at half progress", () => {
    const p = interpolate({ lat: 0, lon: 0 }, { lat: 10, lon: 20 }, 0.5);
    assert.deepEqual(p, { lat: 5, lon: 10 });
  });

  test("returns the endpoints at 0 and 1", () => {
    const from = { lat: -37.8, lon: 144.9 };
    const to = { lat: -37.7, lon: 145.0 };
    assert.deepEqual(interpolate(from, to, 0), from);
    assert.deepEqual(interpolate(from, to, 1), to);
  });
});

describe("currentLeg", () => {
  const plan = [
    { stopNo: 1, eta: at(60) },
    { stopNo: 2, eta: at(120) },
    { stopNo: 3, eta: at(180) },
  ];

  test("picks the first stop still ahead, with the one before it", () => {
    const leg = currentLeg(plan, 0, at(90));
    assert.equal(leg?.next.stopNo, 2);
    assert.equal(leg?.prev?.stopNo, 1);
  });

  test("has no previous stop before the plan's first arrival", () => {
    const leg = currentLeg(plan, 0, at(30));
    assert.equal(leg?.next.stopNo, 1);
    assert.equal(leg?.prev, null);
  });

  test("is independent of which stop the sweep happened to sample", () => {
    // the board might only have seen stop 3; the leg is still 1->2 at this time
    assert.equal(currentLeg(plan, 0, at(90))?.next.stopNo, 2);
  });

  test("shifts with the offset when the run is late", () => {
    // Unshifted, stop 1 is reached at 1:00 and by 2:20 the tram would be on the 2->3 leg. Running 90s
    // late it hasn't even made stop 1 yet (now due 2:30).
    assert.equal(currentLeg(plan, 0, at(140))?.next.stopNo, 3);
    assert.equal(currentLeg(plan, at(90), at(140))?.next.stopNo, 1);
  });

  test("returns null once the whole plan is behind", () => {
    assert.equal(currentLeg(plan, 0, at(999)), null);
  });
});

describe("planOffset", () => {
  const plan = [
    { stopNo: 1, eta: at(60) },
    { stopNo: 2, eta: at(120) },
  ];

  test("reports how late the run is running", () => {
    assert.equal(planOffset(plan, 2, at(150)), at(30));
  });

  test("is negative when the run is early", () => {
    assert.equal(planOffset(plan, 1, at(45)), at(-15));
  });

  test("is null for a stop the plan doesn't contain", () => {
    assert.equal(planOffset(plan, 99, at(10)), null);
  });
});

describe("ETA quantisation padding", () => {
  test("stretches a leg reported as one minute to the middle of its true range", () => {
    // stated 1:00 away, so really due in [1:00, 2:00) — treat it as 1:30, and at 0:30 the tram is a
    // third along rather than half. Padding the full minute instead put it at a quarter, which measured
    // as a systematic ~30s / 132m lag behind the real tram.
    const stated = advanceProgress(0, at(0), at(30), at(60));
    const padded = advanceProgress(0, at(0), at(30), at(60) + ETA_PADDING_MS);
    assert.equal(Number(stated.toFixed(2)), 0.5);
    assert.equal(Number(padded.toFixed(2)), 0.33);
  });

  test("stops a zero-second leg teleporting to the stop", () => {
    // TramTracker reports 123-in-936 legs as taking no time; unpadded the tram jumps straight there
    const unpadded = advanceProgress(0, at(0), at(15), at(0));
    const padded = advanceProgress(0, at(0), at(15), at(0) + ETA_PADDING_MS);
    // Unpadded the leg has no duration, so it is already overdue and the tram is thrown three quarters
    // of the way to the stop at once (MIN_HORIZON_MS is all that stops it landing on top of it).
    assert.equal(Number(unpadded.toFixed(2)), 0.75);
    // Padded it crosses a 30s leg at a steady rate: half way after 15s.
    assert.equal(Number(padded.toFixed(2)), 0.5);
    assert.ok(padded < unpadded);
  });
});
