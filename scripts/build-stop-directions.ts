/**
 * Fill each stop's `direction_id` — the one travel direction its trips indicate, or null where they
 * disagree. Drives the Inbound/Outbound chip on a selected stop.
 *
 * NOT a GTFS field. GTFS carries direction on a TRIP, never on a stop, so this is ours: it is derived
 * from the trips calling there and stored on the stop so the client can read it off the payload it
 * already holds. (When the app moves to its own API this is one of the fields that leaves the GTFS
 * shape behind.)
 *
 * Why here and not at request time: the answer depends only on the static timetable — no clock, no
 * service day — so it can only change when a feed is ingested. It used to be computed per request
 * against 15.7M stop_times rows, ~15 ms per stop, with no cache, and the panel asked again every time
 * you opened a stop. One bulk pass does all 28k stops in ~13 s.
 *
 *   tsx scripts/build-stop-directions.ts      (or: pnpm migrate:stop-directions)
 */
import {
  DIRECTION_LOOP_ROUTES,
  DIRECTION_ROUTE_EXCLUSIONS,
  voteDirection,
  type StopDirectionRow,
} from "@/app/lib/stop-direction";
import { RouteType } from "@/types/gtfs";
import type { Stop } from "@/types/gtfs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";

type Row = StopDirectionRow & { short_name: string | null; stop_id: string };

export function buildStopDirections(db: DatabaseSync): {
  ambiguous: number;
  resolved: number;
} {
  // Every (stop, route, direction, position) fact in one pass. `ends` gives each trip its own first and
  // last stop_sequence, which is what makes a stop's position on that trip knowable; a tram shape that
  // isn't the route's main variant is excluded, because a diversion's geometry is not evidence about
  // which way the stop faces.
  const rows = db
    .prepare(
      `WITH ends AS (SELECT trip_id, MIN(stop_sequence) mn, MAX(stop_sequence) mx
                       FROM stop_times GROUP BY trip_id)
       SELECT st.stop_id AS stop_id, r.route_id AS route_id, r.route_type AS route_type,
              r.short_name AS short_name, t.direction_id AS dir,
              CASE WHEN st.stop_sequence > e.mn AND st.stop_sequence < e.mx THEN 'T'
                   WHEN st.stop_sequence = e.mn THEN 'O' ELSE 'D' END AS pos
         FROM stop_times st
         JOIN ends e ON e.trip_id = st.trip_id
         JOIN trips t ON t.trip_id = st.trip_id
         JOIN routes r ON r.route_id = t.route_id
         LEFT JOIN shapes sh ON sh.shape_id = t.shape_id
        WHERE t.direction_id IN (0, 1)
          AND r.short_name NOT IN (${DIRECTION_LOOP_ROUTES.map(() => "?").join(",")})
          AND NOT (r.route_type = ${RouteType.Tram} AND (sh.kind IS NULL OR sh.kind != 'main'))
        GROUP BY st.stop_id, r.route_id, t.direction_id, pos`,
    )
    .all(...DIRECTION_LOOP_ROUTES) as Row[];

  const byStop = new Map<string, StopDirectionRow[]>();
  for (const row of rows) {
    // The per-stop exclusion is applied here rather than in SQL: it is a fact about one stop, not a
    // filter over the table.
    if (DIRECTION_ROUTE_EXCLUSIONS[row.stop_id] === String(row.short_name))
      continue;
    let bucket = byStop.get(row.stop_id);
    if (!bucket) byStop.set(row.stop_id, (bucket = []));
    bucket.push(row);
  }

  const get = db.prepare("SELECT json FROM stops WHERE stop_id = ?");
  const update = db.prepare("UPDATE stops SET json = ? WHERE stop_id = ?");
  let resolved = 0;
  let ambiguous = 0;
  db.exec("BEGIN");
  for (const [stopId, bucket] of byStop) {
    const direction = voteDirection(bucket);
    if (direction == null) {
      ambiguous++;
      continue; // absent means "no direction", so nothing to write
    }
    const row = get.get(stopId) as { json: string } | undefined;
    if (!row) continue; // in stop_times but not in stops — nothing to hang it off
    const stop = JSON.parse(row.json) as Stop;
    stop.direction_id = direction;
    update.run(JSON.stringify(stop), stopId);
    resolved++;
  }
  db.exec("COMMIT");
  return { resolved, ambiguous };
}

// CLI: run directly against the built DB.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH); // read-write
  const started = Date.now();
  console.info(`Building stop directions in ${DB_PATH} …`);
  const { resolved, ambiguous } = buildStopDirections(db);
  db.close();
  console.info(
    `Done: ${resolved} stops with a direction, ${ambiguous} ambiguous, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
