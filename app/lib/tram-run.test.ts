import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { headboardNamesNextRun } from "./tram-run";

describe("headboardNamesNextRun", () => {
  test("2076: is true when the next run repeats the headboard's route and destination", () => {
    // Route 67 at Melbourne University, the last stop of its trip, already headboarded for Carnegie.
    const tram = {
      routeNo: "67",
      destination: "Carnegie",
      upcoming: [{ routeNo: "67", destination: "Carnegie" }],
    };
    assert.equal(headboardNamesNextRun(tram), true);
  });

  test("is false when the next run goes somewhere else", () => {
    const tram = {
      routeNo: "30",
      destination: "St Vincents Plaza",
      upcoming: [{ routeNo: "30", destination: "Central Pier Docklands" }],
    };
    assert.equal(headboardNamesNextRun(tram), false);
  });

  test("is false when the next run is on another route", () => {
    const tram = {
      routeNo: "6",
      destination: "Moreland",
      upcoming: [{ routeNo: "19", destination: "Moreland" }],
    };
    assert.equal(headboardNamesNextRun(tram), false);
  });

  test("is false when the sweep has no later run for the tram", () => {
    assert.equal(
      headboardNamesNextRun({
        routeNo: "67",
        destination: "Carnegie",
        upcoming: [],
      }),
      false,
    );
    assert.equal(
      headboardNamesNextRun({ routeNo: "67", destination: "Carnegie" }),
      false,
    );
  });

  test("is false when the tram has no destination to compare", () => {
    const tram = {
      routeNo: "96",
      destination: "",
      upcoming: [{ routeNo: "96", destination: "" }],
    };
    assert.equal(headboardNamesNextRun(tram), false);
  });

  test("ignores surrounding whitespace in the destinations", () => {
    const tram = {
      routeNo: "59",
      destination: "Airport West ",
      upcoming: [{ routeNo: "59", destination: " Airport West" }],
    };
    assert.equal(headboardNamesNextRun(tram), true);
  });
});
