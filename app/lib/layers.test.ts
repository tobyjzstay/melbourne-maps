import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  coverageGaps,
  layerCoverage,
  layerForDate,
  layersForDate,
  type Layer,
} from "./layers";

// Three of the eight feeds on disk, with the coverage their own calendar.txt declares. Every case below
// is a real date against real windows — they overlap for most of their length, which is the whole reason
// a rule is needed. Three is enough to pin the rule; the store's other five are more of the same.
const AUG20: Layer = { id: 1, coversFrom: "20260806", coversTo: "20261108" };
const AUG27: Layer = { id: 2, coversFrom: "20260813", coversTo: "20261115" };
const SEP08: Layer = { id: 3, coversFrom: "20260903", coversTo: "20261206" };
const LAYERS = [AUG20, AUG27, SEP08];

describe("layerForDate", () => {
  test("all three cover it → the newest wins", () => {
    assert.equal(layerForDate(LAYERS, "20260915")?.id, SEP08.id);
  });

  test("a date only the oldest covers comes from the oldest", () => {
    // 8 August: layer 2 starts on the 13th and layer 3 on 3 September, so only layer 1 describes it.
    assert.equal(layerForDate(LAYERS, "20260808")?.id, AUG20.id);
  });

  test("a date past the older feeds comes from the newest", () => {
    // 20 November: layers 1 and 2 ended on the 8th and 15th.
    assert.equal(layerForDate(LAYERS, "20261120")?.id, SEP08.id);
  });

  test("the two older feeds overlap → the later of them wins", () => {
    // 20 August: layer 3 has not started, so it is between layers 1 and 2.
    assert.equal(layerForDate([AUG20, AUG27], "20260820")?.id, AUG27.id);
  });

  test("coverage is inclusive at both ends", () => {
    assert.equal(layerForDate([AUG20], "20260806")?.id, AUG20.id);
    assert.equal(layerForDate([AUG20], "20261108")?.id, AUG20.id);
    assert.equal(layerForDate([AUG20], "20260805"), null);
    assert.equal(layerForDate([AUG20], "20261109"), null);
  });

  // Answering with the nearest layer would present a timetable for a date it never described.
  test("before every layer there is no answer", () => {
    assert.equal(layerForDate(LAYERS, "20260101"), null);
  });

  test("after every layer there is no answer", () => {
    assert.equal(layerForDate(LAYERS, "20270101"), null);
  });

  test("no layers at all is not an error", () => {
    assert.equal(layerForDate([], "20260915"), null);
  });

  // Ingest order decides precedence, so the rule must not depend on the array's order.
  test("the answer does not depend on the order layers are given in", () => {
    const shuffled = [SEP08, AUG20, AUG27];
    assert.equal(layerForDate(shuffled, "20260915")?.id, SEP08.id);
    assert.equal(layerForDate(shuffled, "20260808")?.id, AUG20.id);
  });
});

describe("layersForDate", () => {
  test("reports every layer that describes the date, newest first", () => {
    assert.deepEqual(
      layersForDate(LAYERS, "20260915").map((layer) => layer.id),
      [3, 2, 1],
    );
  });

  test("a date only one feed covers reports just that one", () => {
    assert.deepEqual(
      layersForDate(LAYERS, "20261120").map((layer) => layer.id),
      [3],
    );
  });
});

describe("layerCoverage", () => {
  test("spans the union of the layers", () => {
    assert.deepEqual(layerCoverage(LAYERS), {
      from: "20260806",
      to: "20261206",
    });
  });

  test("no layers, no coverage", () => {
    assert.equal(layerCoverage([]), null);
  });
});

// A missed week leaves dates that answer nothing while the days either side answer normally. That reads
// as a bug unless the store can say it is a hole.
describe("coverageGaps", () => {
  test("the real feeds are contiguous", () => {
    assert.deepEqual(coverageGaps(LAYERS), []);
  });

  test("a skipped stretch is reported, inclusive of its ends", () => {
    const early: Layer = {
      id: 1,
      coversFrom: "20260101",
      coversTo: "20260131",
    };
    const late: Layer = { id: 2, coversFrom: "20260301", coversTo: "20260331" };
    assert.deepEqual(coverageGaps([early, late]), [
      { from: "20260201", to: "20260228" },
    ]);
  });

  test("layers meeting exactly end to end leave no gap", () => {
    const first: Layer = {
      id: 1,
      coversFrom: "20260101",
      coversTo: "20260131",
    };
    const second: Layer = {
      id: 2,
      coversFrom: "20260201",
      coversTo: "20260228",
    };
    assert.deepEqual(coverageGaps([first, second]), []);
  });

  test("a layer swallowed by an earlier one leaves no gap", () => {
    const wide: Layer = { id: 1, coversFrom: "20260101", coversTo: "20261231" };
    const inner: Layer = {
      id: 2,
      coversFrom: "20260601",
      coversTo: "20260630",
    };
    assert.deepEqual(coverageGaps([wide, inner]), []);
  });
});
