/**
 * Populate a `block_id` column on the trips table from each trip's JSON blob, and index it.
 *
 * A GTFS block_id chains the trips one vehicle runs consecutively through the day; the app uses it to
 * show a selected metro train's own run chain ("Services") — see getBlockTrips in app/api/util.ts. Only
 * the metro feed carries block_id, so it's null everywhere else.
 *
 * Ingest (scripts/ingest-gtfs.ts) now writes this column directly, so a fresh DB already has it. This
 * script backfills an EXISTING DB without a full re-ingest:  tsx scripts/add-block-id.ts
 * (or: pnpm migrate:block-id). Idempotent — safe to re-run.
 */
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";

export function addBlockId(db: DatabaseSync): { populated: number } {
  // Add the column if an older DB doesn't have it yet (ADD COLUMN throws if it exists — check first).
  const hasColumn = (
    db.prepare("PRAGMA table_info(trips)").all() as Array<{ name: string }>
  ).some((c) => c.name === "block_id");
  if (!hasColumn) db.exec("ALTER TABLE trips ADD COLUMN block_id TEXT");

  db.exec("BEGIN");
  // json_extract returns null for trips whose blob has no block_id (trams/buses/regional), leaving them
  // null — exactly what getBlockTrips expects.
  db.exec(
    "UPDATE trips SET block_id = json_extract(json, '$.block_id')",
  );
  db.exec("COMMIT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_trips_block ON trips(block_id)");

  const { c } = db
    .prepare("SELECT COUNT(*) AS c FROM trips WHERE block_id IS NOT NULL")
    .get() as { c: number };
  return { populated: c };
}

// CLI: run directly against the built DB.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH); // read-write
  const started = Date.now();
  console.info(`Populating trips.block_id in ${DB_PATH} …`);
  const { populated } = addBlockId(db);
  db.close();
  console.info(
    `Done: ${populated} trips with a block_id, in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
