import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { formatDays, servicePeriodStatus } from "./format";

describe("servicePeriodStatus", () => {
  test("reports the expiry date while the window is open", () => {
    assert.deepEqual(servicePeriodStatus("20260801", "20260930", "20260903"), {
      starting: false,
      ended: false,
      date: "30/09",
    });
  });

  test("reports the start date while the window is upcoming", () => {
    assert.deepEqual(servicePeriodStatus("20261001", "20261130", "20260903"), {
      starting: true,
      ended: false,
      date: "01/10",
    });
  });

  test("19a Brunswick Rd: reports the date an expired window stopped running", () => {
    // Route 19a's Brunswick Rd → Flinders Street pattern last ran on 26 August, while its all-time
    // weekday mask reads "Daily" — seven one-day timetables, one per weekday. Returning null here hid the
    // only chip that could say the days are historical, leaving "Daily" beside an empty Services board.
    assert.deepEqual(servicePeriodStatus("20260813", "20260826", "20260903"), {
      starting: false,
      ended: true,
      date: "26/08",
    });
  });

  test("treats a window ending today as still active", () => {
    assert.deepEqual(servicePeriodStatus("20260801", "20260903", "20260903"), {
      starting: false,
      ended: false,
      date: "03/09",
    });
  });

  test("returns nothing when there is no window to describe", () => {
    assert.equal(servicePeriodStatus(null, null, "20260903"), null);
  });
});

describe("formatDays", () => {
  test("names a full week", () => {
    assert.equal(formatDays(0b1111111), "Daily");
  });

  test("names the weekday and weekend runs", () => {
    assert.equal(formatDays(0b0011111), "Weekdays");
    assert.equal(formatDays(0b1100000), "Weekends");
  });

  test("collapses a partial run and joins the gaps", () => {
    assert.equal(formatDays(0b0000111), "Mon–Wed");
    assert.equal(formatDays(0b1100111), "Mon–Wed, Weekends");
  });

  test("returns nothing for no days", () => {
    assert.equal(formatDays(0), "");
  });
});
