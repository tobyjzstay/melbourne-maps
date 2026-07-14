// Pure geo helpers, shared by the server router and any client geometry needs.

export const toRad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversine(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
) {
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Initial bearing (degrees) from a to b. */
export function bearing(
  a: { lat: number; lon: number },
  b: { lat: number; lon: number },
) {
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

/** Smallest angle between two headings, 0 (straight) … 180 (full reversal). */
export function headingDiff(a: number, b: number) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Heading (deg, 0–360) of the shape's tangent nearest to `point`, taken in the
 * direction of increasing sequence — i.e. the direction the tram travels.
 *
 * The GTFS-R feed carries no bearing, so we infer it from route geometry:
 * find the polyline segment the vehicle sits closest to and return that
 * segment's bearing. `path` must be ordered by shape_pt_sequence.
 *
 * Distances use a local equirectangular approximation (longitude scaled by
 * cos(lat)) — accurate at city scale and far cheaper than haversine per segment.
 */
export function bearingAlongShape(
  point: { lat: number; lon: number },
  path: { lat: number; lon: number }[],
): number | null {
  if (path.length < 2) return null;
  const cosLat = Math.cos(toRad(point.lat));
  const px = point.lon * cosLat;
  const py = point.lat;

  let best = Infinity;
  let bestIdx = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const ax = path[i].lon * cosLat;
    const ay = path[i].lat;
    const bx = path[i + 1].lon * cosLat;
    const by = path[i + 1].lat;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    const d = (px - cx) ** 2 + (py - cy) ** 2;
    if (d < best) {
      best = d;
      bestIdx = i;
    }
  }
  return (bearing(path[bestIdx], path[bestIdx + 1]) + 360) % 360;
}


export type Cardinal = "N" | "E" | "S" | "W";

/** Snap a 0–360 heading to the nearest cardinal direction. */
export function toCardinal(heading: number): Cardinal {
  const h = ((heading % 360) + 360) % 360;
  if (h >= 315 || h < 45) return "N";
  if (h < 135) return "E";
  if (h < 225) return "S";
  return "W";
}
