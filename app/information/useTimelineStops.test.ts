import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Stop } from "@/types/gtfs";
import { TimelineStop } from "./types";
import { applyTramTrackerPattern } from "./useTimelineStops";

const row = (stopId: string): TimelineStop => ({
  key: `${stopId}-1`,
  stopId,
  name: `Stop ${stopId}`,
  scheduled: "2026-08-29T10:00:00Z",
  estimated: "2026-08-29T10:00:00Z",
  estimatedTt: null,
  estimatedPtv: "2026-08-29T10:00:00Z",
  utcAnchor: "2026-08-29T10:00:00Z",
  position: { lat: -37.8, lng: 144.9 },
  wheelchairBoarding: null,
});
const tt = (...ids: string[]) =>
  ids.map((stopId, i) => ({
    stopId,
    estimated: `2026-08-29T10:${String(10 + i).padStart(2, "0")}:00Z`,
  }));
const stopMap = new Map<string, Stop>(
  ["a", "b", "c", "d", "e", "x"].map((id) => [
    id,
    {
      stop_id: id,
      stop_name: `Stop ${id}`,
      stop_lat: -37.8,
      stop_lon: 144.9,
    } as Stop,
  ]),
);
const ids = (rows: TimelineStop[]) =>
  rows.map((r) => `${r.stopId}${r.skipped ? "!" : ""}`).join(" ");

describe("applyTramTrackerPattern", () => {
  test("returns the GTFS rows unchanged when TramTracker has nothing", () => {
    const rows = [row("a"), row("b")];
    assert.equal(applyTramTrackerPattern(rows, [], stopMap), rows);
  });

  test("returns the GTFS rows unchanged when no stop overlaps (a bad match)", () => {
    const rows = [row("a"), row("b")];
    assert.equal(applyTramTrackerPattern(rows, tt("y", "z"), stopMap), rows);
  });

  test("leaves stops BEHIND the tram alone — the run only knows what's ahead", () => {
    const rows = [row("a"), row("b"), row("c"), row("d")];
    // The tram is at c; TramTracker says c then d. `a` and `b` are behind it and must not be touched.
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("c", "d"), stopMap)),
      "a b c d",
    );
  });

  test("marks a GTFS stop BETWEEN two confirmed stops as skipped", () => {
    const rows = [row("a"), row("b"), row("c")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c"), stopMap)),
      "a b! c",
    );
  });

  test("keeps a skipped stop in sequence, not bunched at the end", () => {
    const rows = [row("a"), row("b"), row("c"), row("d"), row("e")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c", "e"), stopMap)),
      "a b! c d! e",
    );
  });

  test("clears times on a stop it marks skipped", () => {
    const out = applyTramTrackerPattern(
      [row("a"), row("b"), row("c")],
      tt("a", "c"),
      stopMap,
    );
    const b = out.find((r) => r.stopId === "b")!;
    assert.equal(b.skipped, true);
    assert.equal(b.estimated, null);
    assert.equal(b.scheduled, null);
    assert.equal(b.utcAnchor, null);
  });

  test("inserts a stop TramTracker serves that GTFS lacks, in TramTracker's order", () => {
    const rows = [row("a"), row("c")];
    const out = applyTramTrackerPattern(rows, tt("a", "x", "c"), stopMap);
    assert.equal(ids(out), "a x c");
    const x = out.find((r) => r.stopId === "x")!;
    assert.equal(x.estimatedTt, "2026-08-29T10:11:00Z");
    assert.equal(x.position?.lat, -37.8);
  });

  test("drops an inserted stop that isn't in the GTFS stop map at all", () => {
    const out = applyTramTrackerPattern(
      [row("a"), row("c")],
      tt("a", "zzz", "c"),
      stopMap,
    );
    assert.equal(ids(out), "a c");
  });

  test("drops stops PAST the last prediction — the run ends at TramTracker's last stop", () => {
    const rows = [row("a"), row("b"), row("c"), row("d")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "b"), stopMap)),
      "a b",
    );
  });

  test("truncates the tail of a run the tram is most of the way through", () => {
    // Tram 6063: route 70 booked to Docklands, actually short-working to Elizabeth St/Flinders St, so
    // TramTracker knows only the stops ahead of it and everything past them is never reached. The rows
    // BEHIND the tram stay — those it has already served.
    const rows = [row("a"), row("b"), row("c"), row("d"), row("e")];
    assert.equal(ids(applyTramTrackerPattern(rows, tt("c"), stopMap)), "a b c");
  });

  test("keeps rule 2's skipped stops while dropping the tail — they mean different things", () => {
    // "b" is passed without stopping (still shown, muted); "d"/"e" are never reached (gone).
    const rows = [row("a"), row("b"), row("c"), row("d"), row("e")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c"), stopMap)),
      "a b! c",
    );
  });

  test("18620/18619: keeps a transposed pair once each, and served", () => {
    // TramTracker's names for 2071/2072 (St Kilda Town Hall, Chapel St) are transposed against its own
    // coordinates and its sequence follows the names, so on routes 3 and 16 it lists the pair in the
    // opposite order to GTFS. Seen live on trams 219 and 2027. Neither stop may be duplicated, and
    // neither may end up marked "does not stop here".
    const rows = [row("a"), row("b"), row("c"), row("d")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c", "b", "d"), stopMap)),
      "a b c d",
    );
  });

  test("does not re-insert a stop it has already served", () => {
    const rows = [row("a"), row("b"), row("c")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "b", "a", "c"), stopMap)),
      "a b c",
    );
  });

  test("still truncates after inserting a TramTracker-only stop", () => {
    const rows = [row("a"), row("b"), row("d"), row("e")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "b", "x"), stopMap)),
      "a b x",
    );
  });
});
