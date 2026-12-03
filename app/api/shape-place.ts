import { processShared } from "@/app/lib/process-shared";
import { registerMap } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import {
  bearingAtDistance,
  legAlongPath,
  MAX_STOP_OFFSET_METRES,
  pointAtDistance,
  projectOnPath,
} from "@/app/lib/along-shape";
import type { Point } from "@/app/lib/geo";
import { shapePath } from "./util";

// Putting a tram on the line it runs on, rather than beside it. Shared by the live sweep (tram-sweep.ts)
// and the archive replay (history-sweep.ts), which can't share state but must agree on geometry: before
// this, 160 of 347 replayed trams sat over 5 m off their line (up to 65 m), against 0 of 262 live.

export type StopPoint = { lat: number; lon: number };

/** Adjacent tram stops are a few hundred metres apart, so a far longer leg isn't really one: a stale
 *  plan, a bad coordinate, or a tram that changed run between sweeps. */
export const MAX_LEG_METRES = 1500;

/** How far off its shape a point may sit and still be snapped, where the foot is the polyline's own end.
 *  A terminus is where the line legitimately stops short of the stop: route 30's outbound shape begins
 *  41.5 m from the Central Pier stop record (tram 6055 was drawn just past the 40 m interior limit).
 *
 *  Interior feet keep that limit, where a large offset means the wrong variant or lap of a loop. 6055
 *  was the only tram of 242 more than 10 m off its shape. */
const MAX_TERMINUS_OFFSET_METRES = 120;

/** Null when the shape can't explain the point, leaving the caller with the position it already had. */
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

// ~100 tram shapes × ~70 legs settle in the low thousands; the cap guards against a key explosion.
const CACHE_CAP = 20_000;

/** Cached per (shape, stop): the answer is static, and callers ask it of every tram on every refresh. */
const footCache = processShared(
  "shape-place:v1",
  "footCache",
  () => new Map<string, Point | null>(),
);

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

/** Cached per (shape, leg), shared by every tram on the route: projecting two stops onto a 2,000-point
 *  shape every refresh would be ~1.6M distance tests. A declined leg is cached as null too; the geometry
 *  won't start explaining it later. */
type ShapeLeg = { cum: number[]; from: number; metres: number; path: Point[] };
const legCache = processShared(
  "shape-place:v1",
  "legCache",
  () => new Map<string, ShapeLeg | null>(),
);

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

/** A tram `progress` of the way along the leg between two stops, walked along the line rather than
 *  across the chord, which cuts corners wherever the track curves (Haymarket, Royal Park, the Bourke St
 *  hook). The polyline's own tangent is then the bearing.
 *
 *  Null when the shape can't explain the leg: the caller falls back to the chord (and snapToShape). */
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

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  footCache.clear();
  legCache.clear();
});

// Sizes for /api/debug/memory.
registerMap("shape-place.footCache", footCache);
registerMap("shape-place.legCache", legCache);
