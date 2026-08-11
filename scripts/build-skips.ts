/**
 * Build the `skips` table: for each (route_id, direction), the stops an express/limited
 * pattern passes without stopping, per "shortcut" edge.
 *
 * Algorithm (see the derivation in the timeline design):
 *  1. Per (route_id, direction) build a directed graph over STATIONS (platforms collapsed via
 *     parent_station): edge u→v = "immediately followed by" across every stopping pattern.
 *  2. A "skip edge" is a direct edge u→v for which a longer alternate path u⇝v exists through
 *     other stations — the intermediate stations are skip candidates.
 *  3. Geometry filter: keep only candidates within EPS_M of the express's own shape between u and v.
 *     This separates a true skip (express runs the same tracks, passes the platforms) from a
 *     different routing (e.g. the City Loop tunnel), which is dropped.
 *
 * Static, so precomputed here rather than at request time.
 *   tsx scripts/build-skips.ts        (or: pnpm migrate:skips)
 */
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "../app/api/gtfs-data";

const EPS_M = 200; // a skipped platform must lie within this of the express path (else: different routing)

const db = new DatabaseSync(DB_PATH); // read-write
const started = Date.now();

// ─── Stops (platform → station via parent_station) + coords ──────────────────
type StopRow = {
  name: string;
  parent: string | null;
  lat: number | null;
  lon: number | null;
};
const stops = new Map<string, StopRow>();
for (const r of db
  .prepare(
    "SELECT stop_id, stop_name, parent_station, stop_lat, stop_lon FROM stops",
  )
  .all() as Array<{
  stop_id: string;
  stop_name: string | null;
  parent_station: string | null;
  stop_lat: number | null;
  stop_lon: number | null;
}>)
  stops.set(r.stop_id, {
    name: r.stop_name ?? r.stop_id,
    parent: r.parent_station,
    lat: r.stop_lat,
    lon: r.stop_lon,
  });

const norm = (id: string): string => stops.get(id)?.parent ?? id; // platform → station

const coordCache = new Map<string, [number, number] | null>();
function ncoord(nid: string): [number, number] | null {
  const hit = coordCache.get(nid);
  if (hit !== undefined) return hit;
  let s = stops.get(nid);
  if (!s || s.lat == null)
    for (const v of stops.values())
      if (v.parent === nid && v.lat != null) {
        s = v;
        break;
      }
  const c: [number, number] | null =
    s && s.lat != null ? [s.lat, s.lon!] : null;
  coordCache.set(nid, c);
  return c;
}

const geomCache = new Map<number, [number, number][]>();
function geom(idx: number): [number, number][] {
  const hit = geomCache.get(idx);
  if (hit) return hit;
  const row = db
    .prepare("SELECT coords FROM geometries WHERE idx = ?")
    .get(idx) as { coords: string } | undefined;
  const flat: number[] = row ? JSON.parse(row.coords) : [];
  const pts: [number, number][] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]); // [lat, lon]
  geomCache.set(idx, pts);
  return pts;
}

// ─── Graph + skip detection ──────────────────────────────────────────────────
type Pattern = { stops: string[]; geomIdx: number };

const patternsStmt = db.prepare(
  `SELECT pattern, MIN(trip_id) trip_id, MIN(geom_idx) geom_idx FROM shapes
   WHERE route_id=? AND direction=? AND pattern IS NOT NULL AND pattern>=0 AND trip_id IS NOT NULL GROUP BY pattern`,
);
const tripStopsStmt = db.prepare(
  "SELECT stop_id FROM stop_times WHERE trip_id=? ORDER BY stop_sequence",
);

function patternsFor(routeId: string, direction: number): Pattern[] {
  return (
    patternsStmt.all(routeId, direction) as Array<{
      trip_id: string;
      geom_idx: number;
    }>
  ).map((r) => {
    const raw = (
      tripStopsStmt.all(r.trip_id) as Array<{ stop_id: string }>
    ).map((x) => norm(x.stop_id));
    return {
      stops: raw.filter((id, i) => id !== raw[i - 1]),
      geomIdx: r.geom_idx,
    }; // collapse consecutive same-station
  });
}

function buildGraph(patterns: Pattern[]) {
  const next = new Map<string, Set<string>>();
  const nodes = new Set<string>();
  const edgeGeom = new Map<string, number>();
  for (const p of patterns) {
    for (const s of p.stops) nodes.add(s);
    for (let i = 0; i < p.stops.length - 1; i++) {
      const u = p.stops[i],
        v = p.stops[i + 1];
      (next.get(u) ?? next.set(u, new Set()).get(u)!).add(v);
      edgeGeom.set(`${u}\t${v}`, p.geomIdx);
    }
  }
  return { next, nodes, edgeGeom };
}

function topoOrder(
  next: Map<string, Set<string>>,
  nodes: Set<string>,
): string[] | null {
  const indeg = new Map([...nodes].map((n) => [n, 0]));
  for (const vs of next.values())
    for (const v of vs) indeg.set(v, indeg.get(v)! + 1);
  const q = [...nodes].filter((n) => indeg.get(n) === 0);
  const order: string[] = [];
  while (q.length) {
    const u = q.shift()!;
    order.push(u);
    for (const v of next.get(u) ?? []) {
      indeg.set(v, indeg.get(v)! - 1);
      if (indeg.get(v) === 0) q.push(v);
    }
  }
  return order.length === nodes.size ? order : null;
}

