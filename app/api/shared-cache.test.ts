import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { untilDayEnds } from "./shared-cache";

describe("untilDayEnds", () => {
  test("lasts until just past the next Melbourne midnight", () => {
    // 23:00 on 3 Dec in Melbourne (AEDT, UTC+11): one hour and the ten-minute grace remain.
    assert.equal(untilDayEnds(new Date("2026-12-03T12:00:00Z")), 70 * 60_000);
  });

  test("counts from the Melbourne day, not UTC's", () => {
    // 00:30 on 4 Dec in Melbourne, still 3 Dec in UTC.
    assert.equal(
      untilDayEnds(new Date("2026-12-03T13:30:00Z")),
      (23.5 * 60 + 10) * 60_000,
    );
  });
});
