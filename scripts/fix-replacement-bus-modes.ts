/**
 * Give rail-replacement bus stops the Replacement Bus `mode`. Ingest stamps them with their folder's
 * rail mode, then fixRailStopModes finds no train serving them and strips it (its RAIL_TYPES lack
 * route_type 714), leaving no modes and the grey "unknown" colour.
 *
 * Stamped off the sentinel platform_code rather than derived from service: only 91 of 223 replacement
 * stops have stop_times, since a replacement bus appears in the feed only while a line is shut.
 *
 * Must run after fixRailStopModes (which would strip this too) and fixStopPlatforms (which mints the
 * sentinel for stop 26282, Southern Cross). Additive: existing modes are kept.
 *
 * Run at ingest, or standalone against an existing DB: pnpm fix:replacement-bus-modes
 */
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { Feed } from "../types/feed";
import { DB_PATH } from "../app/api/gtfs-data";
import { REPLACEMENT_BUS_PLATFORM_CODE } from "../app/lib/stop-name";

export function fixReplacementBusModes(db: DatabaseSync): { stamped: number } {
  const update = db.prepare("UPDATE stops SET json = ? WHERE stop_id = ?");
  let stamped = 0;
  db.exec("BEGIN");
  for (const row of db
    .prepare("SELECT stop_id, json FROM stops")
    .iterate() as Iterable<{ json: string; stop_id: string }>) {
    // Both spellings: the raw ingest shape mid-run, or the normalised `Stop` after buildStopFields.
    const stop = JSON.parse(row.json) as {
      modes?: string[];
      platform_code?: string;
      platformCode?: string;
    };
    const platformCode = stop.platform_code ?? stop.platformCode;
    if (platformCode !== REPLACEMENT_BUS_PLATFORM_CODE) continue;
    const modes = [
      ...new Set([...(stop.modes ?? []).map(String), Feed.ReplacementBus]),
    ].sort();
    if (JSON.stringify(modes) === JSON.stringify(stop.modes)) continue;
    stop.modes = modes;
    update.run(JSON.stringify(stop), row.stop_id);
    stamped++;
  }
  db.exec("COMMIT");
  return { stamped };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH);
  const started = Date.now();
  console.info(`Stamping rail-replacement bus stop modes in ${DB_PATH} …`);
  const { stamped } = fixReplacementBusModes(db);
  db.close();
  console.info(
    `Done: ${stamped} stops stamped, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
