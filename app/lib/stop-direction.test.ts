import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { RouteType } from "@/types/gtfs";
import { voteDirection, type StopDirectionRow } from "./stop-direction";

const row = (
  route_id: string,
  dir: 0 | 1,
  pos: "T" | "O" | "D",
  route_type: number = RouteType.Tram,
): StopDirectionRow => ({ route_id, dir, pos, route_type });

describe("voteDirection — a stop's single travel direction", () => {
  test("a route running through one way gives the stop that direction", () => {
    assert.equal(voteDirection([row("59", 0, "T")]), 0);
  });

  test("a route running through both ways leaves the stop ambiguous", () => {
    assert.equal(voteDirection([row("59", 0, "T"), row("59", 1, "T")]), null);
  });

  test("two routes disagreeing leaves the stop ambiguous", () => {
    assert.equal(voteDirection([row("59", 0, "T"), row("82", 1, "T")]), null);
  });

  test("through trips outrank the route's own departures", () => {
    // The route both passes through (one way) and starts here (the other) — a terminus platform that
    // later trips run past. What passes defines the physical direction.
    assert.equal(voteDirection([row("59", 1, "T"), row("59", 0, "O")]), 1);
  });

  test("a terminus falls back to the direction its trips depart in", () => {
    assert.equal(voteDirection([row("59", 0, "O")]), 0);
  });

  test("a route that only ever terminates here abstains rather than voting", () => {
    // Arrivals only: no through trips, no departures. It says nothing, so the other route decides.
    assert.equal(voteDirection([row("59", 1, "D"), row("82", 0, "T")]), 0);
  });

  test("only the highest-priority mode votes at a shared stop", () => {
    // A tram and a bus sharing a stop can label the same physical direction oppositely, so the bus is
    // not allowed to deadlock the tram's vote.
    assert.equal(
      voteDirection([
        row("59", 0, "T", RouteType.Tram),
        row("506", 1, "T", RouteType.Bus),
      ]),
      0,
    );
  });

  test("no rows means no direction", () => {
    assert.equal(voteDirection([]), null);
  });
});
