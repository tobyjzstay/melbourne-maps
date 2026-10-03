import type { Route } from "@/types/route";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Feed } from "@/types/feed";
import { RouteType } from "@/types/gtfs";
import { labelFamily } from "./route-labels";

const route = (type: RouteType, feed?: string) =>
  ({ id: "R", type, feed }) as unknown as Route;

describe("labelFamily", () => {
  // Everything on rails shares one family, so a corridor carrying metro and V/Line gets ONE label
  // listing both rather than two labels at the same anchor fighting over the collision pass.
  test("everything on rails is one family", () => {
    const rail = [
      route(RouteType.UrbanRail), // metro
      route(RouteType.Rail), // V/Line regional
      route(RouteType.LongDistanceRail), // interstate
      route(RouteType.UrbanRail, Feed.SRL), // Suburban Rail Loop
      route(RouteType.UrbanRail, Feed.MAR), // Melbourne Airport Rail
    ].map(labelFamily);
    assert.deepEqual(new Set(rail), new Set(["rail"]));
  });

  test("everything on roads is one family", () => {
    const road = [
      route(RouteType.Bus),
      route(RouteType.RegionalBus),
      route(RouteType.RegionalCoach),
      route(RouteType.Bus, Feed.SkyBus),
    ].map(labelFamily);
    assert.deepEqual(new Set(road), new Set(["road"]));
  });

  // The awkward one: a rail-replacement bus carries the METRO feed, because mode grouping is by the
  // folder the feed came from. Keyed on feed alone it would merge into the rail labels it is replacing.
  test("a rail-replacement bus is a road service despite its metro feed", () => {
    assert.equal(
      labelFamily(route(RouteType.ReplacementBus, Feed.Train)),
      "road",
    );
  });

  test("trams keep their own family", () => {
    assert.equal(labelFamily(route(RouteType.Tram)), "tram");
    assert.notEqual(
      labelFamily(route(RouteType.Tram)),
      labelFamily(route(RouteType.Bus)),
    );
  });

  test("rail and road never merge with each other", () => {
    assert.notEqual(
      labelFamily(route(RouteType.UrbanRail)),
      labelFamily(route(RouteType.Bus)),
    );
  });

  // A mode nobody has taught this function about must not silently join an existing family.
  test("an unknown mode gets a family of its own", () => {
    const ferry = labelFamily(route(999 as RouteType, "ferry"));
    assert.equal(ferry, "ferry");
    for (const known of ["rail", "road", "tram"]) assert.notEqual(ferry, known);
  });
});
