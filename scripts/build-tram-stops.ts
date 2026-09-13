// Offline builder for the GTFS-stop ↔ TramTracker-stop bridge. TramTracker uses its
// own StopNo (neither the GTFS nor PTV id), so we enumerate its stop directory (all
// tram routes × both directions), then match each stop to the nearest GTFS tram stop
// by coordinates. The result is written as a gzipped blob so /api/... can map
// TramTracker predictions to GTFS stops (and back) at runtime.
//
//   pnpm run generate:tram-stops
import { DB_PATH, TRAM_STOPS_PATH } from "@/app/api/gtfs-data";
import { getTramTrackerRouteStops, TtRouteStop } from "@/app/api/tramtracker";
import { haversine } from "@/app/lib/geo";
import { DatabaseSync } from "node:sqlite";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gzip = promisify(zlib.gzip);
const NAME_RADIUS_M = 200; // consider name/number matches within this radius
const NEAREST_FALLBACK_M = 50; // otherwise accept the nearest stop within this radius

type GtfsStop = {
  lat: number;
  lon: number;
  num: number | null;
  stopId: string;
  street: string;
};

// Normalise a street/place name to lowercase alphanumerics for comparison. "Railway"
// is dropped so "Elsternwick Station" matches "Elsternwick Railway Station".
const normStreet = (s: string) =>
  s
    .toLowerCase()
    .replace(/\brailway\b/g, "")
    .replace(/[^a-z0-9]/g, "");

// TramTracker name is "<stop number> <street>" (e.g. "28 Bridport St").
function parseTtName(name: string): { num: number | null; street: string } {
  const m = /^\s*(\d+)\s+(.*?)\s*$/.exec(name);
  return m
    ? { num: Number(m[1]), street: normStreet(m[2]) }
    : { num: null, street: normStreet(name) };
}

