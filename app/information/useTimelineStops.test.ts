import { Stop } from "@/types/stop";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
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
      id: id,
      name: `Stop ${id}`,
      lat: -37.8,
      lon: 144.9,
    } as Stop,
  ]),
);
// The helper takes a resolver now, not the map itself — a timeline's stops are fetched per selection, so
// the stop map alone would miss any whose mode is switched off.
const stopFor = (id: string | null | undefined) =>
  id ? stopMap.get(id) : undefined;
const ids = (rows: TimelineStop[]) =>
  rows.map((r) => `${r.stopId}${r.skipped ? "!" : ""}`).join(" ");

describe("applyTramTrackerPattern", () => {
  test("returns the GTFS rows unchanged when TramTracker has nothing", () => {
    const rows = [row("a"), row("b")];
    assert.equal(applyTramTrackerPattern(rows, [], stopFor), rows);
  });

  test("returns the GTFS rows unchanged when no stop overlaps (a bad match)", () => {
    const rows = [row("a"), row("b")];
    assert.equal(applyTramTrackerPattern(rows, tt("y", "z"), stopFor), rows);
  });

  test("drops the head of a run watched from its start — it begins where TramTracker does", () => {
    // The sweep saw this run BEGIN, so its stop list is the whole of it: the pattern's earlier rows are a
    // leg this tram never made, exactly like the ones past its last prediction.
    const rows = [row("a"), row("b"), row("c"), row("d")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("c", "d"), stopFor, true)),
      "c d",
    );
  });

  test("keeps the head of a run picked up mid-journey", () => {
    // Same input, but the sweep found the tram already running: TramTracker's silence about a and b is
    // our gap, not the tram skipping them. Tram 6067 was this case — seven named stops from Collins St
    // against a thirty-stop pattern from Toorak.
    const rows = [row("a"), row("b"), row("c"), row("d")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("c", "d"), stopFor, false)),
      "a b c d",
    );
  });

  test("keeps the head but still drops what the run skips and never reaches", () => {
    // The head exception is only the head: b sits between two named stops and goes, e is past the last.
    const rows = [row("a"), row("b"), row("c"), row("d"), row("e")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c", "d"), stopFor, false)),
      "a c d",
    );
  });

  test("drops a GTFS stop BETWEEN two named stops rather than muting it", () => {
    const rows = [row("a"), row("b"), row("c")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c"), stopFor)),
      "a c",
    );
  });

  test("keeps the named stops in the pattern's order", () => {
    const rows = [row("a"), row("b"), row("c"), row("d"), row("e")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c", "e"), stopFor)),
      "a c e",
    );
  });

  test("keeps the scheduled time of a named stop", () => {
    // The pattern's row is reused as-is, so its schedule, platform and position survive the filter.
    const out = applyTramTrackerPattern(
      [row("a"), row("b"), row("c")],
      tt("a", "c"),
      stopFor,
    );
    const c = out.find((r) => r.stopId === "c")!;
    assert.equal(c.scheduled, "2026-08-29T10:00:00Z");
    assert.equal(c.position?.lat, -37.8);
  });

  test("inserts a stop TramTracker serves that GTFS lacks, in TramTracker's order", () => {
    const rows = [row("a"), row("c")];
    const out = applyTramTrackerPattern(rows, tt("a", "x", "c"), stopFor);
    assert.equal(ids(out), "a x c");
    const x = out.find((r) => r.stopId === "x")!;
    assert.equal(x.estimatedTt, "2026-08-29T10:11:00Z");
    assert.equal(x.position?.lat, -37.8);
  });

  test("drops an inserted stop that isn't in the GTFS stop map at all", () => {
    const out = applyTramTrackerPattern(
      [row("a"), row("c")],
      tt("a", "zzz", "c"),
      stopFor,
    );
    assert.equal(ids(out), "a c");
  });

  test("drops stops PAST the last prediction — the run ends at TramTracker's last stop", () => {
    const rows = [row("a"), row("b"), row("c"), row("d")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "b"), stopFor)),
      "a b",
    );
  });

  test("ends at the only named stop on a run the tram is most of the way through", () => {
    // Tram 6063: route 70 booked to Docklands, actually short-working to Elizabeth St/Flinders St. "c" is
    // the only named stop, so d and e — never reached — go, while a and b stay as the leg we didn't watch.
    const rows = [row("a"), row("b"), row("c"), row("d"), row("e")];
    assert.equal(ids(applyTramTrackerPattern(rows, tt("c"), stopFor)), "a b c");
    // Watched from the start, the same input is just "c".
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("c"), stopFor, true)),
      "c",
    );
  });

  test("drops the passed-through stop and the tail alike", () => {
    // "b" is passed without stopping and "d"/"e" are never reached: TramTracker named none of them, and
    // the timeline no longer distinguishes the two cases.
    const rows = [row("a"), row("b"), row("c"), row("d"), row("e")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c"), stopFor)),
      "a c",
    );
  });

  test("18620/18619: keeps a transposed pair once each, and served", () => {
    // TramTracker's names for 2071/2072 (St Kilda Town Hall, Chapel St) are transposed against its own
    // coordinates and its sequence follows the names, so on routes 3 and 16 it lists the pair in the
    // opposite order to GTFS. Seen live on trams 219 and 2027. Neither stop may be duplicated, and
    // neither may end up marked "does not stop here".
    const rows = [row("a"), row("b"), row("c"), row("d")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c", "b", "d"), stopFor)),
      "a b c d",
    );
  });

  test("does not re-insert a stop it has already served", () => {
    const rows = [row("a"), row("b"), row("c")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "b", "a", "c"), stopFor)),
      "a b c",
    );
  });

  test("still truncates after inserting a TramTracker-only stop", () => {
    const rows = [row("a"), row("b"), row("d"), row("e")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "b", "x"), stopFor)),
      "a b x",
    );
  });

  test("still inserts a TramTracker-only stop among the named ones", () => {
    // The filter must not cost the insertion: b is unnamed and goes, x is TramTracker's own and stays.
    const rows = [row("a"), row("b"), row("c"), row("d"), row("e")];
    assert.equal(
      ids(applyTramTrackerPattern(rows, tt("a", "c", "x", "d"), stopFor)),
      "a c x d",
    );
  });

  test("returns the pattern untouched when the caller passes no stops (a W8)", () => {
    // How the W8 exemption is enforced: no stops means no claim, so the scheduled pattern stands whole.
    const rows = [row("a"), row("b"), row("c")];
    assert.equal(applyTramTrackerPattern(rows, [], stopFor), rows);
  });
});
