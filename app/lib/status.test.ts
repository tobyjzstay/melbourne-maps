import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Status } from "./status";
import { bestStatus, statusOf } from "./status";

describe("statusOf", () => {
  // The six rules this exists to enforce, one test each, in the order they were specified.

  test("a GTFS-R position on a scheduled trip is LIVE", () => {
    assert.equal(statusOf({ gtfsr: true, scheduled: true }), Status.LIVE);
  });

  test("a GTFS-R position with no scheduled trip is UNSCHEDULED", () => {
    assert.equal(
      statusOf({ gtfsr: true, scheduled: false }),
      Status.UNSCHEDULED,
    );
  });

  // Was RUNNING (a hollow ring) until the estimate was measured against later observations and came
  // out CLOSER than the ~100s-old fix it was ranked below — see the note in status.ts.
  test("a TramTracker estimate on a scheduled trip is LIVE", () => {
    assert.equal(statusOf({ tracker: true, scheduled: true }), Status.LIVE);
  });

  test("statusOf — the two live sources give the same dot", () => {
    assert.equal(
      statusOf({ tracker: true, scheduled: true }),
      statusOf({ gtfsr: true, scheduled: true }),
    );
  });

  test("a TramTracker estimate with no scheduled trip is UNSCHEDULED", () => {
    assert.equal(
      statusOf({ tracker: true, scheduled: false }),
      Status.UNSCHEDULED,
    );
  });

  test("the timetable alone, mid-run, is SCHEDULED", () => {
    assert.equal(statusOf({ runningNow: true }), Status.SCHEDULED);
  });

  // "Don't show upcoming services as an upcoming status dot" — a dot is a statement about now.
  test("a service that has not started yet gets no dot", () => {
    assert.equal(statusOf({}), null);
    assert.equal(statusOf({ scheduled: true }), null);
    assert.equal(statusOf({ scheduled: true, runningNow: false }), null);
  });

  // A vehicle reporting its own position outranks a stop board predicting where one will be.
  test("a GTFS-R position wins over a TramTracker estimate", () => {
    assert.equal(
      statusOf({ gtfsr: true, tracker: true, scheduled: true }),
      Status.LIVE,
    );
  });

  // Live evidence describes now; the timetable only fills in when there is none.
  test("live evidence wins over the timetable", () => {
    assert.equal(
      statusOf({ tracker: true, scheduled: true, runningNow: true }),
      Status.LIVE,
    );
    assert.equal(
      statusOf({ gtfsr: true, scheduled: false, runningNow: true }),
      Status.UNSCHEDULED,
    );
  });

  // Callers strip at-layover trams before calling (see trackerShapeIds), so "parked" arrives here simply
  // as an absence of evidence — and must not be rescued by the timetable claiming a vehicle.
  test("no evidence falls through to the timetable, not to a live dot", () => {
    assert.equal(
      statusOf({ gtfsr: false, tracker: false, runningNow: true }),
      Status.SCHEDULED,
    );
  });
});

describe("bestStatus", () => {
  // UNSCHEDULED outranks LIVE on purpose: a route running something off-schedule is the rarer and more
  // interesting fact at a glance.
  test("surfaces UNSCHEDULED above LIVE", () => {
    assert.equal(
      bestStatus([Status.LIVE, Status.UNSCHEDULED]),
      Status.UNSCHEDULED,
    );
  });

  test("ranks live evidence above the timetable", () => {
    assert.equal(bestStatus([Status.SCHEDULED, Status.LIVE]), Status.LIVE);
    assert.equal(
      bestStatus([Status.SCHEDULED, Status.RUNNING]),
      Status.RUNNING,
    );
    assert.equal(bestStatus([Status.RUNNING, Status.LIVE]), Status.LIVE);
  });

  test("ignores variants with no dot", () => {
    assert.equal(bestStatus([null, Status.SCHEDULED, null]), Status.SCHEDULED);
  });

  test("is null when nothing has a dot", () => {
    assert.equal(bestStatus([null, null]), null);
    assert.equal(bestStatus([]), null);
  });

  test("does not depend on the order it sees them in", () => {
    const all = [
      Status.SCHEDULED,
      Status.LIVE,
      Status.RUNNING,
      Status.UNSCHEDULED,
    ];
    assert.equal(bestStatus(all), Status.UNSCHEDULED);
    assert.equal(bestStatus([...all].reverse()), Status.UNSCHEDULED);
  });
});

// The numbers are the wire format: /api/sync groups route ids under them (SyncSections.routes), so a
// client holding one payload and a server building the next must agree on what "1" means. Renumbering
// is silent — every dot in a response becomes a different dot — which is what this is here to catch.
describe("Status as a wire format", () => {
  test("keys each status to the number /api/sync sends", () => {
    assert.deepEqual(
      {
        LIVE: Status.LIVE,
        RUNNING: Status.RUNNING,
        SCHEDULED: Status.SCHEDULED,
        UNSCHEDULED: Status.UNSCHEDULED,
      },
      { LIVE: 0, RUNNING: 1, SCHEDULED: 2, UNSCHEDULED: 3 },
    );
  });

  // The two orders are independent on purpose, and a renumbering that quietly aligned them would make
  // bestStatus rank by the wire format instead of by importance.
  test("ranks by importance rather than by the wire numbers", () => {
    assert.equal(
      bestStatus([Status.LIVE, Status.UNSCHEDULED]),
      Status.UNSCHEDULED,
    );
    // Which is the opposite end of the enum from where LIVE sits.
    assert.ok(Status.UNSCHEDULED > Status.LIVE);
  });

  test("round-trips a bucket key back to its status", () => {
    // What useSync does to turn the payload's buckets into a route → Status lookup.
    for (const status of [
      Status.LIVE,
      Status.RUNNING,
      Status.SCHEDULED,
      Status.UNSCHEDULED,
    ])
      assert.equal(Number(String(status)) as Status, status);
  });
});
