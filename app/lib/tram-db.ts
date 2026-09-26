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
// Three things live here that can't live in a block. The first is a CALL — one stop, one visit, the last
// thing TramTracker said about it — which is the product of merging both endpoints across many blocks and
// is the unit every view actually wants. The second is a SIGHTING: a tram the fleet endpoint answered
// for, spanning however many scans it kept answering, which is the only record of a tram that never gave
// a prediction to make a call out of. The third is a TAG: the ground truth, which by definition isn't in
// the archive at all and needs somewhere to be written.
//
// Deliberately NOT here: the raw payloads. They compress to a twentieth of their size as blocks and
// nothing would ever query them by column.

const DB_PATH = process.env.TRAM_DB ?? "data/tram-history.sqlite";

/** Everything above, as one statement per object. Exported so a test can stand up a store of its own
 *  rather than reaching for the process-wide handle below. */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS block (
  path      TEXT PRIMARY KEY,
  opened_at INTEGER NOT NULL,
  indexed_at INTEGER NOT NULL,
  calls     INTEGER NOT NULL,
  -- How many sightings the block contributed. -1 means "not read yet", which indexBlock overwrites in the
  -- same transaction as the rows; it was also the worklist of a backfill for blocks read before sightings
  -- existed, and that backfill has finished (no block carries -1).
  sightings INTEGER NOT NULL DEFAULT -1
);

-- Every distinct string the calls below are made of, stored once. A call's text is drawn from tiny
-- alphabets — 24 routes, 67 headsigns, two source names — and at a million rows the repetition was
-- 29 MB of the table and a share of three indexes with it. One dictionary rather than one per column:
-- they overlap (a route number and a headboard are usually the same string) and the whole thing is
-- under 2,000 rows.
CREATE TABLE IF NOT EXISTS text_value (
  id    INTEGER PRIMARY KEY,
  value TEXT NOT NULL UNIQUE
);

-- One stop, one visit, the last thing TramTracker said about it. The five text columns are keys into
-- text_value; read it through the call view below, which puts the strings back.
CREATE TABLE IF NOT EXISTS call_row (
  id         INTEGER PRIMARY KEY,
  vehicle_no INTEGER NOT NULL,
  route_no   INTEGER NOT NULL REFERENCES text_value(id),
  stop_id    INTEGER NOT NULL REFERENCES text_value(id),
  -- The predicted arrival, refined in place as TramTracker keeps talking about the same call.
  at         INTEGER NOT NULL,
  heard_at   INTEGER NOT NULL,
  source     INTEGER NOT NULL REFERENCES text_value(id),
  headboard  INTEGER NOT NULL REFERENCES text_value(id),
  headsign   INTEGER NOT NULL REFERENCES text_value(id),
  up         INTEGER,
  tentative  INTEGER NOT NULL DEFAULT 0
);

-- call as it always looked: same columns, same order, same types. Every reader — including whatever
-- gets typed into /debug/sql — is unaffected by the interning. Writers cannot use it (a SQLite view is
-- read-only) and go to call_row with interned ids; see internText in tram-index.ts.
CREATE VIEW IF NOT EXISTS call AS
  SELECT c.id, c.vehicle_no, r.value AS route_no, s.value AS stop_id, c.at, c.heard_at,
         src.value AS source, hb.value AS headboard, hs.value AS headsign, c.up, c.tentative
    FROM call_row c
    JOIN text_value r   ON r.id   = c.route_no
    JOIN text_value s   ON s.id   = c.stop_id
    JOIN text_value src ON src.id = c.source
    JOIN text_value hb  ON hb.id  = c.headboard
    JOIN text_value hs  ON hs.id  = c.headsign;

-- The window read: every call in a time range, which is what a chart or a day asks for.
CREATE INDEX IF NOT EXISTS call_at ON call_row (at);
-- The merge's own lookup: is this mention a call we already have? Also serves every by-vehicle query,
-- since vehicle_no leads it.
CREATE INDEX IF NOT EXISTS call_key ON call_row (vehicle_no, route_no, stop_id, at);

-- There were two more: call_vehicle (vehicle_no, at) and call_route (route_no, at). Both are gone, and
-- between them they cost 38.5 MB — a third of everything the calls occupied.
--
-- call_vehicle was redundant: call_key leads with vehicle_no, so it answers the same queries. Measured
-- over 40 vehicles, dropping it moved the by-vehicle read 77.0ms -> 78.7ms, inside the noise.
--
-- call_route was worse than redundant, it was HARMFUL. The one query that filters by route also filters
-- by vehicle, and the planner preferred (route_no, at) — which matches every tram on the route — over
-- call_key, which starts from the one tram. Dropping it made that read 57.9ms -> 12.0ms, nearly five
-- times faster. An index the planner reaches for and shouldn't costs twice: the space and the plan.
--
-- call_at below is the opposite case and stays: without it the window read went 99ms -> 386ms.

