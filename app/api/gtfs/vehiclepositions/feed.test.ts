import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { nearestTo } from "./feed";

/** A claimant: where it says it is, and when it last said so. */
const vehicle = (latitude: number, longitude: number, timestamp: number) => ({
  position: { latitude, longitude },
  timestamp,
});

describe("nearestTo — which of two trams claiming one trip keeps it", () => {
  // Bourke St outside Parliament, and a point ~1.5km west along it.
  const target = { latitude: -37.8118, longitude: 144.9735 };
  const near = vehicle(-37.8119, 144.9737, 100);
  const far = vehicle(-37.8135, 144.9565, 200);

  test("nearestTo keeps the tram nearer the run's scheduled position", () => {
    assert.equal(nearestTo(target, [far, near]), near);
    assert.equal(nearestTo(target, [near, far]), near);
  });

  test("nearestTo ignores how fresh a distant claim is", () => {
    // `far` reports more recently; being on the wrong part of the route still loses.
    assert.equal(nearestTo(target, [near, far]).timestamp, 100);
  });

  test("nearestTo falls back to the freshest fix with no schedule to compare against", () => {
    assert.equal(nearestTo(null, [near, far]), far);
  });

  test("nearestTo falls back to the freshest fix when no claimant states a position", () => {
    const blind = [{ timestamp: 10 }, { timestamp: 20 }] as Parameters<
      typeof nearestTo
    >[1];
    assert.equal(nearestTo(target, blind).timestamp, 20);
  });
});
