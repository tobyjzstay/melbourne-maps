/**
 * Reclassify rail stops' `modes` from actual service rather than feed-folder
 * membership. GTFS lists a station's stop_ids in every rail feed it appears in, so a
 * platform at an interchange (e.g. Southern Cross) ends up tagged metro + regional +
 * interstate even though that specific platform only serves one of them — which then
 * colours it wrong on the map.
 *
 * Algorithm: for each stop, look at the trips that actually call there (stop_times →
 * trips → routes) and collect the rail FEEDS among them. A stop's rail modes become
 * exactly those it is served by; non-rail modes (tram/bus/coach/…) are left untouched,
 * and rail modes with no service are dropped.
 *
 * Classify by the route's `feed`, not its route_type: SRL and MAR ride the metro network
 * (route_type 400) but carry their own feed ("srl"/"mar"), so keying off route_type would
 * re-stamp their stations with the metro mode (the exact issue SkyBus avoids by being a
 * distinct feed on route_type 3). Mirrors app/lib/route-geojson.ts's `feed ?? route_type`.
 *
 * Used at ingest (scripts/ingest-gtfs.ts) and runnable standalone against an existing
 * DB:  tsx scripts/reclassify-rail-stops.ts   (or: pnpm migrate:rail-stops)
 */
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";
import { Feed } from "../types/feed";

// The rail route_types this pass recomputes service for (metro/urban, regional, interstate). SRL/MAR
// ride the metro network on route_type 400, so they're included and then distinguished by feed below.
const RAIL_TYPES = [2, 102, 400] as const;
// The mode strings this pass may add/strip: the rail route_type feeds ("2"/"102"/"400") PLUS the custom
// rail feeds that share a route_type ("srl"/"mar"). A non-rail mode is never in here, so it's preserved.
const RAIL_FEEDS = new Set<string>([
  ...RAIL_TYPES.map(String),
  Feed.SRL,
  Feed.MAR,
]);

export function reclassifyRailStopModes(db: DatabaseSync): {
  changed: number;
  served: number;
} {
  // Rail FEEDS actually serving each stop, via the trips that call there. feed lives in the route's json
  // blob (there's no `feed` column); fall back to route_type when a route carries no explicit feed.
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
    .iterate() as Iterable<{ sid: string; feed: string }>) {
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
