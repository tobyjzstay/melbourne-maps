import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

// The derived store: what we have concluded from the archive, as opposed to the archive itself.
//
// The blocks under data/tram-archive stay the source of truth — immutable, replayable, and the only thing
// that can answer a question we haven't thought of yet. This database holds what reading them produces,
// because re-reading is what made a day unusable: a 24-hour window opened ~290 blocks and 900 MB of JSON
// to answer one page, and every new question paid that again.
//
// Two things live here that can't live in a block. The first is a CALL — one stop, one visit, the last
// thing TramTracker said about it — which is the product of merging both endpoints across many blocks and
// is the unit every view actually wants. The second is a TAG: the ground truth, which by definition
// isn't in the archive at all and needs somewhere to be written.
//
// Deliberately NOT here: the raw payloads. They compress to a twentieth of their size as blocks and
// nothing would ever query them by column.

const DB_PATH = process.env.TRAM_DB ?? "data/tram-history.sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS block (
  path      TEXT PRIMARY KEY,
  opened_at INTEGER NOT NULL,
  indexed_at INTEGER NOT NULL,
  calls     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS call (
  id         INTEGER PRIMARY KEY,
  vehicle_no INTEGER NOT NULL,
  route_no   TEXT NOT NULL,
  stop_id    TEXT NOT NULL,
  -- The predicted arrival, refined in place as TramTracker keeps talking about the same call.
  at         INTEGER NOT NULL,
  heard_at   INTEGER NOT NULL,
  source     TEXT NOT NULL,
  headboard  TEXT NOT NULL DEFAULT '',
  headsign   TEXT NOT NULL DEFAULT '',
  up         INTEGER,
  tentative  INTEGER NOT NULL DEFAULT 0
);

-- The window read: every call in a time range, which is what a chart or a day asks for.
CREATE INDEX IF NOT EXISTS call_at ON call (at);
-- One tram's day.
CREATE INDEX IF NOT EXISTS call_vehicle ON call (vehicle_no, at);
-- One route's day, for the fleet-wide views.
CREATE INDEX IF NOT EXISTS call_route ON call (route_no, at);
-- The merge's own lookup: is this mention a call we already have?
CREATE INDEX IF NOT EXISTS call_key ON call (vehicle_no, route_no, stop_id, at);

-- One trip a tram ran, as the matcher makes of it. A CACHE of a derivation, not a fact: rebuild it
-- whenever the splitting or matching logic changes (pnpm build:tram-runs --rebuild). It exists because
-- matching 7,000 runs takes minutes and a table has to answer in milliseconds.
CREATE TABLE IF NOT EXISTS trip_run (
  id           INTEGER PRIMARY KEY,
  vehicle_no   INTEGER NOT NULL,
  route_no     TEXT NOT NULL,
  -- The GTFS service day the matched trip belongs to. Not the wall-clock day: the two overlap on the
  -- night one ends and the next begins, so this is the only honest key for "the 5 Sep dataset".
  service_day  TEXT NOT NULL DEFAULT '',
  from_at      INTEGER NOT NULL,
  to_at        INTEGER NOT NULL,
  stops        INTEGER NOT NULL,
  segments     INTEGER NOT NULL,
  tt_headboard TEXT NOT NULL DEFAULT '',
  tt_headsign  TEXT NOT NULL DEFAULT '',
  up           INTEGER,
  trip_id      TEXT,
  shape_id     TEXT,
  gtfs_headboard TEXT NOT NULL DEFAULT '',
  gtfs_headsign  TEXT NOT NULL DEFAULT '',
  via          TEXT,
  tier         TEXT,
  score        INTEGER,
  delta_ms     INTEGER,
  first_stop   TEXT NOT NULL DEFAULT '',
  last_stop    TEXT NOT NULL DEFAULT '',
  out_of_order INTEGER NOT NULL DEFAULT 0,
  built_at     INTEGER NOT NULL,
  -- A run is identified by the tram and when it started, so rebuilding replaces rather than duplicates.
  UNIQUE (vehicle_no, from_at)
);
CREATE INDEX IF NOT EXISTS trip_run_from ON trip_run (from_at);
CREATE INDEX IF NOT EXISTS trip_run_route ON trip_run (route_no, from_at);
CREATE INDEX IF NOT EXISTS trip_run_day ON trip_run (service_day, from_at);

-- Ground truth. Keyed by the run's identity rather than a row id, because runs are recomputed whenever
-- the splitting or matching logic changes and a synthetic id would not survive that.
CREATE TABLE IF NOT EXISTS tag (
  id         INTEGER PRIMARY KEY,
  vehicle_no INTEGER NOT NULL,
  route_no   TEXT NOT NULL,
  from_at    INTEGER NOT NULL,
  verdict    TEXT NOT NULL,
  trip_id    TEXT,
  note       TEXT NOT NULL DEFAULT '',
  tagged_at  INTEGER NOT NULL,
  UNIQUE (vehicle_no, from_at)
);
`;

let db: DatabaseSync | undefined;

/** The derived store, opened once per process and created on first use. */
export function tramDb(): DatabaseSync {
  if (db) return db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  // WAL so the indexer and the web process can work at the same time — one writes while the other reads,
  // which is the normal state here: the archiver keeps producing blocks while a page is being looked at.
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  // The store is rebuildable from the archive in minutes, so durability is worth less than write speed.
  db.exec("PRAGMA synchronous = NORMAL");
  db.exec(SCHEMA);
  return db;
}

let readOnly: DatabaseSync | undefined;

/** A read-only handle on the same store, for anything that takes a query it didn't write.
 *
 *  Read-only at the CONNECTION, so SQLite refuses a write itself — no parser of ours has to be trusted to
 *  spot one. Kept here rather than opened where it is used, because node:sqlite is an external module
 *  Turbopack can only load from one place cleanly. */
export function tramDbReadOnly(): DatabaseSync {
  readOnly ??= new DatabaseSync(DB_PATH, { readOnly: true });
  return readOnly;
}

/** Whether the store has anything in it — so a caller can say "not indexed yet" rather than "no trams". */
export function hasIndexedBlocks(): boolean {
  const row = tramDb()
    .prepare("SELECT COUNT(*) AS n FROM block")
    .get() as { n: number };
  return row.n > 0;
}

/** Which of these block paths have already been read, so ingest can skip them. */
export function indexedBlocks(): Set<string> {
  const rows = tramDb().prepare("SELECT path FROM block").all() as {
    path: string;
  }[];
  return new Set(rows.map((row) => row.path));
}
