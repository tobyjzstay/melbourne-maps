import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  isPhantom,
  isRunning,
  shapeEvidence,
  type EvidenceVehicle,
} from "./live-evidence";

// 2026-09-11 10:00 Melbourne = 00:00 UTC. GTFS start times are Melbourne local.
const START_DATE = "20260911";
const START_TIME = "10:00:00";
const STARTED_AT = Date.parse("2026-09-11T00:00:00Z") / 1000;

const running = {
  tripId: "03-48--8-T6-146275719",
  startDate: START_DATE,
  startTime: START_TIME,
  timestampSec: STARTED_AT + 300, // five minutes into the trip
};

describe("isRunning", () => {
  test("a vehicle reporting after its trip started is running", () => {
    assert.equal(isRunning(running), true);
  });

  // The bug this was written for: the feed parks a vehicle on its NEXT trip before it runs it, so a
  // single-trip variant like route 48's "48a" lit a status dot over a route with no marker on it.
  test("48a: a position stamped before its trip starts is not running", () => {
    assert.equal(
      isRunning({ ...running, timestampSec: STARTED_AT - 60 }),
      false,
    );
  });

  test("a vehicle parked at a layover is not running", () => {
    assert.equal(isRunning({ ...running, atLayover: true }), false);
  });

  test("a vehicle nothing can identify is not running", () => {
    assert.equal(isRunning({ timestampSec: STARTED_AT }), false);
    assert.equal(
      isRunning({ timestampSec: STARTED_AT, sweptLive: false }),
      false,
    );
  });

  // TramTracker can describe a tram the GTFS-R feed has lost, which is the whole point of the sweep.
  test("TramTracker alone is enough to identify one", () => {
    assert.equal(isRunning({ sweptLive: true }), true);
  });

  // A remembered sighting labels a marker; it is not evidence the tram is running now.
  test("a remembered sighting is not enough", () => {
    assert.equal(isRunning({ sweptLive: false }), false);
  });

  test("no start time means nothing to be a phantom against", () => {
    assert.equal(isRunning({ tripId: "t", timestampSec: STARTED_AT }), true);
  });
});

describe("isPhantom", () => {
  test("is false without a start or a timestamp", () => {
    assert.equal(isPhantom({ tripId: "t" }), false);
    assert.equal(
      isPhantom({ startDate: START_DATE, startTime: START_TIME }),
      false,
    );
    assert.equal(isPhantom({ timestampSec: STARTED_AT }), false);
  });

  test("is false exactly at the start", () => {
    assert.equal(isPhantom({ ...running, timestampSec: STARTED_AT }), false);
  });

  test("is true one second before", () => {
    assert.equal(isPhantom({ ...running, timestampSec: STARTED_AT - 1 }), true);
  });

  test("survives an unparseable start", () => {
    assert.equal(
      isPhantom({ ...running, startDate: "nonsense", startTime: "??" }),
      false,
    );
  });
});

describe("shapeEvidence", () => {
  const NOW = 1_800_000_000;
  const STALE = 180;
  const base = {
    vehicleId: "292",
    tripId: "03-48--8-T6-146275719",
    timestampSec: NOW - 10,
    shapeId: "3-48-vpt-6.7.H",
  };
  const evidence = (vehicles: EvidenceVehicle[]) =>
    shapeEvidence(vehicles, NOW, STALE);

  test("a fresh reported fix is GTFS-R evidence", () => {
    const { gtfsr, tracker } = evidence([base]);
    assert.deepEqual([...gtfsr], ["3-48-vpt-6.7.H"]);
    assert.equal(tracker.size, 0);
  });

  test("a TramTracker-placed vehicle is tracker evidence", () => {
    const { gtfsr, tracker } = evidence([{ ...base, approximate: true }]);
    assert.equal(gtfsr.size, 0);
    assert.deepEqual([...tracker], ["3-48-vpt-6.7.H"]);
  });

  // "We treat stale as not live."
  test("a stale fix is not live evidence", () => {
    const { gtfsr, tracker } = evidence([
      { ...base, timestampSec: NOW - STALE - 1 },
    ]);
    assert.equal(gtfsr.size, 0, "no green dot for where it was");
    assert.equal(tracker.size, 0);
  });

  // Routes 30 and 5: nothing reports their trams, so every service is a GHOST — a trip with no vehicle
  // on it. That is a timetable claim however confident the stop predictions, so it is no evidence at
  // all and the row falls back to its schedule.
  test("a ghost is not evidence", () => {
    const { gtfsr, tracker, unplaced } = evidence([
      { ...base, ghost: true, approximate: true, timestampSec: NOW },
    ]);
    assert.equal(gtfsr.size, 0);
    assert.equal(tracker.size, 0, "a prediction is not a TramTracker sighting");
    assert.equal(unplaced.size, 0, "there is no vehicle to call running");
  });

  // The state that IS Status.RUNNING: a named vehicle the merge placed from the timetable, with no
  // sighting left behind it. We know which tram is on the trip; we cannot say where it is.
  test("a named vehicle we cannot place is unplaced", () => {
    const { gtfsr, tracker, unplaced } = evidence([
      { ...base, predicted: true, approximate: true, timestampSec: NOW },
    ]);
    assert.equal(gtfsr.size, 0);
    assert.equal(tracker.size, 0);
    assert.equal(unplaced.size, 1);
  });

  // Plenty of predictions are dead-reckoned from a fix that is still mostly there, and the map draws
  // those SOLID. The dot has to split where the marker does.
  test("a prediction a real fix still stands behind is live", () => {
    const { gtfsr } = evidence([
      {
        ...base,
        predicted: true,
        approximate: true,
        observed: true,
        timestampSec: NOW,
      },
    ]);
    assert.equal(gtfsr.size, 1, "solid marker, live dot");
  });

  test("a fix exactly at the stale boundary still counts", () => {
    assert.equal(
      evidence([{ ...base, timestampSec: NOW - STALE }]).gtfsr.size,
      1,
    );
  });

  // The bug: opening a vehicle draws where it was last seen as a SECOND marker under `~feed`.
  // Counting it flipped the route's dot from RUNNING to LIVE purely because the user clicked.
  test("selecting a distrusted tram does not change its evidence", () => {
    const unselected = [{ ...base, approximate: true, timestampSec: NOW - 5 }];
    const selected = [
      ...unselected,
      // The last-seen marker the selection adds: same tram, the old reported fix.
      { ...base, vehicleId: "292~feed", timestampSec: NOW - 400 },
    ];
    const before = evidence(unselected);
    const after = evidence(selected);
    assert.deepEqual([...after.tracker], [...before.tracker]);
    assert.deepEqual([...after.gtfsr], [...before.gtfsr]);
    assert.equal(after.gtfsr.size, 0, "still RUNNING, not LIVE");
  });

  // Even a FRESH duplicate must not count — it is the same vehicle a second time either way.
  test("the selection duplicate is skipped even when fresh", () => {
    const { gtfsr } = evidence([
      { ...base, approximate: true },
      { ...base, vehicleId: "292~feed", timestampSec: NOW - 1 },
    ]);
    assert.equal(gtfsr.size, 0);
  });

  test("an approximate position is tracker evidence, not GTFS-R", () => {
    const { gtfsr, tracker } = evidence([{ ...base, approximate: true }]);
    assert.equal(gtfsr.size, 0);
    assert.equal(tracker.size, 1);
  });

  test("vehicles that are not running contribute nothing", () => {
    const { gtfsr, tracker } = evidence([
      { ...base, atLayover: true },
      { ...base, vehicleId: "x", tripId: null, sweptLive: false },
    ]);
    assert.equal(gtfsr.size, 0);
    assert.equal(tracker.size, 0);
  });

  test("a vehicle whose shape cannot be resolved contributes nothing", () => {
    assert.equal(evidence([{ ...base, shapeId: null }]).gtfsr.size, 0);
  });
});

