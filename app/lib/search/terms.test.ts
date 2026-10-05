import type { Route } from "@/types/route";
import type { Stop } from "@/types/stop";
import { Feed } from "@/types/feed";
import { LocationType, RouteType } from "@/types/gtfs";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  isSearchableStop,
  routeTerms,
  stationTerms,
  stopSubLabel,
  stopTerms,
  Term,
  tramStopNos,
} from "./terms";

// A stop is mostly optional fields, so the fixture supplies only the ones a rule reads.
const stop = (over: Partial<Stop>): Stop => ({
  id: "1",
  lat: -37.8,
  lon: 144.9,
  ...over,
});

const route = (over: Partial<Route>): Route =>
  ({
    id: "R",
    color: "",
    textColor: "",
    type: RouteType.Tram,
    ...over,
  }) as Route;

// Terms as "kind:text" pairs — compact enough to assert the whole list, including its ORDER, which is
// part of each builder's contract (scoreTerms keeps the first of an exact tie).
const flat = (terms: Term[]) => terms.map((t) => `${t.k}:${t.t}`);

describe("tramStopNos", () => {
  test("finds the StopNo behind a GTFS stop_id", () => {
    assert.deepEqual(tramStopNos("4474"), [1010]);
  });

  test("returns every StopNo of an A & B stop", () => {
    assert.deepEqual(tramStopNos("18411"), [1068, 8010]);
  });

  test("reads a TramTracker-only stop's number out of its id", () => {
    assert.deepEqual(tramStopNos("tt:1297"), [1297]);
  });

  test("has nothing for a stop no tram serves", () => {
    assert.equal(tramStopNos("19999999"), undefined);
  });
});

describe("isSearchableStop", () => {
  test("accepts a boardable stop with coordinates", () => {
    assert.equal(
      isSearchableStop(stop({ locationType: LocationType.Stop })),
      true,
    );
  });

  test("accepts a stop that states no location type", () => {
    assert.equal(isSearchableStop(stop({})), true);
  });

  test("rejects a parent station, which duplicates its own name", () => {
    assert.equal(
      isSearchableStop(stop({ locationType: LocationType.Station })),
      false,
    );
  });

  test("rejects a stop that cannot be put on the map", () => {
    assert.equal(isSearchableStop(stop({ lat: undefined })), false);
  });
});

describe("stopTerms", () => {
  test("indexes the cleaned name", () => {
    assert.deepEqual(flat(stopTerms(stop({ name: "Collins St" }))), [
      "name:collins st",
    ]);
  });

  test("keeps the raw name too, so its buried stop number stays searchable", () => {
    const terms = flat(
      stopTerms(stop({ name: "Melrose St/Flemington Rd #45" })),
    );
    assert.ok(
      terms.includes("name:melrose st/flemington rd #45"),
      terms.join(" "),
    );
    assert.equal(new Set(terms).size, terms.length, "no duplicate terms");
  });

  test("indexes a tram stop's TramTracker StopNo as a stop id", () => {
    assert.deepEqual(flat(stopTerms(stop({ id: "4474", name: "Stop" }))), [
      "name:stop",
      "stopId:1010",
    ]);
  });

  test("indexes both StopNos of an A & B stop", () => {
    const terms = flat(stopTerms(stop({ id: "18411", name: "Stop" })));
    assert.deepEqual(terms.slice(1), ["stopId:1068", "stopId:8010"]);
  });

  test("tags the tram flag number as a designation, not a stop id", () => {
    const terms = flat(stopTerms(stop({ name: "Stop", stopNumber: "D2" })));
    assert.ok(terms.includes("stopDesignation:d2"), terms.join(" "));
    assert.ok(!terms.includes("stopId:d2"), terms.join(" "));
  });

  test("indexes a bus stop's PTV flag number", () => {
    const terms = flat(
      stopTerms(stop({ name: "Stop", modes: [Feed.Bus], ptvId: 17825 })),
    );
    assert.ok(terms.includes("stopId:17825"), terms.join(" "));
  });

  test("does not give a rail stop a bus flag number", () => {
    const terms = flat(
      stopTerms(stop({ name: "Stop", modes: [Feed.Train], ptvId: 1071 })),
    );
    assert.ok(!terms.includes("stopId:1071"), terms.join(" "));
  });
});

describe("stopSubLabel", () => {
  test("joins the flag number and the TramTracker StopNo", () => {
    assert.equal(
      stopSubLabel(stop({ id: "4474", stopNumber: "45" })),
      "Stop 45 · 1010",
    );
  });

  test("shows a bare StopNo on its own — it is not a 'Stop N'", () => {
    assert.equal(stopSubLabel(stop({ id: "4474" })), "1010");
  });

  test("shows a flag number alone when no tram serves the stop", () => {
    assert.equal(stopSubLabel(stop({ stopNumber: "D2" })), "Stop D2");
  });

  test("labels a bus stop by its PTV flag number", () => {
    assert.equal(
      stopSubLabel(stop({ modes: [Feed.Bus], ptvId: 17825 })),
      "Stop 17825",
    );
  });

  test("has nothing to show for a stop with no number at all", () => {
    assert.equal(stopSubLabel(stop({})), null);
  });
});

describe("stationTerms", () => {
  test("indexes the name and the badge code off the parent-station id", () => {
    assert.deepEqual(flat(stationTerms("vic:rail:MCE", "Melbourne Central")), [
      "name:melbourne central",
      "stationCode:mce",
    ]);
  });

  test("indexes the name alone when the id carries no code", () => {
    assert.deepEqual(flat(stationTerms("", "Somewhere")), ["name:somewhere"]);
  });
});

describe("routeTerms", () => {
  test("offers the route's own identity before its destinations", () => {
    assert.deepEqual(
      flat(
        routeTerms(
          route({ shortName: "19", longName: "North Coburg - Flinders St" }),
          ["North Coburg", "Flinders Street"],
        ),
      ),
      [
        "routeCode:19",
        "name:north coburg - flinders st",
        "name:north coburg",
        "name:flinders street",
      ],
    );
  });

  test("does not repeat a short name that is already the code", () => {
    const terms = flat(routeTerms(route({ shortName: "19" }), []));
    assert.deepEqual(terms, ["routeCode:19"]);
  });

  test("keeps a short name that differs from the displayed code", () => {
    // A metro line's icon code comes from its route_id ("…-ABY-…" → "ABY"), not its short name, so
    // "Alamein" is a separate thing to be found by.
    assert.deepEqual(
      flat(
        routeTerms(
          route({
            id: "aus:vic:vic-01-ABY:",
            longName: "Alamein Line",
            shortName: "Alamein",
            type: RouteType.UrbanRail,
          }),
          [],
        ),
      ),
      ["routeCode:aby", "name:alamein line", "name:alamein"],
    );
  });
});
