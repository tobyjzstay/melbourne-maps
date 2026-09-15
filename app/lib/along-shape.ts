import { bearing, haversine, Point, toRadians } from "./geo";

// Placing a tram ALONG its line rather than across the gap between two stops.
//
// The sweep knows a tram is `progress` of the way from one stop to the next, and until now drew that on
// the straight chord between the two — which on anything but a straight street puts the marker off the
// track: through the block on a corner, across the park at Royal Park, or cutting the curve at Haymarket.
// The tram runs on a polyline we already have, so the same fraction can be walked along the polyline
// instead, and the line's own tangent then gives the bearing exactly rather than as the chord's average.
//
// Two stops are projected onto the path (the same foot-of-perpendicular the route ticks use, see
// closestPointOnShape), and the fraction is applied to the DISTANCE ALONG THE PATH between those feet.
// Everything here is pure so it can be tested against hand-checked geometry; the caller supplies the path
// and decides what to do when this declines to answer.

/** Metres from the path's start to each of its points. `cum[i]` is the distance to `path[i]`. */
export function pathDistances(path: Point[]): number[] {
  const cum = new Array<number>(path.length);
  cum[0] = 0;
  for (let index = 1; index < path.length; index++)
    cum[index] = cum[index - 1] + haversine(path[index - 1], path[index]);
  return cum;
}

/** Where a point falls on the path: how far along it is, and how far off it. */
export type Foot = {
  /** Metres from the path's start to the foot of the perpendicular. */
  along: number;
  /** Metres from the point to the path — how well the path explains the point at all. */
  offset: number;
};

/** Project a point onto the path.
 *
 *  `after` restricts the search to feet at least that far along, which is what makes this usable on a
 *  path that visits the same place twice: a City Circle lap, route 30's out-and-back through Docklands,
 *  or any terminus loop. Without it the nearest foot to a stop can be the OTHER time the line passes it,
 *  and the leg then runs backwards or halfway round the city. */
