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
const MATCH_METERS = 50; // a TramTracker stop within this of a GTFS stop is the same stop

type GtfsStop = { stopId: string; lat: number; lon: number };

// GTFS stops actually served by tram (route_type 0) trips, with coordinates.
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
    .all() as { stop_id: string; json: string }[];
  const out: GtfsStop[] = [];
  for (const r of rows) {
    const j = JSON.parse(r.json) as { stop_lat?: number; stop_lon?: number };
    if (j.stop_lat != null && j.stop_lon != null) out.push({ stopId: r.stop_id, lat: j.stop_lat, lon: j.stop_lon });
  }
  return out;
}

// Distinct tram route numbers (GTFS short_name) to enumerate in TramTracker.
function loadTramRouteNumbers(): string[] {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const rows = db.prepare(`SELECT DISTINCT short_name FROM routes WHERE route_type = 0 AND short_name != ''`).all() as {
    short_name: string;
  }[];
  return rows.map((r) => r.short_name).filter(Boolean);
}

async function fetchTramTrackerStops(routes: string[]): Promise<Map<number, TtRouteStop>> {
  const byStopNo = new Map<number, TtRouteStop>();
  for (const route of routes) {
    for (const up of [true, false]) {
      try {
        for (const s of await getTramTrackerRouteStops(route, up)) if (!byStopNo.has(s.stopNo)) byStopNo.set(s.stopNo, s);
      } catch (err) {
        console.warn(`  route ${route} (${up ? "up" : "down"}) failed: ${err}`);
      }
    }
  }
  return byStopNo;
}

// Nearest item (by haversine) within MATCH_METERS, or null.
function nearest<T>(lat: number, lon: number, items: T[], coord: (t: T) => { lat: number; lon: number }): T | null {
  let best: T | null = null;
  let bestD = MATCH_METERS;
  for (const it of items) {
    const c = coord(it);
    const d = haversine({ latitude: lat, longitude: lon }, { latitude: c.lat, longitude: c.lon });
    if (d <= bestD) {
      bestD = d;
      best = it;
    }
  }
  return best;
}

async function main() {
  console.log("Loading GTFS tram stops…");
  const gtfsStops = loadGtfsTramStops();
  const routes = loadTramRouteNumbers();
  console.log(`GTFS tram stops: ${gtfsStops.length}, tram routes: ${routes.join(", ")}`);

  console.log("Fetching TramTracker stop directory…");
  const ttStops = [...(await fetchTramTrackerStops(routes)).values()];
  console.log(`TramTracker stops: ${ttStops.length}`);

  // Nearest-neighbour each way (separate best matches keep it robust to the
  // per-direction stop pairs that sit metres apart).
  const byGtfs: Record<string, number> = {};
  for (const g of gtfsStops) {
    const tt = nearest(g.lat, g.lon, ttStops, (t) => ({ lat: t.lat, lon: t.lon }));
    if (tt) byGtfs[g.stopId] = tt.stopNo;
  }
  const byStopNo: Record<string, string> = {};
  for (const t of ttStops) {
    const g = nearest(t.lat, t.lon, gtfsStops, (s) => ({ lat: s.lat, lon: s.lon }));
    if (g) byStopNo[String(t.stopNo)] = g.stopId;
  }

  const body = await gzip(JSON.stringify({ byGtfs, byStopNo }));
  await writeFile(TRAM_STOPS_PATH, body);
  console.log(
    `Wrote ${TRAM_STOPS_PATH} — ${Object.keys(byGtfs).length} GTFS→TT, ${Object.keys(byStopNo).length} TT→GTFS, ${body.length} bytes gz`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
