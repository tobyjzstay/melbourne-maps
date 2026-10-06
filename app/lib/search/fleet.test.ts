import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { RouteType } from "@/types/gtfs";
import { getFleet } from "../fleet";
import { dummyFleetEntries, liveFleetKey } from "./fleet";

// What the dropdown would offer for a query, as "mode:label" pairs. The hit names the vehicle and
// nothing else, so the class label is resolved the way the client resolves it — through getFleet.
const offered = (query: string, live: string[] = []) =>
  dummyFleetEntries(query, new Set(live))
    .map((entry) => {
      const label = getFleet(entry.routeType, entry.vehicleId)?.label;
      return `${RouteType[entry.routeType]}:${label}`;
    })
    .sort();

describe("dummyFleetEntries: a fleet number", () => {
  // 7001-7022 is genuinely two vehicles: a G-class tram AND a V/Line Sprinter. Both are offered, because
  // a bare number can't say which the user meant.
  test("offers every mode that claims an ambiguous number", () => {
    for (const number of ["7001", "7006", "7022"])
      assert.deepEqual(offered(number), ["Rail:S", "Tram:G1"], number);
  });

  // The bug: the loop returned on the FIRST mode, and trams are checked first — so the Sprinter was
  // unreachable by its bare number. It hid behind liveness, since a running Sprinter came from the live
  // index instead: "7002" worked (its Sprinter was out) while "7006" (not out) offered only the tram.
  test("a Sprinter is reachable without its S prefix", () => {
    assert.ok(offered("7006").includes("Rail:S"));
    assert.ok(offered("7002").includes("Rail:S"));
  });

  test("the S prefix still narrows to the Sprinter alone", () => {
    for (const query of ["s7006", "S7006"])
      assert.deepEqual(offered(query), ["Rail:S"], query);
  });

  // Per mode, matching how liveFleetKey is scoped: a live vehicle only stands in for its OWN mode's
  // entry. An unscoped check would let a running tram hide the Sprinter that shares its number.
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

  // Every fleet has to be enumerable by class, or its not-live vehicles are unreachable in the search.
  // N was the one that wasn't: the roster is built by feeding plain digits to getFleet, and the N regex
  // required its prefix, so "n" offered nothing at all while every other class listed its whole roster.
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
