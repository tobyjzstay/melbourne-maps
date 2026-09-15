import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { haversine, Point } from "./geo";
import {
  bearingAtDistance,
  pathDistances,
  placeAlongPath,
  pointAtDistance,
  projectOnPath,
} from "./along-shape";

const point = (latitude: number, longitude: number): Point => ({
  latitude,
  longitude,
});

/** An L: 1 km due east along the equator-ish, then 1 km due north. Flinders St to Spring St in spirit,
 *  and hand-checkable — the chord across the corner is ~1.41 km against 2 km along the path. */
const corner: Point[] = [
  point(-37.8, 144.9),
  point(-37.8, 144.9 + 0.01),
  point(-37.79, 144.9 + 0.01),
];

describe("pathDistances", () => {
  test("accumulates each leg", () => {
    const cum = pathDistances(corner);
    assert.equal(cum[0], 0);
    assert.ok(Math.abs(cum[1] - haversine(corner[0], corner[1])) < 1e-6);
    assert.ok(cum[2] > cum[1]);
  });
});

describe("projectOnPath", () => {
  test("a point on the line projects with no offset", () => {
    const cum = pathDistances(corner);
    const foot = projectOnPath(point(-37.8, 144.905), corner, cum);
    assert.ok(foot);
    assert.ok(foot.offset < 1, `offset ${foot.offset}`);
    assert.ok(Math.abs(foot.along - cum[1] / 2) < 5, `along ${foot.along}`);
  });

  test("a point beside the line keeps its distance off it", () => {
    const cum = pathDistances(corner);
    const beside = point(-37.801, 144.905); // ~111 m south of the first leg
    const foot = projectOnPath(beside, corner, cum);
    assert.ok(foot);
    assert.ok(foot.offset > 100 && foot.offset < 120, `offset ${foot.offset}`);
  });

  test("`after` skips an earlier pass of the same place — the loop case", () => {
    // A figure of eight: the middle point is visited twice.
    const loop: Point[] = [
      point(-37.8, 144.9),
      point(-37.8, 144.91),
      point(-37.79, 144.91),
      point(-37.8, 144.91),
      point(-37.8, 144.92),
    ];
    const cum = pathDistances(loop);
    const shared = point(-37.8, 144.91);
    const first = projectOnPath(shared, loop, cum);
    assert.ok(first && first.along < cum[2]);
    const second = projectOnPath(shared, loop, cum, cum[2]);
    assert.ok(second && second.along >= cum[2], `second ${second?.along}`);
  });
});

describe("pointAtDistance", () => {
  test("walks the corner rather than cutting it", () => {
    const cum = pathDistances(corner);
    // Half way along the PATH is past the corner's first leg only if the legs are equal; here the
    // midpoint by distance sits on whichever leg contains it — what matters is that it is ON the path.
    const mid = pointAtDistance(corner, cum, cum[2] / 2);
    assert.ok(mid);
    const offLine = Math.min(
      Math.abs(mid.latitude - corner[0].latitude),
      Math.abs(mid.longitude - corner[1].longitude),
    );
    assert.ok(offLine < 1e-6, "midpoint lies on one of the two legs");
  });

  test("clamps to the ends", () => {
    const cum = pathDistances(corner);
    assert.deepEqual(pointAtDistance(corner, cum, -50), corner[0]);
    assert.deepEqual(pointAtDistance(corner, cum, 1e9), corner[2]);
  });
});

describe("bearingAtDistance", () => {
  test("is the segment's own heading, not the chord's", () => {
    const cum = pathDistances(corner);
    assert.ok(Math.abs(bearingAtDistance(corner, cum, 10)! - 90) < 1); // due east
    assert.ok(Math.abs(bearingAtDistance(corner, cum, cum[2] - 10)!) < 1); // due north
  });
});

describe("placeAlongPath", () => {
  const cum = pathDistances(corner);
  const from = corner[0];
  const to = corner[2];

  test("half way between two stops lands on the path, not the chord", () => {
    const at = placeAlongPath(corner, cum, from, to, 0.5, 5000);
    assert.ok(at);
    // The chord's midpoint sits inside the corner; the path's does not.
    const chordMid = point(
      (from.latitude + to.latitude) / 2,
      (from.longitude + to.longitude) / 2,
    );
    assert.ok(
      haversine(at, chordMid) > 200,
      `placed ${at.latitude},${at.longitude} vs chord ${chordMid.latitude},${chordMid.longitude}`,
    );
  });

  test("progress 0 and 1 are the stops themselves", () => {
    const start = placeAlongPath(corner, cum, from, to, 0, 5000);
    const end = placeAlongPath(corner, cum, from, to, 1, 5000);
    assert.ok(haversine(start!, from) < 1);
    assert.ok(haversine(end!, to) < 1);
  });

  test("declines a leg longer than the cap", () => {
    assert.equal(placeAlongPath(corner, cum, from, to, 0.5, 100), null);
  });

  test("declines a stop that isn't on this path", () => {
    const elsewhere = point(-37.75, 145.02); // kilometres away
    assert.equal(placeAlongPath(corner, cum, elsewhere, to, 0.5, 5000), null);
  });

  test("declines when the stops come out in the wrong order", () => {
    assert.equal(placeAlongPath(corner, cum, to, from, 0.5, 5000), null);
  });
});
