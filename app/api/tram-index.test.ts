import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";
import { SCHEMA } from "@/app/lib/tram-db";
import {
  interner,
  mergeSightings,
  serviceDayOf,
  SIGHTING_GAP_MS,
} from "./tram-index";

type Sighting = Parameters<typeof mergeSightings>[1][number];

// The real schema, in memory: the merge is SQL, so a hand-written table would be testing the wrong thing.
const db = new DatabaseSync(":memory:");
db.exec(SCHEMA);

const scan = (at: number, over: Partial<Sighting> = {}): Sighting => ({
  vehicleNo: 7002,
  routeNo: "72",
  at,
  headboard: "72",
  up: true,
  atLayover: false,
  withStops: false,
  ...over,
});

describe("serviceDayOf", () => {
  // A tram day runs 03:00 to 03:00, so the small hours belong to the night before — which is when a
  // route 78 owl service is out, and the only reason the boundary is not midnight.
  test("puts the small hours in the night before", () => {
    assert.equal(serviceDayOf(Date.parse("2026-09-09T16:00:00Z")), "20260909"); // 02:00 Thu
    assert.equal(serviceDayOf(Date.parse("2026-09-09T17:00:00Z")), "20260910"); // 03:00 Thu
    assert.equal(serviceDayOf(Date.parse("2026-09-09T18:00:00Z")), "20260910"); // 04:00 Thu
  });

  test("agrees with the SQL the debug route groups calls by", () => {
    const db2 = new DatabaseSync(":memory:");
    for (const iso of [
      "2026-09-09T15:59:59Z",
      "2026-09-09T17:00:00Z",
      "2026-09-10T03:30:00Z",
      "2026-09-10T13:59:59Z",
    ]) {
      const at = Date.parse(iso);
      const sql = (
        db2
          .prepare(
            "SELECT strftime('%Y%m%d', ? / 1000, 'unixepoch', '+7 hours') AS day",
          )
          .get(at) as { day: string }
      ).day;
      assert.equal(serviceDayOf(at), sql, iso);
    }
  });
});

/** Merge these scans into a store of their own, then read the stints back. */
function stints(sightings: Sighting[]) {
  db.exec("DELETE FROM sighting_row");
  mergeSightings(db, sightings, interner(db));
  return db
    .prepare(
      `SELECT vehicle_no AS vehicleNo, route_no AS routeNo, day, first_at AS firstAt,
              last_at AS lastAt, scans, with_stops AS withStops, up, headboard,
              at_layover AS atLayover
         FROM sighting ORDER BY first_at, routeNo`,
    )
    .all() as {
    vehicleNo: number;
    routeNo: string;
    day: string;
    firstAt: number;
    lastAt: number;
    scans: number;
    withStops: number;
    up: number | null;
    headboard: string;
    atLayover: number;
  }[];
}

const START = Date.parse("2026-09-10T09:00:00Z");
const SCAN_MS = 120_000;

describe("mergeSightings", () => {
  // The whole reason the table exists: a tram TramTracker answers for but never predicts a stop at.
  // 7002 spent 2026-09-10 on route 72 like this, and produced not one call.
  test("7002: records a tram that never gave a prediction", () => {
    const rows = stints([0, 1, 2, 3].map((n) => scan(START + n * SCAN_MS)));
    assert.equal(rows.length, 1);
    assert.deepEqual(
      { ...rows[0], up: rows[0].up === 1 },
      {
        vehicleNo: 7002,
        routeNo: "72",
        day: "20260910",
        firstAt: START,
        lastAt: START + 3 * SCAN_MS,
        scans: 4,
        withStops: 0,
        up: true,
        headboard: "72",
        atLayover: 0,
      },
    );
  });

  test("joins consecutive scans into one stint", () => {
    const rows = stints(
      Array.from({ length: 30 }, (_, n) => scan(START + n * SCAN_MS)),
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].scans, 30);
  });

  test("a scan missed does not split a stint", () => {
    const rows = stints([scan(START), scan(START + 2 * SCAN_MS)]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].scans, 2);
  });

  // The measured floor: nothing real falls between five and ten minutes, so either side of the
  // threshold has to land on the right side of it.
  test("splits on a gap longer than SIGHTING_GAP_MS", () => {
    const under = stints([scan(START), scan(START + SIGHTING_GAP_MS - 1)]);
    assert.equal(under.length, 1, "just inside the gap is one stint");
    const over = stints([scan(START), scan(START + SIGHTING_GAP_MS + 1)]);
    assert.equal(over.length, 2, "just outside it is two");
    assert.deepEqual(
      over.map((row) => row.scans),
      [1, 1],
    );
  });

  test("a route change starts a new stint", () => {
    const rows = stints([
      scan(START),
      scan(START + SCAN_MS, { routeNo: "12" }),
      scan(START + 2 * SCAN_MS),
    ]);
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((row) => [row.routeNo, row.scans]),
      [
        ["72", 2],
        ["12", 1],
      ],
    );
  });

  test("keeps each tram's stints apart", () => {
    const rows = stints([scan(START), scan(START, { vehicleNo: 7006 })]);
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((row) => row.vehicleNo).sort(),
      [7002, 7006],
    );
  });

  test("counts the scans that also produced calls", () => {
    const rows = stints([
      scan(START, { withStops: true }),
      scan(START + SCAN_MS),
      scan(START + 2 * SCAN_MS, { withStops: true }),
    ]);
    assert.equal(rows[0].scans, 3);
    assert.equal(rows[0].withStops, 2);
  });

  test("carries the last scan's word, not the first", () => {
    const rows = stints([
      scan(START, { up: true, headboard: "72", atLayover: false }),
      scan(START + SCAN_MS, { up: false, headboard: "72a", atLayover: true }),
    ]);
    assert.equal(rows[0].up, 0);
    assert.equal(rows[0].headboard, "72a");
    assert.equal(rows[0].atLayover, 1);
  });

  // indexWindow reads whatever a page asked for, so a block can arrive after its neighbours. An older
  // scan must extend the stint backwards without overwriting the newest word.
  test("an out-of-order scan extends backwards without overwriting", () => {
    const rows = stints([
      scan(START + SCAN_MS, { headboard: "LATEST" }),
      scan(START, { headboard: "EARLIER" }),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].firstAt, START);
    assert.equal(rows[0].lastAt, START + SCAN_MS);
    assert.equal(rows[0].headboard, "LATEST");
  });

  // The fleet endpoint keeps naming a parked tram's last route overnight, so without a day boundary
  // there is no gap to split on and three days run together as one stint.
  test("6030: cuts a stint at 03:00 even with no gap in the scans", () => {
    const threeAm = Date.parse("2026-09-08T17:00:00Z"); // 03:00 Melbourne, AEST
    const rows = stints([
      scan(threeAm - SCAN_MS),
      scan(threeAm),
      scan(threeAm + SCAN_MS),
    ]);
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((row) => [row.day, row.scans]),
      [
        ["20260908", 1],
        ["20260909", 2],
      ],
    );
  });

  test("bridges two stints when the scan between them arrives late", () => {
    const rows = stints([
      scan(START),
      scan(START + 2 * SIGHTING_GAP_MS),
      scan(START + SIGHTING_GAP_MS),
    ]);
    assert.equal(rows.length, 2, "the late scan joins one side, not both");
    assert.equal(
      rows.reduce((total, row) => total + row.scans, 0),
      3,
      "and is counted exactly once",
    );
  });
});
