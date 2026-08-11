// Hand-rolled 2D hull geometry for rail-station clusters (no geometry lib is available). Points are
// [lng, lat]. Used by app/clusters.tsx to draw a rounded shaded blob around a station's platforms.

export type Pt = [number, number];

// Convex hull via Andrew's monotone chain. Returns the hull vertices (counter-clockwise), with no
// repeated first point. Fewer than 3 points → returns them as-is.
export function convexHull(points: Pt[]): Pt[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o: Pt, a: Pt, b: Pt) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Pt[] = [];
  for (const p of pts) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0
    )
      lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0
    )
      upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

// A rounded blob enclosing every input point with a margin: each point is expanded into a ring of
// `segments` points at radius (lngRadius, latRadius), then the whole cloud is convex-hulled — so the
// result pads outward and rounds the corners. Returns a closed ring (first point repeated) for use
// as a GeoJSON Polygon's outer ring. lngRadius should already be scaled by cos(lat).
export function bufferedHull(
  points: Pt[],
  lngRadius: number,
  latRadius: number,
  segments = 16,
): Pt[] {
  const cloud: Pt[] = [];
  for (const [lng, lat] of points) {
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * 2 * Math.PI;
      cloud.push([
        lng + lngRadius * Math.cos(a),
        lat + latRadius * Math.sin(a),
      ]);
    }
  }
  const hull = convexHull(cloud);
  if (hull.length) hull.push(hull[0]);
  return hull;
}

// Chaikin corner-cutting on a closed ring → a smooth curve: each iteration replaces every vertex
// with two points 1/4 and 3/4 along its edges, rounding all corners. 2 iterations reads as smooth
// at map scale. Input/output are closed rings (first point repeated).
export function smoothClosed(ring: Pt[], iterations = 2): Pt[] {
  const isClosed =
    ring.length > 1 &&
    ring[0][0] === ring[ring.length - 1][0] &&
    ring[0][1] === ring[ring.length - 1][1];
  let pts = isClosed ? ring.slice(0, -1) : ring.slice();
  if (pts.length < 3) return ring;
  for (let it = 0; it < iterations; it++) {
    const next: Pt[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      next.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      next.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    pts = next;
  }
  pts.push(pts[0]);
  return pts;
}
