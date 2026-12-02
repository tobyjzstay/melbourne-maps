import { bearing, haversine, Point, toRadians } from "./geo";

// Placing a tram along its line rather than on the chord between two stops, which cuts corners (through
// the block, across Royal Park, the curve at Haymarket). Both stops are projected onto the path (the
// foot-of-perpendicular closestPointOnShape uses) and `progress` is applied to the distance along the
// path between the feet; the bearing is the path's own tangent.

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
  /** Metres from the point to the path: how well the path explains the point at all. */
  offset: number;
};

/** Project a point onto the path.
 *
 *  `after` restricts the search to feet at least that far along, for a path that visits the same place
 *  twice (a City Circle lap, route 30's out-and-back through Docklands, a terminus loop). Without it the
 *  nearest foot can be the other pass, and the leg runs backwards. */
export function projectOnPath(
  point: Point,
  path: Point[],
  cum: number[],
  after = -Infinity,
): Foot | null {
  if (path.length < 2) return null;
  // Equirectangular at the point's latitude: millimetres of error over a tram leg (as
  // closestPointOnShape).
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
  // A real haversine distance, since the caller compares `offset` against a metre threshold.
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

/** The path's direction of travel at `metres` along it. Better than a bearing from successive positions,
 *  which is noisy when barely moving, undefined while stationary, and a refresh behind at a corner. */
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

/** Binary search: a tram shape runs to thousands of points and this is called per tram per refresh. */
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

/** Null when the path cannot explain the leg; see the thresholds in the caller. */
export type Placement = {
  bearing: number;
  latitude: number;
  longitude: number;
};

/** Tram stops sit within a couple of metres of the running line; tens of metres off means the wrong
 *  variant or the wrong lap of a loop. */
export const MAX_STOP_OFFSET_METRES = 40;

/** The stretch of `path` a leg occupies: where the stop behind sits, and the leg's length from there.
 *  Split from placeAlongPath so a tram re-placed repeatedly projects its stops once (see legOnShape in
 *  tram-sweep). */
export function legAlongPath(
  path: Point[],
  cum: number[],
  from: Point,
  to: Point,
  maxLegMetres: number,
): { from: number; metres: number } | null {
  const fromFoot = projectOnPath(from, path, cum);
  if (!fromFoot || fromFoot.offset > MAX_STOP_OFFSET_METRES) return null;
  // Searched for ahead of this stop, which keeps a loop honest.
  const toFoot = projectOnPath(to, path, cum, fromFoot.along);
  if (!toFoot || toFoot.offset > MAX_STOP_OFFSET_METRES) return null;
  const metres = toFoot.along - fromFoot.along;
  if (metres <= 0 || metres > maxLegMetres) return null;
  return { from: fromFoot.along, metres };
}

/** Place a tram between two stops along the path it runs on. Null when either stop is too far off the
 *  path, the feet come out in the wrong order, or the leg exceeds `maxLegMetres`: a stale plan, a loop
 *  matched at the wrong pass, or another variant's shape. The caller's chord is the honest fallback. */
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
