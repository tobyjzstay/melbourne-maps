import { COORDS_PER_POINT, type ShapePath } from "@/types/shape";

export enum Bearing {
  North = "North",
  East = "East",
  South = "South",
  West = "West",
  NorthEast = "Northeast",
  SouthEast = "Southeast",
  SouthWest = "Southwest",
  NorthWest = "Northwest",
}

export type Cardinal = (typeof CARDINAL)[number];
export type Intercardinal = (typeof INTERCARDINAL)[number];
export type Point = { latitude: number; longitude: number };

// Decimal places we serialise coordinates at everywhere on the wire — polyline ticks and live vehicle
// positions alike. 6 dp is ~0.11 m, finer than GPS, so it's lossless in practice while trimming the
// incompressible trailing digits of full float64s off the payload.
export const COORD_DP = 6;
const COORD_FACTOR = 10 ** COORD_DP;
export const roundCoord = (n: number): number =>
  Math.round(n * COORD_FACTOR) / COORD_FACTOR;

const CARDINAL = [
  Bearing.North,
  Bearing.East,
  Bearing.South,
  Bearing.West,
] as const;
const INTERCARDINAL = [
  Bearing.NorthEast,
  Bearing.SouthEast,
  Bearing.SouthWest,
  Bearing.NorthWest,
] as const;

const EARTH_RADIUS_METERS = 6371000;

export function bearing(pointA: Point, pointB: Point) {
  const dLon = toRadians(pointB.longitude - pointA.longitude);
  const y = Math.sin(dLon) * Math.cos(toRadians(pointB.latitude));
  const x =
    Math.cos(toRadians(pointA.latitude)) *
      Math.sin(toRadians(pointB.latitude)) -
    Math.sin(toRadians(pointA.latitude)) *
      Math.cos(toRadians(pointB.latitude)) *
      Math.cos(dLon);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

export function bearingDiff(bearingA: number, bearingB: number) {
  const d = Math.abs(bearingA - bearingB) % 360;
  return d > 180 ? 360 - d : d;
}

export function bearingAlongShape(point: Point, path: Point[]): number | null {
  if (path.length < 2) return null;

  const { latitude, longitude } = point;
  const latitudeScale = Math.cos(toRadians(latitude));

  const projectedPointX = longitude * latitudeScale;
  const projectedPointY = latitude;

  let closestDistanceSquared = Infinity;
  let closestSegmentIndex = 0;

  for (let index = 0; index < path.length - 1; index++) {
    const startPointX = path[index].longitude * latitudeScale;
    const startPointY = path[index].latitude;

    const endPointX = path[index + 1].longitude * latitudeScale;
    const endPointY = path[index + 1].latitude;

    const segmentDeltaX = endPointX - startPointX;
    const segmentDeltaY = endPointY - startPointY;

    const segmentLengthSquared =
      segmentDeltaX * segmentDeltaX + segmentDeltaY * segmentDeltaY;

    let projectionRatio =
      segmentLengthSquared === 0
        ? 0
        : ((projectedPointX - startPointX) * segmentDeltaX +
            (projectedPointY - startPointY) * segmentDeltaY) /
          segmentLengthSquared;

    projectionRatio = Math.max(0, Math.min(1, projectionRatio));

    const closestPointX = startPointX + projectionRatio * segmentDeltaX;
    const closestPointY = startPointY + projectionRatio * segmentDeltaY;

    const distanceSquared =
      (projectedPointX - closestPointX) ** 2 +
      (projectedPointY - closestPointY) ** 2;

    if (distanceSquared < closestDistanceSquared) {
      closestDistanceSquared = distanceSquared;
      closestSegmentIndex = index;
    }
  }

  return (
    (bearing(path[closestSegmentIndex], path[closestSegmentIndex + 1]) + 360) %
    360
  );
}

export function haversine(pointA: Point, pointB: Point) {
  const { latitude: latitudeA, longitude: longitudeA } = pointA;
  const { latitude: latitudeB, longitude: longitudeB } = pointB;

  const latitudeDelta = toRadians(latitudeB - latitudeA);
  const longitudeDelta = toRadians(longitudeB - longitudeA);

  const haversineValue =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(latitudeA)) *
      Math.cos(toRadians(latitudeB)) *
      Math.sin(longitudeDelta / 2) ** 2;

  const angularDistance =
    2 * Math.atan2(Math.sqrt(haversineValue), Math.sqrt(1 - haversineValue));

  return EARTH_RADIUS_METERS * angularDistance;
}

export const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

export function toCardinal(bearing: number): Cardinal;
export function toCardinal(
  bearing: number,
  intercardinal: true,
): Cardinal | Intercardinal;
export function toCardinal(
  bearing: number,
  intercardinal = false,
): Cardinal | Intercardinal {
  const normalizedBearing = ((bearing % 360) + 360) % 360;

  return intercardinal
    ? INTERCARDINAL[Math.floor((normalizedBearing + 22.5) / 45) % 8]
    : CARDINAL[Math.floor((normalizedBearing + 45) / 90) % 4];
}

export function closestPointOnShape(point: Point, path: Point[]): Point | null {
  if (path.length === 0) return null;
  if (path.length === 1) return path[0];

  const latitudeScale = Math.cos(toRadians(point.latitude));
  const px = point.longitude * latitudeScale;
  const py = point.latitude;

  let best: Point | null = null;
  let bestDistanceSquared = Infinity;
  for (let index = 0; index < path.length - 1; index++) {
    const ax = path[index].longitude * latitudeScale;
    const ay = path[index].latitude;
    const bx = path[index + 1].longitude * latitudeScale;
    const by = path[index + 1].latitude;

    const dx = bx - ax;
    const dy = by - ay;
    const lengthSquared = dx * dx + dy * dy;
    let t =
      lengthSquared === 0
        ? 0
        : ((px - ax) * dx + (py - ay) * dy) / lengthSquared;
    t = Math.max(0, Math.min(1, t));

    const cx = ax + t * dx;
    const cy = ay + t * dy;
    const distanceSquared = (px - cx) ** 2 + (py - cy) ** 2;
    if (distanceSquared < bestDistanceSquared) {
      bestDistanceSquared = distanceSquared;
      best = { latitude: cy, longitude: cx / latitudeScale };
    }
  }
  return best;
}

