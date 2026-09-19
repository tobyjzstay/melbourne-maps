import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { anchorGain } from "./scheduled-positions";

describe("anchorGain", () => {
  test("anchorGain — a fresh fix keeps its measured weight, not all of it", () => {
    // V/Line residuals hold whole; a bus's nearly so; metro's are half quantisation noise, and a
    // least-squares gain says to take only the half that is real.
    assert.equal(anchorGain("vline", 0), 1);
    assert.ok(Math.abs(anchorGain("bus", 0) - 0.95) < 1e-9);
    assert.ok(Math.abs(anchorGain("metro", 0) - 0.55) < 1e-9);
  });

  test("anchorGain — tracks the measured autocorrelations", () => {
    // Sampled live as g(lag) = Σ r(t)·r(t+lag) / Σ r(t)² — see the ANCHOR table.
    for (const [mode, age, measured] of [
      ["bus", 40, 0.83],
      ["bus", 90, 0.7],
      ["bus", 120, 0.6],
      ["bus", 180, 0.48],
      ["vline", 90, 0.88],
      ["vline", 180, 0.89],
      ["metro", 40, 0.56],
      ["metro", 120, 0.27],
    ] as const)
      assert.ok(
        Math.abs(anchorGain(mode, age) - measured) < 0.12,
        `${mode} at ${age}s: ${anchorGain(mode, age).toFixed(2)} vs measured ${measured}`,
      );
  });

  test("anchorGain — decays, and reaches nothing past the measured range", () => {
    for (const mode of ["metro", "bus", "vline"] as const) {
      let previous = anchorGain(mode, 0);
      for (let age = 10; age < 600; age += 10) {
        const gain = anchorGain(mode, age);
        assert.ok(gain <= previous, `${mode} rose at ${age}s`);
        previous = gain;
      }
      assert.equal(anchorGain(mode, 600), 0);
      assert.equal(anchorGain(mode, 1200), 0);
    }
  });

  test("anchorGain — a fix from the future is clamped, not extrapolated", () => {
    assert.equal(anchorGain("bus", -30), anchorGain("bus", 0));
  });
});
