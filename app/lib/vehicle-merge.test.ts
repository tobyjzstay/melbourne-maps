import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  type FeedFix,
  type MergeInput,
  type Placement,
  type SweptTram,
  mergeVehicles,
} from "./vehicle-merge";

const fix = (id: string, over: Partial<FeedFix> = {}): FeedFix => ({
  id,
  latitude: -37.8,
  longitude: 144.9,
  timestamp: 1_000,
  ...over,
});

const tram = (
  fleetNumber: string,
  over: Partial<SweptTram> = {},
): SweptTram => ({
  fleetNumber,
  latitude: -37.81,
  longitude: 144.91,
  routeId: "3-123",
  ...over,
});

const placement = (
  vehicleId: string,
  over: Partial<Placement> = {},
): Placement => ({
  bearing: 90,
  delayMs: 0,
  latitude: -37.82,
  longitude: 144.92,
  onShape: true,
  source: "vehicle",
  tripId: `trip-${vehicleId}`,
  vehicleId,
  ...over,
});

const merge = (over: Partial<MergeInput> = {}) =>
  new Map(
    mergeVehicles({
      fixes: [],
      placedAt: 3_000,
      placements: [],
      sweptAt: 2_000,
      trams: [],
      ...over,
    }).map((vehicle) => [vehicle.id, vehicle]),
  );

