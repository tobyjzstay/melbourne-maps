import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { feedProblems, melbourneDay, type FeedSummary } from "./feed-check";

const live: FeedSummary = {
  activeToday: 4_000,
  endDate: "20270214",
  routes: 1_089,
  shapes: 15_674,
  stops: 31_094,
  trips: 389_061,
};

describe("feedProblems", () => {
  test("accepts a feed like the live one", () => {
    assert.deepEqual(
      feedProblems({ ...live, trips: 380_000 }, live, "20261203"),
      [],
    );
  });

  test("rejects a feed that shrank by more than a fifth", () => {
    const problems = feedProblems(
      { ...live, trips: 200_000 },
      live,
      "20261203",
    );
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^trips/);
  });

  test("rejects an empty build even with no live feed to compare", () => {
    const empty = { ...live, routes: 0, shapes: 0, stops: 0, trips: 0 };
    assert.equal(feedProblems(empty, null, "20261203").length, 4);
  });

  test("rejects a feed with nothing running today", () => {
    assert.deepEqual(
      feedProblems({ ...live, activeToday: 0 }, live, "20261203"),
      ["no calendar service runs today"],
    );
  });

  test("rejects a feed whose services have all ended", () => {
    assert.match(
      feedProblems({ ...live, endDate: "20261130" }, live, "20261203")[0],
      /ended/,
    );
  });
});

describe("melbourneDay", () => {
  test("reads the date and weekday in Melbourne, not UTC", () => {
    // 14:00 UTC on Wednesday 2 Dec is 01:00 Thursday 3 Dec in Melbourne (AEDT, UTC+11).
    assert.deepEqual(melbourneDay(new Date("2026-12-02T14:00:00Z")), {
      date: "20261203",
      weekday: 3,
    });
  });
});
