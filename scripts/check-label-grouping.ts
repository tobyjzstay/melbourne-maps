/** Corridors that LOOK shared but are not.
 *
 *  A combined route label ("12 96 109" in one chip) is emitted only where two routes carry the IDENTICAL
 *  vertex pair — see app/lib/route-labels.ts, which has no tolerance of any kind by design. So where the
 *  feed digitises one pair of tracks twice, a few metres apart, the map draws two lines and two chips for
 *  what is one corridor. This ranks those stretches by how much track each pair has like that, so the
 *  worst are the ones to hand-author into app/lib/shape-fixes.ts.
 *
 *  Reads data/gtfs.sqlite, i.e. AFTER the corrections are applied — the question is what is still
 *  unmerged, not what the feed shipped. Trams only: they are the mode that shares street track.
 *
 *    pnpm check:label-grouping */
import { DB_PATH } from "@/app/api/gtfs-data";
import { haversine, type Point } from "@/app/lib/geo";
import { DatabaseSync } from "node:sqlite";

// Two lines this close are the same track, not two of them: the widest genuine tram track pair in the
// network (two directions of one street) sits well beyond it, and a doubled corridor well within.
const NEAR_M = 6;
const CELL = 0.0002; // ~20 m

const db = new DatabaseSync(DB_PATH);
const rows = db
  .prepare(
    `SELECT s.shape_id, s.route_id, s.direction, r.short_name, g.coords
       FROM shapes s JOIN routes r ON r.route_id = s.route_id
       JOIN geometries g ON g.idx = s.geom_idx
      WHERE r.route_type = 0 AND s.is_main = 1`,
  )
  .all() as Array<{
  coords: string;
  direction: number;
  route_id: string;
  shape_id: string;
  short_name: string;
}>;

type Edge = { a: Point; b: Point; key: string; mid: Point; name: string };
const vk = (point: Point) => `${point.longitude},${point.latitude}`;
const sk = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

const edges: Edge[] = [];
const allKeys = new Map<string, Set<string>>(); // edge key → route names that have it
for (const row of rows) {
  const flat = JSON.parse(row.coords) as number[];
  const points: Point[] = [];
  for (let i = 0; i < flat.length; i += 2)
    points.push({ latitude: flat[i], longitude: flat[i + 1] });
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const key = sk(vk(a), vk(b));
    if (key.split("|")[0] === key.split("|")[1]) continue;
    (allKeys.get(key) ?? allKeys.set(key, new Set()).get(key)!).add(
      row.short_name,
    );
    edges.push({
      a,
      b,
      key,
      mid: {
        latitude: (a.latitude + b.latitude) / 2,
        longitude: (a.longitude + b.longitude) / 2,
      },
      name: row.short_name,
    });
  }
}

const cellOf = (point: Point) =>
  `${Math.round(point.latitude / CELL)},${Math.round(point.longitude / CELL)}`;
const grid = new Map<string, Edge[]>();
for (const edge of edges)
  (
    grid.get(cellOf(edge.mid)) ??
    grid.set(cellOf(edge.mid), []).get(cellOf(edge.mid))!
  ).push(edge);

function toSegment(p: Point, a: Point, b: Point) {
  const k = Math.cos((a.latitude * Math.PI) / 180);
  const xy = (q: Point) => [
    (q.longitude - a.longitude) * 111320 * k,
    (q.latitude - a.latitude) * 110540,
  ];
  const [px, py] = xy(p);
  const [bx, by] = xy(b);
  const l2 = bx * bx + by * by;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / l2));
  return Math.hypot(px - t * bx, py - t * by);
}

const pairs = new Map<string, { metres: number; sample: Point }>();
for (const edge of edges) {
  const [latCell, lonCell] = cellOf(edge.mid).split(",").map(Number);
  const length = haversine(edge.a, edge.b);
  let best: { gap: number; name: string } | null = null;
  for (let dLat = -1; dLat <= 1; dLat++)
    for (let dLon = -1; dLon <= 1; dLon++)
      for (const other of grid.get(`${latCell + dLat},${lonCell + dLon}`) ??
        []) {
        if (other.name === edge.name) continue;
        // Already grouped: this route's own edge is carried by the other route too.
        if (allKeys.get(edge.key)?.has(other.name)) continue;
        const gap = Math.max(
          toSegment(edge.a, other.a, other.b),
          toSegment(edge.b, other.a, other.b),
        );
        if (gap < NEAR_M && (!best || gap < best.gap))
          best = { gap, name: other.name };
      }
  if (!best) continue;
  const key = [edge.name, best.name].sort().join(" / ");
  const entry = pairs.get(key) ?? { metres: 0, sample: edge.mid };
  entry.metres += length;
  pairs.set(key, entry);
}

console.log(`tram main shapes: ${rows.length}, edges: ${edges.length}`);
console.log(`\nroute pairs drawn within ${NEAR_M} m without sharing vertices:`);
for (const [pair, entry] of [...pairs]
  .sort((a, b) => b[1].metres - a[1].metres)
  .slice(0, 25))
  console.log(
    `  ${pair.padEnd(12)} ${entry.metres.toFixed(0).padStart(6)} m   near ${entry.sample.latitude.toFixed(5)},${entry.sample.longitude.toFixed(5)}`,
  );
