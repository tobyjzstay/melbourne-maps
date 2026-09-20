import {
  bearingAtDistance,
  legAlongPath,
  MAX_STOP_OFFSET_METRES,
  pointAtDistance,
  projectOnPath,
} from "@/app/lib/along-shape";
import type { Point } from "@/app/lib/geo";
import { shapePath } from "./util";

/** Putting a tram ON the line it runs on, rather than beside it.
 *
 *  Shared because there are two sweeps: the live one (app/api/tram-sweep.ts) and the archive replay
 *  (app/api/history-sweep.ts), which cannot share their state but must agree about geometry. They did
 *  not — the replay interpolated a straight chord between two stop RECORDS and left it there, so
 *  measured over an archived instant 160 of its 347 trams sat more than 5 m off their own line, median
 *  4.4 m and up to 65 m, against 0 of 262 live. Every rule below was written for the live sweep and is
 *  unchanged; it just lives where both can reach it now. */

/** A stop we can place: the shape of the sweep's own stop directory. */
export type StopPoint = { lat: number; lon: number };

/** The longest leg the geometry is allowed to explain. Adjacent tram stops are a few hundred metres
 *  apart, so a far longer one means the pair isn't really a leg — a stale plan, a bad coordinate, or a
 *  tram that changed run between sweeps. */
export const MAX_LEG_METRES = 1500;

/** How far off its shape a point may sit and still be snapped onto it WHERE THE FOOT IS THE POLYLINE'S
 *  OWN END. A terminus is the one place the line legitimately stops short of the stop: route 30's
 *  outbound shape begins on the Harbour Esplanade track 41.5 m from the Central Pier stop record it
 *  departs from, while the inbound shape ends 1.7 m from the same stop. Tram 6055 standing there was
 *  drawn 41.5 m off its own line, just past the 40 m interior limit.
 *
 *  Interior feet keep that limit, where a large offset really does mean the wrong variant or the wrong
 *  lap of a loop. Measured over a full sweep, 6055 was the only tram of 242 more than 10 m off its
 *  shape, and its foot was the shape's first vertex — so this is the whole of the case it covers. */
const MAX_TERMINUS_OFFSET_METRES = 120;

/** Where the line passes a point — the point itself moved onto the shape. Null when the shape can't
 *  explain it, which leaves the caller with the position it already had. */
export function snapToShape(
  shapeId: string | null,
  point: Point,
): Point | null {
  if (!shapeId) return null;
  const shape = shapePath(shapeId);
  if (!shape) return null;
  const projected = projectOnPath(point, shape.path, shape.cum);
  if (!projected) return null;
  const total = shape.cum[shape.cum.length - 1];
  const atEnd = projected.along <= 1 || projected.along >= total - 1;
  return projected.offset <=
    (atEnd ? MAX_TERMINUS_OFFSET_METRES : MAX_STOP_OFFSET_METRES)
    ? pointAtDistance(shape.path, shape.cum, projected.along)
    : null;
}

// One entry per (shape, stop) or (shape, leg): ~100 tram shapes × ~70 legs, so these settle in the low
// thousands. The cap is a guard against an unexpected key explosion, not a working limit.
const CACHE_CAP = 20_000;

/** A stop's own foot on a shape — where the line passes it. Cached per (shape, stop) because the answer
 *  is static — the stops don't move and neither does the polyline — while the callers ask it of every
 *  tram on every position refresh. */
const footCache = new Map<string, Point | null>();

export function footOnShape(
  shapeId: string | null,
  stopNo: number,
  stop: StopPoint,
): Point | null {
  if (!shapeId) return null;
  const key = `${shapeId}|${stopNo}`;
  const hit = footCache.get(key);
  if (hit !== undefined) return hit;
  const value = snapToShape(shapeId, {
    latitude: stop.lat,
    longitude: stop.lon,
  });
  if (footCache.size >= CACHE_CAP) footCache.clear();
  footCache.set(key, value);
  return value;
}

/** Where this leg sits on the tram's own shape: the along-distance of the stop behind it and the length
 *  of the leg from there.
 *
 *  Cached per (shape, leg) for the same reason as the feet: projecting two stops onto a 2,000-point
 *  shape on every refresh would be ~1.6M distance tests; with this it is a binary search. A DECLINED leg
 *  is cached as null too — the geometry will not start explaining it later in the process's life.
 *
 *  Keyed on the stops rather than the tram, so every tram on the same route shares the entry. */
type ShapeLeg = { cum: number[]; from: number; metres: number; path: Point[] };
const legCache = new Map<string, ShapeLeg | null>();

function legOnShape(
  shapeId: string,
  fromStopNo: number,
  toStopNo: number,
  from: StopPoint,
  to: StopPoint,
): ShapeLeg | null {
  const key = `${shapeId}|${fromStopNo}|${toStopNo}`;
  const hit = legCache.get(key);
  if (hit !== undefined) return hit;
  const shape = shapePath(shapeId);
  let value: ShapeLeg | null = null;
  if (shape) {
    const placed = legAlongPath(
      shape.path,
      shape.cum,
      { latitude: from.lat, longitude: from.lon },
      { latitude: to.lat, longitude: to.lon },
      MAX_LEG_METRES,
    );
    if (placed)
      value = {
        path: shape.path,
        cum: shape.cum,
        from: placed.from,
        metres: placed.metres,
      };
  }
  if (legCache.size >= CACHE_CAP) legCache.clear();
  legCache.set(key, value);
  return value;
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** A tram `progress` of the way along the leg between two stops, walked ALONG THE LINE rather than
 *  across the chord between them.
 *
 *  The chord is wrong wherever the track isn't straight: it cuts the corner at Haymarket, crosses Royal
 *  Park rather than following Royal Park station's curve, and on the Bourke St hook puts the marker
 *  inside the block. The tram runs on a polyline the store already holds, so the same fraction of the
 *  leg is walked along that instead — and the polyline's own tangent is then the bearing, exactly,
 *  rather than the chord's average of a curve.
 *
 *  Null when the shape cannot explain the leg, which is the caller's signal to fall back to the chord
 *  (and to snapToShape it). */
export function placeOnShape(
  shapeId: string | null,
  leg: {
    from: StopPoint;
    fromStopNo: number;
    progress: number;
    to: StopPoint;
    toStopNo: number;
  },
): { bearing: number; latitude: number; longitude: number } | null {
  if (!shapeId) return null;
  const placed = legOnShape(
    shapeId,
    leg.fromStopNo,
    leg.toStopNo,
    leg.from,
    leg.to,
  );
  if (!placed) return null;
  const metres = placed.from + placed.metres * clamp01(leg.progress);
  const at = pointAtDistance(placed.path, placed.cum, metres);
  const heading = bearingAtDistance(placed.path, placed.cum, metres);
  return at && heading != null
    ? {
        latitude: at.latitude,
        longitude: at.longitude,
        bearing: ((Math.round(heading) % 360) + 360) % 360,
      }
    : null;
}
