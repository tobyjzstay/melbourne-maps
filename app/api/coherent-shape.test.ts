import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { pickCoherentShape } from "./util";

// A tram's shape and its assigned trip have to name the same thing, or the surfaces that read one
// disagree with the surfaces that read the other: the marker draws from the shape, the status dot reads
// that variant's timetable, and the Services list offers the trip's schedule.
describe("pickCoherentShape", () => {
  const SCORED = "3-30-vpt-9.2.H";
  const TRIP = "3-30-vpt-8.2.H";

  // Tram 6063 on route 30: selecting it from the map read 9.2.H, selecting its service read 8.2.H. Same
  // pattern, same geometry, two names — and whichever you saw depended on how you had clicked.
  test("6063: the trip's shape wins over the scored one", () => {
    assert.equal(pickCoherentShape(SCORED, TRIP), TRIP);
  });

  // Route 67a at 20:01 on 11/09, the other kind of disagreement: the scored variant was Sunday-only and
  // not yet in service, while the trip was a normal Friday run fitting to two minutes.
  test("67a: a trip from another pattern also wins", () => {
    assert.equal(
      pickCoherentShape("3-67-vpt-10.5.H", "3-67-vpt-8.2.H"),
      "3-67-vpt-8.2.H",
    );
  });

  test("identical shapes are unchanged", () => {
    assert.equal(pickCoherentShape(TRIP, TRIP), TRIP);
  });

  test("no scored shape falls back to the trip's", () => {
    assert.equal(pickCoherentShape(null, TRIP), TRIP);
  });

  // A trip with no shape states nothing about the variant, so the scored one stands — which is also the
  // path a tram with no trip at all takes, since the caller only consults this once a trip is assigned.
  test("a trip with no shape leaves the scored one alone", () => {
    assert.equal(pickCoherentShape(SCORED, null), SCORED);
    assert.equal(pickCoherentShape(null, null), null);
  });
});
