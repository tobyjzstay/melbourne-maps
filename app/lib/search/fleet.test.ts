import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { RouteType } from "@/types/gtfs";
import { getFleet } from "../fleet";
import { dummyFleetEntries, liveFleetKey } from "./fleet";

// What the dropdown offers for a query, as "mode:label" pairs, with the class label resolved through
// getFleet as the client does.
const offered = (query: string, live: string[] = []) =>
  dummyFleetEntries(query, new Set(live))
    .map((entry) => {
      const label = getFleet(entry.routeType, entry.vehicleId)?.label;
      return `${RouteType[entry.routeType]}:${label}`;
    })
    .sort();

describe("dummyFleetEntries: a fleet number", () => {
  // 7001-7022 is both a G-class tram and a V/Line Sprinter; a bare number can't say which.
  test("offers every mode that claims an ambiguous number", () => {
    for (const number of ["7001", "7006", "7022"])
      assert.deepEqual(offered(number), ["Rail:S", "Tram:G1"], number);
  });

  // Regression: the loop returned on the first mode (trams), so a Sprinter was unreachable by bare
  // number unless it was live: "7002" worked (out) while "7006" offered only the tram.
  test("a Sprinter is reachable without its S prefix", () => {
    assert.ok(offered("7006").includes("Rail:S"));
    assert.ok(offered("7002").includes("Rail:S"));
  });

  test("the S prefix still narrows to the Sprinter alone", () => {
    for (const query of ["s7006", "S7006"])
      assert.deepEqual(offered(query), ["Rail:S"], query);
  });

  // Scoped like liveFleetKey: a running tram must not hide the Sprinter sharing its number.
  test("a live vehicle suppresses only its own mode", () => {
    assert.deepEqual(offered("7006", [liveFleetKey(RouteType.Tram, "7006")]), [
      "Rail:S",
    ]);
    assert.deepEqual(offered("7006", [liveFleetKey(RouteType.Rail, "7006")]), [
      "Tram:G1",
    ]);
  });

  test("every mode live leaves nothing to offer", () => {
    assert.deepEqual(
      offered("7006", [
        liveFleetKey(RouteType.Tram, "7006"),
        liveFleetKey(RouteType.Rail, "7006"),
      ]),
      [],
    );
  });

  test("an unambiguous number still yields exactly one", () => {
    assert.deepEqual(offered("1201"), ["Rail:3VL"]); // VLocity only
    assert.deepEqual(offered("858M"), ["UrbanRail:XT1"]); // a metro car, not tram 858
  });

  // Regression: the roster feeds plain digits to getFleet and the N regex required its prefix, so "n"
  // offered nothing.
  test("every fleet class enumerates its roster", () => {
    const classes: Array<[string, number]> = [
      ["z3", 115],
      ["g1", 100],
      ["comeng", 186],
      ["siemens", 72],
      ["hcmt", 70],
      ["xt1", 211],
      ["sprinter", 22],
      ["3vl", 393],
      ["n", 25],
    ];
    for (const [query, count] of classes)
      assert.equal(dummyFleetEntries(query, new Set()).length, count, query);
  });

  test("a number no fleet claims yields nothing", () => {
    for (const query of ["7101", "99999", "858X"])
      assert.deepEqual(offered(query), [], query);
  });
});
