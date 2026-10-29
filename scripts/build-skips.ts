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
import type { Stop } from "@/types/stop";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";
const EPS_M = 200; // a skipped platform must lie within this of the express path (else: different routing)

/** Build the skips table and the variant merge groups. Called by scripts/ingest-gtfs.ts at the end of a
 *  run — shapes.kind depends on this now, so it must not be a separate step anyone can forget — and
 *  runnable standalone against an existing DB (see the CLI block below). */
export function buildSkips(db: DatabaseSync): {
  cycles: number;
  edges: number;
  merged: number;
  routes: number;
  seconds: number;
} {

  const started = Date.now();

  // ─── Stops (platform → station via parent_station) + coords ──────────────────
  type StopRow = {
    lat: number | null;
    lon: number | null;
    name: string;
    parent: string | null;
  };
  const stops = new Map<string, StopRow>();
  for (const r of db
    .prepare("SELECT stop_id, parent_station, json FROM stops")
    .all() as Array<{
    json: string;
    parent_station: string | null;
    stop_id: string;
  }>) {
    // Name and coords come from the blob — the stop_name/stop_lat/stop_lon columns are gone. This pass
    // works on stations, where the blob's name matches the feed's; they only differ on tram stops.
    const stop = JSON.parse(r.json) as Stop;
    stops.set(r.stop_id, {
      name: stop.name ?? r.stop_id,
      parent: r.parent_station,
      lat: stop.lat ?? null,
      lon: stop.lon ?? null,
    });
  }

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
  type Pattern = {
    geomIdx: number;
    headsign: string;
    pattern: number;
    stops: string[];
  };

  const patternsStmt = db.prepare(
    `SELECT pattern, MIN(trip_id) trip_id, MIN(geom_idx) geom_idx FROM shapes
     WHERE route_id=? AND direction=? AND pattern IS NOT NULL AND pattern>=0 AND trip_id IS NOT NULL GROUP BY pattern`,
  );
  const tripStopsStmt = db.prepare(
    "SELECT stop_id FROM stop_times WHERE trip_id=? ORDER BY stop_sequence",
  );
  const headsignStmt = db.prepare("SELECT headsign FROM trips WHERE trip_id=?");

  function patternsFor(routeId: string, direction: number): Pattern[] {
    return (
      patternsStmt.all(routeId, direction) as Array<{
        geom_idx: number;
        pattern: number;
        trip_id: string;
      }>
    ).map((r) => {
      const raw = (
        tripStopsStmt.all(r.trip_id) as Array<{ stop_id: string }>
      ).map((x) => norm(x.stop_id));
      const hs = (
        headsignStmt.get(r.trip_id) as { headsign?: string } | undefined
      )?.headsign;
      return {
        pattern: r.pattern,
        stops: raw.filter((id, i) => id !== raw[i - 1]), // collapse consecutive same-station
        geomIdx: r.geom_idx,
        headsign: hs ?? "",
      };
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

  // merge_group: variants (patterns) that traverse the same physical path (stops WITH skips reinserted)
  // AND share a headsign collapse to one variant. Stored as the lowest pattern id in the group (NULL when
  // a pattern merges with nothing — the client then falls back to `pattern`). Global pattern ids mean two
  // route_ids reissuing the same pattern get the same merge_group. Column may pre-exist (fresh ingest).
  try {
    db.exec("ALTER TABLE shapes ADD COLUMN merge_group INTEGER");
  } catch {
    // already present
  }
  db.exec("UPDATE shapes SET merge_group=NULL");
  const setMerge = db.prepare(
    "UPDATE shapes SET merge_group=? WHERE route_id=? AND direction=? AND pattern=?",
  );

  const rd = db
    .prepare(
      "SELECT DISTINCT route_id, direction FROM shapes WHERE pattern IS NOT NULL AND pattern>=0 AND direction IS NOT NULL",
    )
    .all() as Array<{ direction: number; route_id: string }>;

  let routes = 0,
    edges = 0,
    cycles = 0,
    merged = 0;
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

    // Detect skips per edge, keeping a lookup so a pattern's full physical path can be reconstructed.
    const skipMap = new Map<string, string[]>();
    for (const [u, vs] of next)
      for (const v of vs) {
        const inter = longestAltPath(next, order, u, v);
        if (!inter?.length) continue;
        const kept = geoFilter(u, v, inter, edgeGeom.get(`${u}\t${v}`)!);
        if (kept.length) {
          skipMap.set(`${u}\t${v}`, kept);
          insert.run(route_id, direction, u, v, JSON.stringify(kept));
          edges++;
        }
      }

    // Group patterns by (headsign, full physical path). Full path = stopped stations with skipped
    // stations reinserted between each consecutive pair. Groups of ≥2 get a shared merge_group.
    const groups = new Map<string, Array<{ pattern: number; stops: number }>>();
    for (const p of patterns) {
      if (p.stops.length < 1) continue;
      const full: string[] = [];
      for (let i = 0; i < p.stops.length - 1; i++) {
        full.push(p.stops[i]);
        const sk = skipMap.get(`${p.stops[i]}\t${p.stops[i + 1]}`);
        if (sk) full.push(...sk);
      }
      full.push(p.stops[p.stops.length - 1]);
      const key = `${p.headsign}${full.join("")}`;
      (groups.get(key) ?? groups.set(key, []).get(key)!).push({
        pattern: p.pattern,
        stops: p.stops.length,
      });
    }
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      // merge_group = the "all-stops" member: the pattern stopping at the most stations (ties → lowest
      // pattern id). Doubles as the group key AND the canonical representative — its stop_times cover
      // every stop in the merged variant, so the timeline shows them all, not an express's skips.
      let canon = members[0];
      for (const m of members)
        if (
          m.stops > canon.stops ||
          (m.stops === canon.stops && m.pattern < canon.pattern)
        )
          canon = m;
      for (const m of members)
        setMerge.run(canon.pattern, route_id, direction, m.pattern);
      merged++;
    }
  }
  db.exec("COMMIT");
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_skips_route_dir ON skips(route_id, direction)",
  );

    return { cycles, edges, merged, routes, seconds: (Date.now() - started) / 1000 };

}

// CLI: run directly against the built DB.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH); // read-write
  const r = buildSkips(db);
  db.close();
  console.info(
    `Built skips: ${r.edges} skip edges, ${r.merged} variant merge groups across ${r.routes} route/direction pairs (${r.cycles} cyclic skipped) in ${r.seconds.toFixed(1)}s.`,
  );
}
