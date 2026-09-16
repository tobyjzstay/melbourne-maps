import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { zoomToFitSpan } from "./geo";

// Melbourne, where every figure below is measured: cos(37.8136°) = 0.79036, so a pixel at zoom 16
// covers 40075016.686 / 512 * 0.79036 / 2**16 = 0.9438m.
const MELBOURNE = -37.8136;
const METRES_PER_PIXEL_AT_16 = 0.943812;

describe("zoomToFitSpan", () => {
  it("zoomToFitSpan — a span that exactly fills the box is the fitting zoom", () => {
    const pixels = 700;
    const metres = pixels * METRES_PER_PIXEL_AT_16;
    assert.ok(Math.abs(zoomToFitSpan(metres, pixels, MELBOURNE) - 16) < 0.001);
  });

  it("zoomToFitSpan — no span to fit is unbounded, so it never decides a minimum", () => {
    assert.equal(zoomToFitSpan(0, 700, MELBOURNE), Infinity);
    assert.equal(zoomToFitSpan(-1, 700, MELBOURNE), Infinity);
    assert.equal(
      Math.min(14, zoomToFitSpan(0, 700, MELBOURNE)),
      14,
      "an axis with no span must not pull the result down",
    );
  });

  it("zoomToFitSpan — doubling the span costs exactly one zoom level", () => {
    const a = zoomToFitSpan(400, 700, MELBOURNE);
    const b = zoomToFitSpan(800, 700, MELBOURNE);
    assert.ok(Math.abs(a - b - 1) < 1e-9);
  });

  it("zoomToFitSpan — halving the box costs exactly one zoom level", () => {
    const a = zoomToFitSpan(400, 700, MELBOURNE);
    const b = zoomToFitSpan(400, 350, MELBOURNE);
    assert.ok(Math.abs(a - b - 1) < 1e-9);
  });

  it("zoomToFitSpan — the same span needs a lower zoom further from the equator", () => {
    // cos(60°) is half cos(0°), so a metre covers twice the pixels and the fit drops a whole level.
    const equator = zoomToFitSpan(400, 700, 0);
    const sixty = zoomToFitSpan(400, 700, 60);
    assert.ok(Math.abs(equator - sixty - 1) < 1e-9);
  });

  it("zoomToFitSpan — a pair 1.5km apart in a 700px band cannot stay at the focus zoom", () => {
    // The case that prompted the pair fit: the vehicle and the user's dot far enough apart that
    // showing both means giving up the single-focus zoom of 16.
    const needed = zoomToFitSpan(1500, 700, MELBOURNE);
    assert.ok(needed < 16, `expected to zoom out past 16, got ${needed}`);
    assert.ok(Math.abs(needed - 14.82) < 0.01, `got ${needed}`);
  });

  it("zoomToFitSpan — a pair 100m apart is capped by the focus zoom, not by the fit", () => {
    // Close together, the fit would happily go past 16; Math.min with the cap is what holds it there.
    const needed = zoomToFitSpan(100, 700, MELBOURNE);
    assert.ok(needed > 16, `expected the fit to exceed the cap, got ${needed}`);
    assert.equal(Math.min(16, needed), 16);
  });
});
