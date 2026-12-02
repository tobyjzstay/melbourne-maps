/**
 * Set rail stops' `modes` from actual service rather than feed-folder membership. GTFS lists a station's
 * stop_ids in every rail feed it appears in, so an interchange platform (e.g. Southern Cross) is tagged
 * metro + regional + interstate though it serves one, and is coloured wrong.
 *
 * A stop's rail modes become exactly the rail feeds of the trips calling there; non-rail modes are left
 * alone. Classified by the route's `feed`, not route_type: SRL and MAR ride route_type 400 with their own
 * feed, so route_type would re-stamp their stations as metro (as in app/lib/route-geojson.ts).
 *
 * Run at ingest, or standalone against an existing DB: pnpm fix:rail-stops
 */
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";
import { Feed } from "../types/feed";

// Metro/urban, regional, interstate. SRL/MAR are on 400 and told apart by feed below.
const RAIL_TYPES = [2, 102, 400] as const;
// The rail route_type feeds plus the custom rail feeds sharing one; a non-rail mode is never in here.
const RAIL_FEEDS = new Set<string>([
  ...RAIL_TYPES.map(String),
  Feed.SRL,
  Feed.MAR,
]);

export function fixRailStopModes(db: DatabaseSync): {
  changed: number;
  served: number;
} {
  // feed lives in the route's json blob (no `feed` column), falling back to route_type.
  db.exec("DROP TABLE IF EXISTS _rail_trips");
  db.exec(
    `CREATE TEMP TABLE _rail_trips AS
       SELECT t.trip_id,
              COALESCE(json_extract(r.json, '$.feed'), CAST(r.route_type AS TEXT)) AS feed
         FROM trips t JOIN routes r ON r.route_id = t.route_id
       WHERE r.route_type IN (${RAIL_TYPES.join(",")})`,
  );
  const served = new Map<string, Set<string>>();
  for (const row of db
    .prepare(
      `SELECT st.stop_id AS sid, rt.feed AS feed
         FROM stop_times st JOIN _rail_trips rt ON rt.trip_id = st.trip_id
         GROUP BY st.stop_id, rt.feed`,
    )
    .iterate() as Iterable<{ feed: string; sid: string }>) {
    let s = served.get(row.sid);
    if (!s) served.set(row.sid, (s = new Set()));
    s.add(String(row.feed));
  }
  db.exec("DROP TABLE IF EXISTS _rail_trips");

  const update = db.prepare("UPDATE stops SET json = ? WHERE stop_id = ?");
  let changed = 0;
  db.exec("BEGIN");
  for (const row of db
    .prepare("SELECT stop_id, json FROM stops")
    .iterate() as Iterable<{
    json: string;
    stop_id: string;
  }>) {
    const s = JSON.parse(row.json) as { modes?: string[] };
    const existing = Array.isArray(s.modes) ? s.modes.map(String) : [];
    const railServed = served.get(row.stop_id);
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH);
  const started = Date.now();
  console.info(`Fixing rail stop modes in ${DB_PATH} …`);
  const { changed, served } = fixRailStopModes(db);
  db.close();
  console.info(
    `Done: ${served} rail-served stops, ${changed} stops updated, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