// Route 30 is entirely sweep-only — the GTFS-R tram feed does not carry it — so its trams have no entry
// in tripShapeMap, which is built from the metadata's representative trips and grown only by walking the
// feed. Resolving their shape through that map alone left them contributing nothing, and the route showed
// no running dot while its markers sat on the map.
describe("shapeEvidence — a tram only TramTracker can see", () => {
  const NOW = 1_800_000_000;
  const sweepOnly = {
    vehicleId: "6021",
    tripId: "03-30--8-T6-146275926",
    timestampSec: NOW - 20,
    sweptLive: true,
    approximate: true,
  };

  test("6021: counts when its shape comes from the sweep", () => {
    const { tracker } = shapeEvidence(
      [{ ...sweepOnly, shapeId: "3-30-vpt-7.2.H" }],
      NOW,
      180,
    );
    assert.deepEqual([...tracker], ["3-30-vpt-7.2.H"]);
  });

  test("contributes nothing when no shape resolves at all", () => {
    // The state the bug left it in: a real tram, running, with nowhere to attribute it.
    const { gtfsr, tracker } = shapeEvidence(
      [{ ...sweepOnly, shapeId: undefined }],
      NOW,
      180,
    );
    assert.equal(gtfsr.size, 0);
    assert.equal(tracker.size, 0);
  });

  // Route 30's trams are rarely reported, so its variants ran on ghosts — and a ghost arrives flagged
  // approximate (that is what draws it translucent), which used to be read as a TramTracker sighting.
  // The filter dot went green for a service nothing could see, while the Services list under it, which
  // wants a real vehicle, showed nothing.
  test("route 30: a ghost is not a TramTracker sighting", () => {
    const { gtfsr, tracker } = shapeEvidence(
      [
        {
          vehicleId: "sched:03-30--7-T3-146816652",
          tripId: "03-30--7-T3-146816652",
          timestampSec: NOW,
          shapeId: "3-30-vpt-7.2.H",
          approximate: true,
          predicted: true,
        },
      ],
      NOW,
      180,
    );
    assert.equal(gtfsr.size, 0);
    assert.equal(tracker.size, 0);
  });

  test("a ghost gives its route the same answer", () => {
    const { routes } = shapeEvidence(
      [
        {
          vehicleId: "sched:03-30--7-T3-146816652",
          tripId: "03-30--7-T3-146816652",
          routeId: "aus:vic:vic-03-30:",
          timestampSec: NOW,
          shapeId: "3-30-vpt-7.2.H",
          approximate: true,
          predicted: true,
        },
      ],
      NOW,
      180,
    );
    assert.equal(routes.gtfsr.size, 0);
    assert.equal(routes.tracker.size, 0);
  });

  test("still excludes it at a layover", () => {
    const { tracker } = shapeEvidence(
      [{ ...sweepOnly, shapeId: "3-30-vpt-7.2.H", atLayover: true }],
      NOW,
      180,
    );
    assert.equal(tracker.size, 0);
  });
});