export function shapeBounds(
  path: ShapePath,
): [[number, number], [number, number]] | null {
  let minLng = Infinity,
    maxLng = -Infinity,
    minLat = Infinity,
    maxLat = -Infinity;
  // Lat and lon alternate (see ShapePath), so this walks the array two at a time rather than reading
  // properties off a point object.
  for (let i = 0; i < path.length; i += COORDS_PER_POINT) {
    const lat = path[i];
    const lon = path[i + 1];
    if (lon < minLng) minLng = lon;
    if (lon > maxLng) maxLng = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  if (!isFinite(minLng)) return null;
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

// Metres per pixel at zoom 0 on the equator: the earth's circumference over MapLibre's 512px tile. The
// scale at any zoom and latitude is this, times cos(latitude), over 2^zoom.
const METRES_PER_PIXEL_Z0 = 40075016.686 / 512;

/** The highest zoom at which `metres` of ground still fits inside `pixels` of screen, at this latitude.
 *
 *  Web Mercator stretches with latitude — a metre covers more pixels the further from the equator you
 *  are — so the same span needs a lower zoom in Melbourne than in Nairobi. Infinity when there is no
 *  span to fit, so a caller taking the minimum across axes is never bound by an axis with nothing on it.
 *
 *  Exists because map.cameraForBounds cannot be trusted for this: it ADDS the map's current transform
 *  padding to the padding you give it, so the answer depends on what was last fitted. See the pair fit
 *  in useVehicleFollow. */
export function zoomToFitSpan(
  metres: number,
  pixels: number,
  latitude: number,
): number {
  if (metres <= 0) return Infinity;
  const scale = METRES_PER_PIXEL_Z0 * Math.cos(toRadians(latitude));
  return Math.log2((scale * pixels) / metres);
}

/** How far a reported fix sits ALONG the direction a tram was travelling, and how far to the SIDE of it.
 *
 *  The split is the whole point. Along-track is a statement about progress — the tram is early or late
 *  by this many metres — and is the only part worth converting into time. Sideways is a statement about
 *  whether the fix is describing this street at all: a few metres is the width of the road, a hundred is
 *  another route. Measuring the raw distance between the two points would mix them and read a fix parked
 *  beside the track as being late.
 *
 *  Flat-earth, like haversine above: over the length of a tram leg the error is centimetres.
 *
 *  Shared by the live sweep (measureResidual) and the archive replay, which have to reach the same
 *  verdict about the same fix or the map disagrees with itself between now and ten minutes ago. */
export function alongAcross(
  past: { bearing: number; lat: number; lon: number },
  fix: { lat: number; lon: number },
): { across: number; along: number } {
  const north = (past.lat - fix.lat) * METRES_PER_DEGREE;
  const east =
    (past.lon - fix.lon) *
    METRES_PER_DEGREE *
    Math.cos((past.lat * Math.PI) / 180);
  const heading = (past.bearing * Math.PI) / 180;
  return {
    along: north * Math.cos(heading) + east * Math.sin(heading),
    across: Math.abs(-north * Math.sin(heading) + east * Math.cos(heading)),
  };
}

/** Metres per degree of latitude. */
const METRES_PER_DEGREE = 111_320;

/**
 * Is a point inside these bounds, grown by `fraction` of each span but never by less than
 * `minMetres`?
 *
 * THE FLOOR IS THE POINT. This is the marker layer's culling test, and a culled marker is unmounted:
 * when it comes back it is a NEW marker, created at its current position, so it cannot glide — it
 * appears. A fraction-of-the-viewport margin hides that only while the viewport is big. Zoomed in, 25%
 * of the span is a few tens of metres, which is less than a vehicle covers between polls, so a vehicle
 * could be outside the padded box on one poll and well inside the VISIBLE box on the next: it popped
 * into the middle of the map instead of gliding in from the edge, and vanished the same way leaving.
 *
 * The floor is in metres, so it is a claim about how far a vehicle can travel in one poll rather than
 * about zoom. It only binds when a span is under `minMetres / fraction` across — i.e. zoomed into a
 * few streets, where whatever extra markers it mounts are few.
 */
export function inPaddedBounds(
  point: Point,
  bounds: { east: number; north: number; south: number; west: number },
  { fraction, minMetres }: { fraction: number; minMetres: number },
): boolean {
  const { east, north, south, west } = bounds;
  const padLatMin = minMetres / METRES_PER_DEGREE;
  // A degree of longitude shrinks with latitude, so the same metres are more degrees further from the
  // equator. Clamped so a near-polar bound cannot divide by ~0 — irrelevant for Melbourne, but this is
  // a general helper and an Infinity here would silently mount every marker on the map.
  const cosLat = Math.cos(toRadians((north + south) / 2));
  const padLonMin = padLatMin / Math.max(0.01, Math.abs(cosLat));
  const padLon = Math.max((east - west) * fraction, padLonMin);
  const padLat = Math.max((north - south) * fraction, padLatMin);
  return (
    point.longitude >= west - padLon &&
    point.longitude <= east + padLon &&
    point.latitude >= south - padLat &&
    point.latitude <= north + padLat
  );
}
