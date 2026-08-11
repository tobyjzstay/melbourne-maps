/**
 * Reclassify rail stops' `modes` from actual service rather than feed-folder
 * membership. GTFS lists a station's stop_ids in every rail feed it appears in, so a
 * platform at an interchange (e.g. Southern Cross) ends up tagged metro + regional +
 * interstate even though that specific platform only serves one of them — which then
 * colours it wrong on the map.
 *
 * Algorithm: for each stop, look at the trips that actually call there (stop_times →
 * trips → routes) and collect the rail route_types among them — 400 (metro/urban), 2
 * (regional), 102 (interstate/long-distance). A stop's rail modes become exactly those
 * it is served by; non-rail modes (tram/bus/coach/…) are left untouched, and rail
 * modes with no service are dropped.
 *
 * Used at ingest (scripts/ingest-gtfs.ts) and runnable standalone against an existing
 * DB:  tsx scripts/reclassify-rail-stops.ts   (or: pnpm migrate:rail-stops)
 */
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";

// route_type → mode feed string (== MODES feed / String(RouteType)).
const RAIL_TYPES = [2, 102, 400] as const;
const RAIL_FEEDS = new Set(RAIL_TYPES.map(String));

export function reclassifyRailStopModes(db: DatabaseSync): {
  changed: number;
  served: number;
} {
  // Rail route_types actually serving each stop, via the trips that call there.
  db.exec("DROP TABLE IF EXISTS _rail_trips");
  db.exec(
    `CREATE TEMP TABLE _rail_trips AS
       SELECT t.trip_id, r.route_type FROM trips t JOIN routes r ON r.route_id = t.route_id
       WHERE r.route_type IN (${RAIL_TYPES.join(",")})`,
  );
  const served = new Map<string, Set<string>>();
  for (const row of db
    .prepare(
      `SELECT st.stop_id AS sid, rt.route_type AS rt
         FROM stop_times st JOIN _rail_trips rt ON rt.trip_id = st.trip_id
         GROUP BY st.stop_id, rt.route_type`,
    )
    .iterate() as Iterable<{ sid: string; rt: number }>) {
    let s = served.get(row.sid);
    if (!s) served.set(row.sid, (s = new Set()));
    s.add(String(row.rt));
  }
  db.exec("DROP TABLE IF EXISTS _rail_trips");

  const update = db.prepare("UPDATE stops SET json = ? WHERE stop_id = ?");
  let changed = 0;
  db.exec("BEGIN");
  for (const row of db
    .prepare("SELECT stop_id, json FROM stops")
    .iterate() as Iterable<{
    stop_id: string;
    json: string;
  }>) {
    const s = JSON.parse(row.json) as { modes?: string[] };
    const existing = Array.isArray(s.modes) ? s.modes.map(String) : [];
    const railServed = served.get(row.stop_id);
    // Only touch stops that either are rail-served or currently carry a rail mode.
    if (!railServed && !existing.some((m) => RAIL_FEEDS.has(m))) continue;
    const modes = [
      ...new Set([
        ...existing.filter((m) => !RAIL_FEEDS.has(m)),
        ...(railServed ?? []),
      ]),
    ];
    if (JSON.stringify(modes) === JSON.stringify(existing)) continue;
    s.modes = modes;
    update.run(JSON.stringify(s), row.stop_id);
    changed++;
  }
  db.exec("COMMIT");
  return { changed, served: served.size };
}

// CLI: run directly against the built DB.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH); // read-write
  const started = Date.now();
  console.info(`Reclassifying rail stop modes in ${DB_PATH} …`);
  const { changed, served } = reclassifyRailStopModes(db);
  db.close();
  console.info(
    `Done: ${served} rail-served stops, ${changed} stops updated, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
