/**
 * One-off migration: add the stop_id index to an already-ingested gtfs.sqlite.
 *
 * The stop-departures board (next arrivals at a clicked stop) filters
 * stop_times by stop_id; without this index that is a full scan of ~11.9M rows.
 * A fresh `pnpm ingest` already creates it (see createIndexes in ingest-gtfs.ts),
 * so this only needs running once against a DB built before the index existed.
 *
 *   tsx scripts/add-stop-index.ts        (or: pnpm migrate:stop-index)
 */
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "../app/api/gtfs-data";

const db = new DatabaseSync(DB_PATH); // read-write
const started = Date.now();
console.info(`Creating idx_stop_times_stop on ${DB_PATH} …`);
db.exec(
  "CREATE INDEX IF NOT EXISTS idx_stop_times_stop ON stop_times(stop_id);",
);
db.close();
console.info(`Done in ${((Date.now() - started) / 1000).toFixed(1)}s.`);