-- A stint: TramTracker answering for one tram, on one route, across consecutive scans of the fleet.
--
-- The call table cannot hold this. A call is a tram AT A STOP, so it only exists where there was a
-- prediction to place, and a tram running with none leaves nothing behind — measured over 2026-09-10,
-- 27 trams spent the whole day with a route and no usable prediction, and 22 of those were never named
-- by a stop board either. Tram 7002 on route 72 was one; a tram under test is the same shape, which is
-- when knowing it was out matters most.
--
-- Rows are STINTS, not scans, because a scan every two minutes is 400,000 rows a day and says nothing a
-- span doesn't. What ends one is a gap, and the archive picks the threshold rather than taste: over
-- 47,960 consecutive gaps for the same (tram, route) on 2026-09-09, 47,890 were 5 minutes or less (the
-- scan interval, plus the occasional miss), 70 were over 15 minutes, and exactly ONE fell in between.
-- SIGHTING_GAP_MS sits in that trough — see tram-index.ts.
--
-- And by the SERVICE DAY, which is the other thing that ends one. The gap alone is not enough: the fleet
-- endpoint keeps naming a parked tram's last route all night, so tram 6030 came out as one stint from
-- 4 to 7 September and the table could not answer "which days was it out" at all. Cutting at 03:00 gives
-- every stint a day of its own, and makes the scan count a share of the day rather than a number with no scale.
--
-- The two text columns are keys into text_value; read it through the sighting view below.
CREATE TABLE IF NOT EXISTS sighting_row (
  id         INTEGER PRIMARY KEY,
  vehicle_no INTEGER NOT NULL,
  route_no   INTEGER NOT NULL REFERENCES text_value(id),
  -- YYYYMMDD, the day the stint began at 03:00 Melbourne. Stored rather than derived because it is part
  -- of the merge key: two scans either side of 03:00 are two stints, not one.
  day        TEXT NOT NULL,
  first_at   INTEGER NOT NULL,
  last_at    INTEGER NOT NULL,
  -- How many scans the stint spans, and how many of those also produced calls. with_stops = 0 is the
  -- case this table exists for: seen all along, never once placeable at a stop.
  scans      INTEGER NOT NULL,
  with_stops INTEGER NOT NULL,
  -- The LAST scan's word, not the stint's: a tram turns round mid-stint, so these describe its end.
  up         INTEGER,
  headboard  INTEGER NOT NULL REFERENCES text_value(id),
  at_layover INTEGER NOT NULL DEFAULT 0
);

CREATE VIEW IF NOT EXISTS sighting AS
  SELECT s.id, s.vehicle_no, r.value AS route_no, s.day, s.first_at, s.last_at, s.scans, s.with_stops,
         s.up, hb.value AS headboard, s.at_layover
    FROM sighting_row s
    JOIN text_value r  ON r.id  = s.route_no
    JOIN text_value hb ON hb.id = s.headboard;

-- The merge's lookup and every by-vehicle read, which is what the page asks. No by-route index: the
-- table is thousands of rows, not millions, and call_route taught us what an index the planner reaches
-- for and shouldn't costs (see above).
CREATE INDEX IF NOT EXISTS sighting_vehicle ON sighting_row (vehicle_no, route_no, day, last_at);
CREATE INDEX IF NOT EXISTS sighting_at ON sighting_row (first_at);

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
  // block.sightings arrived after the table did, so a store built before it has the column missing
  // rather than defaulted. CREATE TABLE IF NOT EXISTS cannot add it; this can, and costs one PRAGMA on
  // an already-migrated store.
  const columns = db.prepare("PRAGMA table_info(block)").all() as {
    name: string;
  }[];
  if (!columns.some((column) => column.name === "sightings"))
    db.exec(
      "ALTER TABLE block ADD COLUMN sightings INTEGER NOT NULL DEFAULT -1",
    );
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
  const row = tramDb().prepare("SELECT COUNT(*) AS n FROM block").get() as {
    n: number;
  };
  return row.n > 0;
}

/** Which of these block paths have already been read, so ingest can skip them. */
export function indexedBlocks(): Set<string> {
  const rows = tramDb().prepare("SELECT path FROM block").all() as {
    path: string;
  }[];
  return new Set(rows.map((row) => row.path));
}
