import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Route, Shape } from "@/types/gtfs";
import type { ShapeMeta } from "../util";
import { collectCorridorInput } from "./route-geojson";

const route = { route_id: "R", route_type: 2 } as unknown as Route;
const routeMap = new Map([["R", route]]);
const line = [
  { shape_pt_lon: 144.9, shape_pt_lat: -37.8 },
  { shape_pt_lon: 145.0, shape_pt_lat: -37.9 },
] as unknown as Shape[];

// Only the two flags matter here; the rest of ShapeMeta is irrelevant to the filter under test.
const meta = (kind: string, mainLine: boolean) =>
  ({ route_id: "R", kind, mainLine }) as unknown as ShapeMeta;

describe("collectCorridorInput", () => {
  // The map draws a shape when meta.mainLine is true. Labels are built from corridors, and corridors are
  // built from this — so anything the map draws has to get in here, or it is a line on screen that can
  // never be labelled. That was the Richmond bug: the only Pakenham shape rendered there is
  // 2-PKM-vpt-63.2.H, whose kind is NOT "main", so Pakenham and Alamein ran through the station unnamed
  // while every line beside them was labelled.
  test("includes a drawn shape whose kind is not main", () => {
    const shapes = new Map([["s1", line]]);
    const metas = new Map([["s1", meta("variant", true)]]);
    assert.equal(collectCorridorInput(routeMap, shapes, metas).length, 1);
  });

  test("excludes an is_main shape the map does not draw", () => {
    const shapes = new Map([["s1", line]]);
    const metas = new Map([["s1", meta("main", false)]]);
    assert.deepEqual(collectCorridorInput(routeMap, shapes, metas), []);
  });

  test("includes the ordinary case: main and drawn", () => {
    const shapes = new Map([["s1", line]]);
    const metas = new Map([["s1", meta("main", true)]]);
    assert.equal(collectCorridorInput(routeMap, shapes, metas).length, 1);
  });

  test("the filter is mainLine, so it agrees with the routes-line layer exactly", () => {
    const shapes = new Map([
      ["drawn-variant", line],
      ["drawn-main", line.map((p) => ({ ...p }))],
      ["undrawn-main", line.map((p) => ({ ...p }))],
      ["undrawn-variant", line.map((p) => ({ ...p }))],
    ]);
    const metas = new Map([
      ["drawn-variant", meta("variant", true)],
      ["drawn-main", meta("main", true)],
      ["undrawn-main", meta("main", false)],
      ["undrawn-variant", meta("variant", false)],
    ]);
    // Two in, two out — and the two that got in are exactly the two the layer would draw.
    assert.equal(collectCorridorInput(routeMap, shapes, metas).length, 2);
  });

  test("a route the map has never heard of is skipped", () => {
    const shapes = new Map([["s1", line]]);
    const metas = new Map([["s1", meta("main", true)]]);
    assert.deepEqual(collectCorridorInput(new Map(), shapes, metas), []);
  });
});