// GTFS name is "<street>/<cross street> #<stop number>" (e.g. "Bridport St/Montague St #28").
// The street the stop is *on* is the part before the slash; the number follows "#".
function parseGtfsName(name: string): { num: number | null; street: string } {
  const m = /#(\d+)\s*$/.exec(name);
  const num = m ? Number(m[1]) : null;
  const street = normStreet(name.replace(/#\d+\s*$/, "").split("/")[0]);
  return { num, street };
}

// GTFS stops actually served by tram (route_type 0) trips, with coordinates + parsed name.
function loadGtfsTramStops(): GtfsStop[] {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const rows = db
    .prepare(
      `SELECT DISTINCT s.stop_id AS stop_id, s.json AS json
       FROM stops s
       JOIN stop_times st ON st.stop_id = s.stop_id
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE r.route_type = 0`,
    )
    .all() as { json: string; stop_id: string }[];
  const out: GtfsStop[] = [];
  for (const r of rows) {
    const j = JSON.parse(r.json) as {
      stop_lat?: number;
      stop_lon?: number;
      stop_name?: string;
    };
    if (j.stop_lat == null || j.stop_lon == null) continue;
    const p = parseGtfsName(j.stop_name ?? "");
    out.push({
      stopId: r.stop_id,
      lat: j.stop_lat,
      lon: j.stop_lon,
      street: p.street,
      num: p.num,
    });
  }
  return out;
}

const streetsMatch = (a: string, b: string) =>
  !!a && !!b && (a === b || a.includes(b) || b.includes(a));

// Match a TramTracker stop to its GTFS stop by street name + stop number, not just
// proximity — nearest-neighbour otherwise grabs the cross-street stop at the same
// intersection (or a closer, unrelated stop). Prefer, within NAME_RADIUS_M, the
// candidate whose GTFS street matches the TramTracker street; among those, the one
// whose stop number also matches, then the nearest. With no name match, fall back to
// the plain nearest stop within NEAREST_FALLBACK_M (else no match).
function matchStop(
  tt: { lat: number; lon: number; name: string },
  gtfsStops: GtfsStop[],
): { dist: number; stopId: string } | null {
  const p = parseTtName(tt.name);
  const here = { latitude: tt.lat, longitude: tt.lon };
  const cands = gtfsStops
    .map((g) => ({
      g,
      d: haversine(here, { latitude: g.lat, longitude: g.lon }),
    }))
    .filter((c) => c.d <= NAME_RADIUS_M);

  const byStreet = cands.filter((c) => streetsMatch(p.street, c.g.street));
  if (byStreet.length) {
    byStreet.sort(
      (a, b) =>
        Number(b.g.num === p.num && p.num != null) -
          Number(a.g.num === p.num && p.num != null) || a.d - b.d,
    );
    return { stopId: byStreet[0].g.stopId, dist: byStreet[0].d };
  }
  const nearest = cands.sort((a, b) => a.d - b.d)[0];
  return nearest && nearest.d <= NEAREST_FALLBACK_M
    ? { stopId: nearest.g.stopId, dist: nearest.d }
    : null;
}

// Main passenger tram route numbers (GTFS short_name) — used only to sanity-check
// the internal-route scan below (each of these must resolve to stops).
function loadTramRouteNumbers(): string[] {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const rows = db
    .prepare(
      `SELECT DISTINCT short_name FROM routes WHERE route_type = 0 AND short_name != ''`,
    )
    .all() as {
    short_name: string;
  }[];
  return rows.map((r) => r.short_name).filter(Boolean);
}

// TramTracker route numbers are internal ids: each passenger route (e.g. 1) spans
// several internal numbers for its variants, short-workings and depot runs — most of
// which the route directory never lists. To capture every stop (including track the
// main routes skip), scan the whole internal range and keep whatever TramTracker
// recognises; unknown numbers return HTTP 500, so they self-filter.
const MAX_INTERNAL_ROUTE = 130;

async function fetchTramTrackerStops(): Promise<{
  byStopNo: Map<number, TtRouteStop>;
  live: number[];
}> {
  const byStopNo = new Map<number, TtRouteStop>();
  const live: number[] = [];
  for (let route = 1; route <= MAX_INTERNAL_ROUTE; route++) {
    let hit = false;
    for (const up of [true, false]) {
      try {
        const stops = await getTramTrackerRouteStops(String(route), up);
        if (stops.length) hit = true;
        for (const s of stops)
          if (!byStopNo.has(s.stopNo)) byStopNo.set(s.stopNo, s);
      } catch {
        // Unknown internal route number → 500; expected across the gaps in the range.
      }
      await new Promise((r) => setTimeout(r, 40)); // be gentle on the upstream
    }
    if (hit) live.push(route);
  }
  return { byStopNo, live };
}

async function main() {
  console.log("Loading GTFS tram stops…");
  const gtfsStops = loadGtfsTramStops();
  const mainRoutes = loadTramRouteNumbers();
  console.log(
    `GTFS tram stops: ${gtfsStops.length}, main routes: ${mainRoutes.join(", ")}`,
  );

  console.log(
    `Fetching TramTracker stop directory (scanning internal routes 1–${MAX_INTERNAL_ROUTE})…`,
  );
  const { byStopNo: ttByStopNo, live } = await fetchTramTrackerStops();
  const ttStops = [...ttByStopNo.values()];
  console.log(
    `TramTracker stops: ${ttStops.length} from ${live.length} live internal routes: ${live.join(", ")}`,
  );

  // Every main passenger route must resolve during the scan; if one doesn't, it's a
  // transient upstream error (not a genuine gap) and the run should be repeated.
  const missing = mainRoutes.filter((r) => !live.includes(Number(r)));
  if (missing.length)
    console.warn(
      `  WARNING: main routes returned no stops (transient error? re-run): ${missing.join(", ")}`,
    );

  // Match each TramTracker stop to its GTFS stop by street name + stop number.
  const byStopNo: Record<string, string> = {};
  const byGtfs: Record<string, number> = {};
  // Full directory with coordinates + the matched GTFS stop and distance, kept for
  // the debug overlay and for bootstrapping the editable TRAM_STOP_MAP.
  const stops: {
    distM: number | null;
    gtfsStopId: string | null;
    lat: number;
    lon: number;
    name: string;
    stopNo: number;
  }[] = [];
  for (const t of ttStops) {
    const m = matchStop(t, gtfsStops);
    if (m) {
      byStopNo[String(t.stopNo)] = m.stopId;
      byGtfs[m.stopId] = t.stopNo; // last write wins on the rare collision
    }
    stops.push({
      stopNo: t.stopNo,
      name: t.name,
      lat: t.lat,
      lon: t.lon,
      gtfsStopId: m?.stopId ?? null,
      distM: m ? Math.round(m.dist) : null,
    });
  }

  const body = await gzip(JSON.stringify({ byGtfs, byStopNo, stops }));
  await writeFile(TRAM_STOPS_PATH, body);
  console.log(
    `Wrote ${TRAM_STOPS_PATH} — ${Object.keys(byStopNo).length} matched / ${stops.length} stops, ${body.length} bytes gz`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
