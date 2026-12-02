// Hand-rolled 2D hull geometry for rail station blobs (no geometry lib available). Points are [lng,
// lat].

export type Pt = [number, number];

// Andrew's monotone chain. Counter-clockwise vertices, first point not repeated; fewer than 3 points
// are returned as-is.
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

// A rounded blob around every point with a margin: each point becomes a ring of `segments` points at
// (lngRadius, latRadius), then the cloud is hulled. Returns a closed ring (a GeoJSON Polygon outer
// ring). lngRadius should already be scaled by cos(lat).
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

// Chaikin corner-cutting on a closed ring: each iteration replaces every vertex with points 1/4 and
// 3/4 along its edges. Two iterations read as smooth at map scale.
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
