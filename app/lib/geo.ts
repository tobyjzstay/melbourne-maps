// Pure geo helpers, shared by the server router and any client geometry needs.
import { Shape } from "@/types/shapes";
import { Stop } from "@/types/stops";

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

/**
 * Returns stop_ids whose centroid lies within `thresholdM` metres of the given
 * shape, ordered from the route's start to its end.
 *
 * Uses a cosLat-scaled equirectangular approximation (same as bearingAlongShape)
 * with a bounding-box pre-filter so the O(stops × segments) inner loop only
 * runs on candidates near the route.
 */
export function stopsAlongShape(
  shapes: Shape[],
  stopMap: Map<string, Stop>,
  thresholdM = 80,
): string[] {
  if (shapes.length < 2 || stopMap.size === 0) return [];

  const path = shapes
    .slice()
    .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence);

  const midLat = (path[0].shape_pt_lat + path[path.length - 1].shape_pt_lat) / 2;
  const cosLat = Math.cos((midLat * Math.PI) / 180);
  const M_PER_DEG = 111_000;
  const thresh2 = (thresholdM / M_PER_DEG) ** 2;
  const margin = thresholdM / M_PER_DEG;

  // Bounding box in raw coords (lon margin expanded for cosLat).
  let minLat = path[0].shape_pt_lat, maxLat = minLat;
  let minLon = path[0].shape_pt_lon, maxLon = minLon;
  for (const p of path) {
    if (p.shape_pt_lat < minLat) minLat = p.shape_pt_lat;
    if (p.shape_pt_lat > maxLat) maxLat = p.shape_pt_lat;
    if (p.shape_pt_lon < minLon) minLon = p.shape_pt_lon;
    if (p.shape_pt_lon > maxLon) maxLon = p.shape_pt_lon;
  }
  minLat -= margin; maxLat += margin;
  minLon -= margin / cosLat; maxLon += margin / cosLat;

  // Pre-compute segments in cosLat-scaled space for reuse across stops.
  type Seg = { ax: number; ay: number; dx: number; dy: number; len2: number; segLen: number };
  const segs: Seg[] = [];
  let totalLen = 0;
  for (let i = 0; i < path.length - 1; i++) {
    const ax = path[i].shape_pt_lon * cosLat, ay = path[i].shape_pt_lat;
    const dx = path[i + 1].shape_pt_lon * cosLat - ax;
    const dy = path[i + 1].shape_pt_lat - ay;
    const len2 = dx * dx + dy * dy;
    const segLen = Math.sqrt(len2);
    segs.push({ ax, ay, dx, dy, len2, segLen });
    totalLen += segLen;
  }

  const hits: { id: string; t: number }[] = [];

  stopMap.forEach((stop, id) => {
    const lat = stop.stop_lat, lon = stop.stop_lon;
    if (lat == null || lon == null) return;
    if (stop.location_type === 1) return; // skip parent stations
    if (lat < minLat || lat > maxLat || lon < minLon || lon > maxLon) return;

    const px = lon * cosLat, py = lat;
    let minDist2 = Infinity, bestT = 0, cumLen = 0;

    for (const { ax, ay, dx, dy, len2, segLen } of segs) {
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
      const d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      if (d2 < minDist2) {
        minDist2 = d2;
        bestT = totalLen > 0 ? (cumLen + t * segLen) / totalLen : 0;
      }
      cumLen += segLen;
    }

    if (minDist2 <= thresh2) hits.push({ id, t: bestT });
  });

  return hits.sort((a, b) => a.t - b.t).map((h) => h.id);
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