// Longest alternate path u⇝v over the DAG, excluding the direct u→v edge; ordered intermediates or null.
function longestAltPath(
  next: Map<string, Set<string>>,
  order: string[],
  u: string,
  v: string,
): string[] | null {
  const best = new Map<string, { len: number; prev: string | null }>([
    [u, { len: 0, prev: null }],
  ]);
  for (const x of order) {
    const bx = best.get(x);
    if (!bx) continue;
    for (const w of next.get(x) ?? []) {
      if (x === u && w === v) continue;
      const cand = bx.len + 1;
      if (!best.has(w) || cand > best.get(w)!.len)
        best.set(w, { len: cand, prev: x });
    }
  }
  const bv = best.get(v);
  if (!bv || bv.len < 2) return null;
  const path: string[] = [];
  for (let c: string | null = v; c !== null; c = best.get(c)!.prev)
    path.unshift(c);
  return path.slice(1, -1);
}

// Project [lat,lon] onto polyline; { dist(m to line), along(m to projection) }.
function project(lat: number, lon: number, pts: [number, number][]) {
  const s = Math.cos((lat * Math.PI) / 180) * 111320,
    my = 111320;
  const mx = (lo: number) => lo * s,
    mY = (la: number) => la * my;
  const px = mx(lon),
    py = mY(lat);
  let best = { dist: Infinity, along: 0 },
    cum = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = mx(pts[i][1]),
      ay = mY(pts[i][0]),
      bx = mx(pts[i + 1][1]),
      by = mY(pts[i + 1][0]);
    const dx = bx - ax,
      dy = by - ay,
      L2 = dx * dx + dy * dy;
    let t = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
    t = Math.max(0, Math.min(1, t));
    const cx = ax + t * dx,
      cy = ay + t * dy,
      d = Math.hypot(px - cx, py - cy),
      segLen = Math.sqrt(L2);
    if (d < best.dist) best = { dist: d, along: cum + t * segLen };
    cum += segLen;
  }
  return best;
}

// Keep skipped stations that physically lie on the express path between u and v.
function geoFilter(
  u: string,
  v: string,
  skipped: string[],
  geomIdx: number,
): string[] {
  const pts = geom(geomIdx);
  const cu = ncoord(u),
    cv = ncoord(v);
  if (pts.length < 2 || !cu || !cv) return skipped; // no geometry to judge — keep (rare)
  const au = project(cu[0], cu[1], pts).along,
    av = project(cv[0], cv[1], pts).along;
  const lo = Math.min(au, av) - EPS_M,
    hi = Math.max(au, av) + EPS_M;
  return skipped.filter((w) => {
    const c = ncoord(w);
    if (!c) return true;
    const pr = project(c[0], c[1], pts);
    return pr.dist <= EPS_M && pr.along >= lo && pr.along <= hi;
  });
}

// ─── Run ─────────────────────────────────────────────────────────────────────
db.exec("DROP TABLE IF EXISTS skips");
db.exec(`CREATE TABLE skips (
  route_id TEXT NOT NULL, direction INTEGER NOT NULL,
  from_stop TEXT NOT NULL, to_stop TEXT NOT NULL,
  skipped TEXT NOT NULL,
  PRIMARY KEY (route_id, direction, from_stop, to_stop)
)`);
const insert = db.prepare(
  "INSERT OR REPLACE INTO skips (route_id, direction, from_stop, to_stop, skipped) VALUES (?, ?, ?, ?, ?)",
);

const rd = db
  .prepare(
    "SELECT DISTINCT route_id, direction FROM shapes WHERE pattern IS NOT NULL AND pattern>=0 AND direction IS NOT NULL",
  )
  .all() as Array<{ route_id: string; direction: number }>;

let routes = 0,
  edges = 0,
  cycles = 0;
db.exec("BEGIN");
for (const { route_id, direction } of rd) {
  routes++;
  const patterns = patternsFor(route_id, direction);
  const { next, nodes, edgeGeom } = buildGraph(patterns);
  const order = topoOrder(next, nodes);
  if (!order) {
    cycles++;
    continue;
  } // cyclic (loop/one-way pair with a genuine cycle) — skip; rare
  for (const [u, vs] of next)
    for (const v of vs) {
      const inter = longestAltPath(next, order, u, v);
      if (!inter?.length) continue;
      const kept = geoFilter(u, v, inter, edgeGeom.get(`${u}\t${v}`)!);
      if (kept.length) {
        insert.run(route_id, direction, u, v, JSON.stringify(kept));
        edges++;
      }
    }
}
db.exec("COMMIT");
db.exec(
  "CREATE INDEX IF NOT EXISTS idx_skips_route_dir ON skips(route_id, direction)",
);
db.close();

console.info(
  `Built skips: ${edges} skip edges across ${routes} route/direction pairs (${cycles} cyclic skipped) in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
);
