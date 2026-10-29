import { ShapeKind } from "@/types/shape";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { classifyDropped, type LayerShapeRow } from "./gtfs-layers";

// The archived variants' main/depot/alternative rule. It has to agree with the one ingest applies to the
// live feed (scripts/ingest-gtfs.ts → classifyShapes), because both classifications land in the same
// filter list: an archived tram's icon suffix is read the same way a live one's is, so a rule that
// disagreed would print "70" and "70d" for the same kind of run depending only on which feed it came
// from. Checked shape by shape against gtfs.sqlite over the 14,263 shapes the newest layer and the live
// feed share — 0 disagreements, 726 of them trams — and these cases pin the behaviour that check proved.

const TRAM_FOLDER = "1";
const BUS = "4";

function shape(over: Partial<LayerShapeRow> = {}): LayerShapeRow {
  return {
    layerId: 1,
    shapeId: "3-70-vpt-72.10.H",
    routeId: "aus:vic:vic-03-70:",
    direction: 0,
    folder: TRAM_FOLDER,
    geometryId: null,
    headsign: "",
    journeyId: 1,
    trips: 1,
    ...over,
  };
}

// A stop list per journey id, so a case reads as "this run called here, that one called there".
function callsFrom(byJourney: Record<number, string[]>) {
  return (row: LayerShapeRow) => byJourney[row.journeyId] ?? [];
}

const CAMBERWELL_DEPOT = "19443"; // Camberwell Tram Depot/Riversdale Rd #39, via the TramTracker bridge
const DEPOTS = new Set([CAMBERWELL_DEPOT]);

describe("classifyDropped", () => {
  test("the layer's busiest shape for its route and direction is the default route", () => {
    const main = shape({
      shapeId: "3-70-vpt-88.2.R",
      trips: 536,
      journeyId: 2,
    });
    assert.equal(
      classifyDropped(main, main, DEPOTS, callsFrom({ 2: ["a", "b", "c"] })),
      ShapeKind.Default,
    );
  });

  // Route 70's single Camberwell depot run, the case that exposed the old behaviour: it was the busiest
  // DROPPED shape of its route and direction, so the endpoint served it as route 70's main line.
  test("3-70-vpt-72.10.H: ends at a depot, so it is a depot run and not route 70's main line", () => {
    const depotRun = shape({ journeyId: 1, trips: 1 });
    const main = shape({
      shapeId: "3-70-vpt-88.2.R",
      trips: 536,
      journeyId: 2,
    });
    assert.equal(
      classifyDropped(
        depotRun,
        main,
        DEPOTS,
        callsFrom({ 1: ["a", "b", CAMBERWELL_DEPOT], 2: ["a", "b", "c"] }),
      ),
      ShapeKind.Depot,
    );
  });

  // The depot test comes BEFORE the tail test, as it does in ingest: a depot run usually shares the
  // main route's last few stops on the way in, so a tail check would swallow it.
  test("a depot run that ends the way the main route does is still a depot run", () => {
    const depotRun = shape({ journeyId: 1 });
    const main = shape({ shapeId: "main", trips: 500, journeyId: 2 });
    assert.equal(
      classifyDropped(
        depotRun,
        main,
        DEPOTS,
        callsFrom({
          1: ["b", CAMBERWELL_DEPOT],
          2: ["a", "b", CAMBERWELL_DEPOT],
        }),
      ),
      ShapeKind.Depot,
    );
  });

  // A short working whose stops are a TAIL of the main run used to be promoted to main. It no longer is:
  // main means the shape the map draws and nothing else. The promotion was invisible everywhere it
  // mattered (the server never sends these shapes, so the is_main layer filter never sees them) and
  // wrong where it did show — representativeRank preferred them for having "geometry already loaded".
  test("a short working ending the way the main route does is still an alternative", () => {
    const short = shape({
      shapeId: "3-109-vpt-75.3.H",
      journeyId: 1,
      trips: 119,
    });
    const main = shape({ shapeId: "main", trips: 200, journeyId: 2 });
    assert.equal(
      classifyDropped(
        short,
        main,
        DEPOTS,
        callsFrom({ 1: ["c", "d", "e"], 2: ["a", "b", "c", "d", "e"] }),
      ),
      ShapeKind.Alternative,
    );
  });

  test("a shape that ends somewhere else is an alternative", () => {
    const other = shape({
      shapeId: "3-48-vpt-75.1.H",
      journeyId: 1,
      trips: 124,
    });
    const main = shape({ shapeId: "main", trips: 300, journeyId: 2 });
    assert.equal(
      classifyDropped(
        other,
        main,
        DEPOTS,
        callsFrom({ 1: ["a", "b", "z"], 2: ["a", "b", "c"] }),
      ),
      ShapeKind.Alternative,
    );
  });

  // Ingest reads no stop lists for the bus folder, so a bus is only ever main or alternative there.
  // Agreeing matters more than classifying buses better: both rows sit in one list. Since the tail rule
  // went, a tram with the same calls lands in the same place — the bus short-circuit no longer changes
  // the answer, only how it is reached.
  test("a bus skips the stop tests, exactly as ingest skips them", () => {
    const bus = shape({ folder: BUS, journeyId: 1 });
    const main = shape({
      folder: BUS,
      shapeId: "main",
      trips: 50,
      journeyId: 2,
    });
    const calls = callsFrom({ 1: ["c"], 2: ["a", "b", "c"] });
    assert.equal(classifyDropped(bus, main, DEPOTS, calls), ShapeKind.Alternative);
    assert.equal(
      classifyDropped(
        { ...bus, folder: TRAM_FOLDER },
        { ...main, folder: TRAM_FOLDER },
        DEPOTS,
        calls,
      ),
      ShapeKind.Alternative,
    );
  });

  // A withdrawn route can have no surviving shape to be measured against.
  test("no main shape at all leaves an ordinary run as an alternative", () => {
    const orphan = shape({ journeyId: 1 });
    assert.equal(
      classifyDropped(orphan, undefined, DEPOTS, callsFrom({ 1: ["a", "b"] })),
      ShapeKind.Alternative,
    );
  });

  test("no main shape still lets a depot run be recognised", () => {
    const orphan = shape({ journeyId: 1 });
    assert.equal(
      classifyDropped(
        orphan,
        undefined,
        DEPOTS,
        callsFrom({ 1: ["a", CAMBERWELL_DEPOT] }),
      ),
      ShapeKind.Depot,
    );
  });

  test("a shape with no stops recorded is an alternative, not a promoted tail", () => {
    const empty = shape({ journeyId: 1 });
    const main = shape({ shapeId: "main", trips: 9, journeyId: 2 });
    assert.equal(
      classifyDropped(empty, main, DEPOTS, callsFrom({ 1: [], 2: ["a", "b"] })),
      ShapeKind.Alternative,
    );
  });
});