// The precedence is measured, not stylistic, and the order of the passes is what encodes it. These
// cases are each one of those measurements made executable — see the module header.
describe("mergeVehicles", () => {
  test("draws a reported fix where nothing better claims the vehicle", () => {
    const out = merge({ fixes: [fix("101")] });
    assert.equal(out.get("101")?.placement.source, "fix");
    // A reported position IS the observation, so it is never a ghost.
    assert.equal(out.get("101")?.observed, true);
  });

  test("drops a fix carrying no position", () => {
    const out = merge({
      fixes: [fix("101", { latitude: undefined, longitude: undefined })],
    });
    assert.equal(out.size, 0);
  });

  test("prefers a tram estimate over that tram's own reported fix", () => {
    const out = merge({ fixes: [fix("6025")], trams: [tram("6025")] });
    const merged = out.get("6025");
    assert.equal(merged?.placement.source, "tracker");
    assert.equal(merged?.latitude, -37.81);
    // The fix is kept beside it, for the selected tram to draw against.
    assert.equal(merged?.companion?.placement.source, "fix");
    assert.equal(merged?.companion?.latitude, -37.8);
  });

  test("gives a tram estimate the sweep's recompute stamp, not the fix's", () => {
    // A marker stamped with the board read sat visibly moving while its badge aged past half a minute.
    const out = merge({
      fixes: [fix("6025", { timestamp: 1_000 })],
      sweptAt: 2_000,
      trams: [tram("6025")],
    });
    assert.equal(out.get("6025")?.timestamp, 2_000);
  });

  test("draws a tram estimate solid only when the fix behind it is trusted", () => {
    const trusted = merge({
      fixes: [fix("1")],
      trams: [tram("1", { fixTrusted: true })],
    });
    assert.equal(trusted.get("1")?.observed, true);
    const untrusted = merge({
      fixes: [fix("1")],
      trams: [tram("1", { fixTrusted: false })],
    });
    assert.equal(untrusted.get("1")?.observed, undefined);
  });

  test("keeps a tram the feed cannot see at all as a ghost", () => {
    // fixTrusted is meaningless with no fix to trust — over a hundred trams are in this state.
    const out = merge({ trams: [tram("9", { fixTrusted: true })] });
    assert.equal(out.get("9")?.placement.source, "tracker");
    assert.equal(out.get("9")?.observed, undefined);
    assert.equal(out.get("9")?.companion, undefined);
  });

  test("lets a disputed fix take the marker back off the estimate", () => {
    const out = merge({
      fixes: [fix("30a")],
      trams: [tram("30a", { disputed: true, fixTrusted: true })],
    });
    const merged = out.get("30a");
    // The roles swap: an honestly-late position beats a confident fabrication.
    assert.equal(merged?.placement.source, "fix");
    assert.equal(merged?.companion?.placement.source, "tracker");
  });

  test("ignores a dispute when there is no fix left to demote to", () => {
    const out = merge({ trams: [tram("30a", { disputed: true })] });
    assert.equal(out.get("30a")?.placement.source, "tracker");
  });

  test("skips a tram the sweep could not place", () => {
    const out = merge({
      fixes: [fix("7")],
      trams: [tram("7", { latitude: undefined, longitude: undefined })],
    });
    assert.equal(out.get("7")?.placement.source, "fix");
  });

  test("skips a tram the sweep cannot name a route for", () => {
    const out = merge({ trams: [tram("7", { routeId: null })] });
    assert.equal(out.size, 0);
  });

  test("prefers a schedule placement over the fix it was built from", () => {
    const out = merge({
      fixes: [fix("T100")],
      placements: [placement("T100", { anchored: true, observed: true })],
    });
    const merged = out.get("T100");
    assert.equal(merged?.placement.source, "schedule");
    assert.equal(merged?.anchored, true);
    assert.equal(merged?.observed, true);
    assert.equal(merged?.companion?.placement.source, "fix");
  });

  test("carries the fix's own age through a schedule placement", () => {
    // Without this the finished-run and unschedulable cutoffs silently switch off for every vehicle:
    // the row's timestamp becomes the recompute, which is fresh by construction.
    const out = merge({
      fixes: [fix("T100", { timestamp: 1_234 })],
      placedAt: 9_000,
      placements: [placement("T100")],
    });
    assert.equal(out.get("T100")?.timestamp, 9_000);
    assert.equal(out.get("T100")?.reportedAt, 1_234);
  });

  test("never lets a schedule placement displace a tram estimate", () => {
    const out = merge({
      fixes: [fix("6025")],
      placements: [placement("6025")],
      trams: [tram("6025")],
    });
    assert.equal(out.get("6025")?.placement.source, "tracker");
  });

  test("drops a schedule placement for a vehicle the feed never reported", () => {
    // There is nothing to attach it to — the vehicle is absent, not merely mispositioned.
    const out = merge({ placements: [placement("gone")] });
    assert.equal(out.size, 0);
  });

  test("draws a ghost for a trip nothing reports", () => {
    const out = merge({
      placements: [
        placement("", { source: "trip", tripId: "t-1", vehicleId: undefined }),
      ],
    });
    const ghost = out.get("t-1");
    assert.equal(ghost?.placement.source, "trip");
    // Keyed by trip, and carrying no fleet number — everything downstream reads an id as rolling stock.
    assert.equal(ghost?.tripId, "t-1");
    assert.equal(ghost?.observed, undefined);
  });

  test("suppresses a ghost for a trip a placed tram is already running", () => {
    const out = merge({
      placements: [
        placement("", { source: "trip", tripId: "t-1", vehicleId: undefined }),
      ],
      trams: [tram("6025", { tripId: "t-1" })],
    });
    assert.equal(out.size, 1);
    assert.equal(out.get("6025")?.placement.source, "tracker");
  });

  test("flags parked from either source, under whichever one placed it", () => {
    const out = merge({
      fixes: [fix("T1")],
      placements: [placement("T1")],
      scheduleParked: ["T1"],
      trams: [tram("6025", { parked: true })],
    });
    // Schedule-placed, flagged by the schedule pass.
    assert.equal(out.get("T1")?.placement.parked, true);
    // Tracker-placed, flagged by TramTracker.
    assert.equal(out.get("6025")?.placement.parked, true);
  });

  test("flags a parked tram the sweep could not place", () => {
    // The position is unknown but the state is not, and the status dots read this.
    const out = merge({
      fixes: [fix("6025")],
      trams: [tram("6025", { latitude: undefined, longitude: undefined, parked: true })],
    });
    assert.equal(out.get("6025")?.placement.parked, true);
  });

  // A physical rail car cannot be in two consists at once. The feed reports both while a unit
  // couples, and they are distinct vehicle ids, so nothing else separates them — the same train was
  // drawn twice, in two places.
  describe("rail consists", () => {
    test("drops the consist superseded on a shared car", () => {
      const out = merge({
        fixes: [
          fix("1635T-869M-870M", { timestamp: 1_000 }),
          fix("869M-870M-871M-872M", { timestamp: 2_000 }),
        ],
      });
      assert.deepEqual([...out.keys()], ["869M-870M-871M-872M"]);
    });

    test("keeps consists that share no car", () => {
      const out = merge({
        fixes: [fix("869M-870M"), fix("871M-872M")],
      });
      assert.equal(out.size, 2);
    });

    test("prefers the larger consist when both are equally fresh", () => {
      const out = merge({
        fixes: [
          fix("869M-870M", { timestamp: 2_000 }),
          fix("869M-870M-871M-872M", { timestamp: 2_000 }),
        ],
      });
      assert.deepEqual([...out.keys()], ["869M-870M-871M-872M"]);
    });

    test("never dedupes a bus, tram or V/Line id", () => {
      // These carry no <digits><M|T> segment, so they yield no cars and can never collide.
      const out = merge({
        fixes: [fix("7006"), fix("BS01ZK"), fix("2055")],
      });
      assert.equal(out.size, 3);
    });

    test("ranks on the observation, not an estimate's recompute stamp", () => {
      // Both placements share one `placedAt`, so ranking on `timestamp` would decide this on consist
      // size alone. The fix behind each is what actually differs.
      const out = merge({
        fixes: [
          fix("869M-870M-871M-872M", { timestamp: 1_000 }),
          fix("869M-870M", { timestamp: 5_000 }),
        ],
        placedAt: 9_000,
        placements: [
          placement("869M-870M-871M-872M"),
          placement("869M-870M"),
        ],
      });
      // The smaller consist wins despite being smaller: its own fix is four seconds newer.
      assert.deepEqual([...out.keys()], ["869M-870M"]);
    });

    test("drops a consist superseded on only one of its cars", () => {
      // A half-claimed consist is not a train that exists.
      const out = merge({
        fixes: [
          fix("869M-870M", { timestamp: 1_000 }),
          fix("870M-871M", { timestamp: 2_000 }),
        ],
      });
      assert.deepEqual([...out.keys()], ["870M-871M"]);
    });
  });

  // COORD_DP governs every coordinate on the wire, live vehicle positions included. Replacing
  // /api/gtfs/vehiclepositions dropped the rounding its serializer did, and positions went out at
  // 13-15 decimal places — nine incompressible digits per coordinate, two per vehicle, every tick.
  describe("precision", () => {
    test("rounds coordinates to COORD_DP", () => {
      const out = merge({
        fixes: [
          fix("1", { latitude: -37.79920902974896, longitude: 144.9642393325476 }),
        ],
      });
      assert.equal(out.get("1")?.latitude, -37.799209);
      assert.equal(out.get("1")?.longitude, 144.964239);
    });

    test("rounds a bearing to whole degrees", () => {
      const out = merge({ fixes: [fix("1", { bearing: 97.8655694757033 })] });
      assert.equal(out.get("1")?.bearing, 98);
    });

    test("rounds a schedule placement's delay to whole ms", () => {
      // Derived from minute-resolution timetables, so the fraction is an arithmetic artefact.
      const out = merge({
        fixes: [fix("T1")],
        placements: [placement("T1", { delayMs: 566191.2857142857 })],
      });
      assert.equal(out.get("T1")?.delayMs, 566191);
    });

    test("rounds every source, not just reported fixes", () => {
      const out = merge({
        trams: [
          tram("9", { latitude: -37.123456789, longitude: 144.987654321, bearing: 12.7 }),
        ],
      });
      const merged = out.get("9");
      assert.equal(merged?.latitude, -37.123457);
      assert.equal(merged?.longitude, 144.987654);
      assert.equal(merged?.bearing, 13);
    });

    test("rounds the companion a selected vehicle is drawn against", () => {
      const out = merge({
        fixes: [fix("6025", { latitude: -37.80643112345, longitude: 144.96284598765 })],
        trams: [tram("6025")],
      });
      assert.equal(out.get("6025")?.companion?.latitude, -37.806431);
      assert.equal(out.get("6025")?.companion?.longitude, 144.962846);
    });
  });
});