export function projectOnPath(
  point: Point,
  path: Point[],
  cum: number[],
  after = -Infinity,
): Foot | null {
  if (path.length < 2) return null;
  // Equirectangular, scaled at the point's latitude: over a tram leg the error is millimetres, and it
  // keeps the projection a plain 2-D dot product (see closestPointOnShape, which does the same).
  const scale = Math.cos(toRadians(point.latitude));
  const px = point.longitude * scale;
  const py = point.latitude;

  let best: Foot | null = null;
  let bestOffsetSquared = Infinity;
  for (let index = 0; index < path.length - 1; index++) {
    if (cum[index + 1] < after) continue; // wholly behind the window
    const ax = path[index].longitude * scale;
    const ay = path[index].latitude;
    const bx = path[index + 1].longitude * scale;
    const by = path[index + 1].latitude;
    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    let t =
      lengthSquared === 0
        ? 0
        : ((px - ax) * dx + (py - ay) * dy) / lengthSquared;
    t = Math.max(0, Math.min(1, t));
    const along = cum[index] + t * (cum[index + 1] - cum[index]);
    if (along < after) continue; // the foot itself is behind the window
    const offsetSquared = (px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2;
    if (offsetSquared < bestOffsetSquared) {
      bestOffsetSquared = offsetSquared;
      best = { along, offset: 0 }; // offset filled below, once, in metres
    }
  }
  if (!best) return null;
  // One haversine rather than converting the squared planar distance: the caller compares `offset`
  // against a metre threshold, so it has to be a real distance.
  const at = pointAtDistance(path, cum, best.along);
  return at ? { along: best.along, offset: haversine(point, at) } : null;
}

/** The point `metres` along the path, clamped to its ends. */
export function pointAtDistance(
  path: Point[],
  cum: number[],
  metres: number,
): Point | null {
  if (path.length === 0) return null;
  if (path.length === 1) return path[0];
  const total = cum[cum.length - 1];
  if (metres <= 0) return path[0];
  if (metres >= total) return path[path.length - 1];
  const index = segmentAt(cum, metres);
  const span = cum[index + 1] - cum[index];
  const t = span === 0 ? 0 : (metres - cum[index]) / span;
  return {
    latitude:
      path[index].latitude +
      (path[index + 1].latitude - path[index].latitude) * t,
    longitude:
      path[index].longitude +
      (path[index + 1].longitude - path[index].longitude) * t,
  };
}

/** The path's own direction of travel at `metres` along it — the segment the point lands on.
 *
 *  This is the bearing the marker should carry. Taking it from successive computed POSITIONS instead
 *  would be a second-order estimate of the same thing: noisy where the interpolation barely moves
 *  between refreshes, undefined while a tram is stationary, and always one refresh behind a corner. The
 *  segment states it directly. */
export function bearingAtDistance(
  path: Point[],
  cum: number[],
  metres: number,
): number | null {
  if (path.length < 2) return null;
  const index = segmentAt(
    cum,
    Math.max(0, Math.min(metres, cum[cum.length - 1])),
  );
  return (bearing(path[index], path[index + 1]) + 360) % 360;
}

/** The index of the segment containing `metres` — binary search, since a tram shape runs to thousands of
 *  points and this is called per tram per refresh. */
function segmentAt(cum: number[], metres: number): number {
  let low = 0;
  let high = cum.length - 1;
  while (low < high - 1) {
    const mid = (low + high) >> 1;
    if (cum[mid] <= metres) low = mid;
    else high = mid;
  }
  return Math.min(low, cum.length - 2);
}

/** Where along the path a tram sits, `progress` of the way from one stop to the next, and which way it
 *  faces. Null when the path cannot explain the leg — see the thresholds in the caller. */
export type Placement = {
  bearing: number;
  latitude: number;
  longitude: number;
};

/** How far off the path a stop may project and still be taken as ON it. Tram stops sit within a couple
 *  of metres of the running line; a stop tens of metres off means this path doesn't serve it — the wrong
 *  variant, or the wrong lap of a loop — and the leg would be drawn somewhere the tram never goes. */
export const MAX_STOP_OFFSET_METRES = 40;

/** Place a tram between two stops along the path it runs on.
 *
 *  Declines (null) rather than guessing when: either stop is too far off the path, the two feet come out
 *  in the wrong order, or the along-path distance between them exceeds `maxLegMetres`. All three mean the
 *  path isn't describing this leg — a stale plan, a loop matched at the wrong pass, or a shape for a
 *  different variant — and the chord the caller already has is the honest fallback. */
/** The stretch of `path` a leg occupies: where the stop behind sits, and how long the leg is from there.
 *
 *  Split from placeAlongPath so a caller that re-places the same tram repeatedly can project the stops
 *  ONCE and then only walk the result (see legOnShape in tram-sweep). */
export function legAlongPath(
  path: Point[],
  cum: number[],
  from: Point,
  to: Point,
  maxLegMetres: number,
): { from: number; metres: number } | null {
  const fromFoot = projectOnPath(from, path, cum);
  if (!fromFoot || fromFoot.offset > MAX_STOP_OFFSET_METRES) return null;
  // The next stop is searched for AHEAD of this one, which is what keeps a loop honest.
  const toFoot = projectOnPath(to, path, cum, fromFoot.along);
  if (!toFoot || toFoot.offset > MAX_STOP_OFFSET_METRES) return null;
  const metres = toFoot.along - fromFoot.along;
  if (metres <= 0 || metres > maxLegMetres) return null;
  return { from: fromFoot.along, metres };
}

export function placeAlongPath(
  path: Point[],
  cum: number[],
  from: Point,
  to: Point,
  progress: number,
  maxLegMetres: number,
): Placement | null {
  const leg = legAlongPath(path, cum, from, to, maxLegMetres);
  if (!leg) return null;
  const metres = leg.from + leg.metres * Math.max(0, Math.min(1, progress));
  const at = pointAtDistance(path, cum, metres);
  const heading = bearingAtDistance(path, cum, metres);
  return at && heading != null
    ? { latitude: at.latitude, longitude: at.longitude, bearing: heading }
    : null;
}
