import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { pickCoherentShape } from "./util";

// A tram's shape and its assigned trip have to name the same thing: the marker draws from the shape,
// the status dot reads that variant's timetable, and the Services list offers the trip's schedule.
describe("pickCoherentShape", () => {
  const SCORED = "3-30-vpt-9.2.H";
  const TRIP = "3-30-vpt-8.2.H";

  // Tram 6063 on route 30: selecting it from the map read 9.2.H, selecting its service read 8.2.H. Same
  // pattern and geometry, two names, depending on how you clicked.
  test("6063: the trip's shape wins over the scored one", () => {
    assert.equal(pickCoherentShape(SCORED, TRIP, true), TRIP);
  });

  // A different pattern is not a naming difference. matchTramTrip picks the line and the clock
  // separately: a tram on route 58's Peel St works pattern takes its times from a full-length trip, so
  // handing the shape to the trip would draw the 23 stops to West Coburg the buses are covering.
  test("a trip from another pattern leaves the drawn line alone", () => {
    assert.equal(
      pickCoherentShape("3-58-vpt-6.3.R", "3-58-vpt-9.3.R", false),
      "3-58-vpt-6.3.R",
    );
  });

  test("identical shapes are unchanged", () => {
    assert.equal(pickCoherentShape(TRIP, TRIP, true), TRIP);
  });

  test("no scored shape falls back to the trip's", () => {
    assert.equal(pickCoherentShape(null, TRIP, true), TRIP);
    assert.equal(pickCoherentShape(null, TRIP, false), TRIP);
  });

  // Also the path of a tram with no trip, since the caller only consults this once one is assigned.
  test("a trip with no shape leaves the scored one alone", () => {
    assert.equal(pickCoherentShape(SCORED, null, true), SCORED);
    assert.equal(pickCoherentShape(null, null, false), null);
  });
});
