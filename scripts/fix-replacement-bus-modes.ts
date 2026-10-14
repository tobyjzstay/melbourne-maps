/**
 * Give rail-replacement bus stops the Replacement Bus `mode` they are missing, so they colour and
 * group off their mode like every other stop instead of needing a special case in the view.
 *
 * THE BUG THIS FIXES. These stops come out of ingest with NO `modes` at all. Ingest stamps them with
 * their feed folder's rail mode (they sit in the metro/interstate folders), then fixRailStopModes
 * recomputes rail modes from actual service and correctly finds no train serving them — so it strips
 * the folder mode and has nothing to put back, because its RAIL_TYPES (2/102/400) does not include the
 * replacement-bus route_type 714. The modes array ends up empty, and buildStopFields drops empty
 * arrays, so the key vanishes. Downstream, MODES.find() then matches nothing and the stops fall back to
 * the grey "unknown" colour — which StopIcon and the map stops layer used to paper over by testing
 * isRailReplacementStop and hard-coding the alert orange.
 *
 * WHY STAMP RATHER THAN DERIVE. Only 91 of the 223 replacement stops have any stop_times: a replacement
 * bus only appears in the feed while a line is actually shut. Deriving the mode from service would
 * therefore leave the other 132 grey (or, worse, painted as trains via the `stop.feed` fallback in
 * app/map/stops.tsx) until the next disruption. The sentinel platform_code is what makes a stop a
 * replacement stop, so that is what this keys off.
 *
 * ORDERING. Must run AFTER both of:
 *   - fixRailStopModes, which strips the folder-derived rail mode (it would otherwise strip this too,
 *     since 714 is not a rail feed it knows about); and
 *   - fixStopPlatforms, which mints the one sentinel platform_code the feed omits (stop 26282,
 *     Southern Cross) — stamp before it and that stop is missed.
 * Both run earlier in scripts/ingest-gtfs.ts, which is where this is called from.
 *
 * Additive: existing modes are kept, so a stop that somehow also carries a real bus mode keeps it.
 *
 * Used at ingest (scripts/ingest-gtfs.ts) and runnable standalone against an existing DB:
 *   tsx scripts/fix-replacement-bus-modes.ts   (or: pnpm fix:replacement-bus-modes)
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
    // Both spellings: the blob is the raw ingest shape at this point in the run but the normalised
    // `Stop` once buildStopFields has been over it, and this is runnable standalone against either.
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

// CLI: run directly against the built DB.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH); // read-write
  const started = Date.now();
  console.info(`Stamping rail-replacement bus stop modes in ${DB_PATH} …`);
  const { stamped } = fixReplacementBusModes(db);
  db.close();
  console.info(
    `Done: ${stamped} stops stamped, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
