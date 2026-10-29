/**
 * Offline GTFS ingest — converts the Victorian "zip-of-zips" GTFS archive into a
 * ready-to-serve store so the runtime never parses 500 MB in memory again.
 *
 * Output (all under ./data, gitignored):
 *   gtfs.sqlite            — indexed tables for on-demand lookups (stop_times by
 *                            trip_id, trips/routes/shapes by id). Handles the
 *                            565 MB bus stop_times.txt with bounded memory.
 *   blobs/*.json.gz        — pre-gzipped whole-table payloads for the bulk
 *                            endpoints (routes, stops, trips, shapes, …), byte-
 *                            for-byte the same shape the client already expects.
 *
 * Memory is bounded throughout: every large table is streamed row-by-row into
 * SQLite (batched transactions) and never held as a JS array. Derived artifacts
 * (shape_stops, main shapes) are computed with SQL, not in-memory maps.
 *
 * Run:  pnpm run ingest            (downloads the archive, or reuses data/source/gtfs.zip)
 *       pnpm run ingest --zip x    (use a local archive)
 */
import {
  BUS_FOLDER,
  DATA_DIR,
  DB_PATH,
  FUTURE_ZIP,
  SKYBUS_FOLDER,
  SOURCE_ZIP,
  TRAM_STOP_INFO_PATH,
} from "@/app/api/gtfs-data";
import { Filename, parseRows } from "@/app/api/parser";
import { type Point } from "@/app/lib/geo";
import {
  removeRoguePoints,
  replaceFlaggedSegments,
  ROGUE_JUMP_METERS,
} from "@/app/lib/shape-fixes";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { depotStopIds } from "@/app/lib/tram-sweep-stops";
import { Feed } from "@/types/feed";
import type {
  Agency,
  Calendar,
  CalendarDate,
  GtfsStop,
  Level,
  Pathway,
  Route,
  Shape,
  Transfer,
  Trip,
} from "@/types/gtfs";
import { RouteType, WheelchairBoarding } from "@/types/gtfs";
/** The stop as the ingest works in it: the feed's own row plus the two fields assembled here. It is
 *  stored this way and then NORMALISED into the app's `Stop` by buildStopFields, at the end of the run —
 *  so everything between here and there reads GTFS's spelling, and nothing after it does. */
type IngestStop = GtfsStop & { feed?: string; modes?: string[] };
import JSZip from "jszip";
import StreamZip from "node-stream-zip";
import { once } from "node:events";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable } from "node:stream";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { ShapeKind } from "@/types/shape";
import { gunzipSync } from "node:zlib";
import { fixStopCoords } from "./fix-stop-coords";
import { fixReplacementBusModes } from "./fix-replacement-bus-modes";
import { fixStopPlatforms } from "./fix-stop-platforms";
import { fixRailStopModes } from "./fix-rail-stops";
import { buildSkips } from "./build-skips";
import { buildStopFields } from "./build-stop-fields";

const GTFS_URL =
  process.env.PTV_GTFS_URL ?? "https://data.ptv.vic.gov.au/downloads/gtfs.zip";
// Abort the archive download if no bytes arrive for this long (idle/stall guard — not a total cap, so a
// slow-but-progressing download still completes). See fetchArchive.
const DOWNLOAD_IDLE_MS = 60_000;
const BATCH = 20_000; // rows per SQLite transaction during bulk insert

const ts = () => new Date().toISOString().slice(11, 19);
const log = (...a: unknown[]) => console.info(`[${ts()}]`, ...a);
const mb = (n: number) => `${(n / 1e6).toFixed(1)} MB`;
function rss() {
  return `rss ${mb(process.memoryUsage().rss)}`;
}

// ─── tiny .env.local loader (tsx does not load it the way Next does) ───────────
async function loadEnvLocal() {
  try {
    const text = await readFile(".env.local", "utf8");
    for (const line of text.split("\n")) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && !(m[1] in process.env))
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch {
    /* no .env.local — rely on process env / default URL */
  }
}

// Overlay tram-stop wheelchair accessibility from TramTracker. PTV's GTFS marks every tram
// stop Unknown (0), so without this trams show no accessibility. TramTracker's easyAccess
// wins; stops it doesn't cover keep their GTFS value (the fallback). A GTFS stop can map to
// several TramTracker StopNos (2:1) — treat it accessible if ANY of its platforms is, matching
// getTramTrackerStopInfo. Mutates stopsById in place; returns how many stops were updated.
async function enrichTramStopAccess(
  stopsById: Map<string, IngestStop>,
): Promise<number> {
  let blob: Record<string, { easyAccess?: boolean }>;
  try {
    blob = JSON.parse(
      gunzipSync(await readFile(TRAM_STOP_INFO_PATH)).toString(),
    );
  } catch {
    log(
      "  tram stop-info blob missing — skipping tram accessibility enrichment",
    );
    return 0;
  }
  // GTFS stop_id → accessible, OR'd across every StopNo that TramTracker has for it.
  const access = new Map<string, boolean>();
  for (const [stopNo, gtfsStopId] of Object.entries(TRAM_STOP_MAP)) {
    if (gtfsStopId == null) continue;
    const info = blob[stopNo];
    if (!info) continue;
    access.set(
      gtfsStopId,
      (access.get(gtfsStopId) ?? false) || !!info.easyAccess,
    );
  }
  let changed = 0;
  for (const [gtfsStopId, ok] of access) {
    const stop = stopsById.get(gtfsStopId);
    if (!stop) continue;
    stop.wheelchair_boarding = ok
      ? WheelchairBoarding.Accessible
      : WheelchairBoarding.NotAccessible;
    changed++;
  }
  return changed;
}

// ─── source archive ────────────────────────────────────────────────────────────
async function ensureArchive(explicit?: string): Promise<string> {
  if (explicit) {
    await stat(explicit); // throws if missing
    log("Using archive", explicit);
    return explicit;
  }
  try {
    const s = await stat(SOURCE_ZIP);
    if (s.size > 0) {
      log("Reusing cached archive", SOURCE_ZIP, `(${mb(s.size)})`);
      return SOURCE_ZIP;
    }
  } catch {
    /* not cached yet */
  }
  await mkdir(dirname(SOURCE_ZIP), { recursive: true });
  log("Downloading", GTFS_URL);
  // The archive is large (streamed to disk, not buffered in memory). Node's fetch has no default
  // timeout, so guard against a stalled connection with an IDLE timeout — abort only if NO bytes arrive
  // for DOWNLOAD_IDLE_MS (bumped on every chunk), so a slow-but-progressing download is never killed,
  // while a truly stuck one aborts instead of hanging forever.
  const ac = new AbortController();
  let idle = setTimeout(() => ac.abort(), DOWNLOAD_IDLE_MS);
  const bump = () => {
    clearTimeout(idle);
    idle = setTimeout(() => ac.abort(), DOWNLOAD_IDLE_MS);
  };
  try {
    const res = await fetch(GTFS_URL, { cache: "no-store", signal: ac.signal });
    if (!res.ok) throw new Error(`GTFS download failed: ${res.status}`);
    if (!res.body) throw new Error("GTFS download: empty response body");
    const out = createWriteStream(SOURCE_ZIP);
    let bytes = 0;
    // res.body is DOM's ReadableStream type; at runtime it's the node/undici one fromWeb accepts.
    const body = res.body as Parameters<typeof Readable.fromWeb>[0];
    for await (const chunk of Readable.fromWeb(body)) {
      bump();
      bytes += chunk.length;
      if (!out.write(chunk)) await once(out, "drain");
    }
    out.end();
    await once(out, "finish");
    log("Downloaded", mb(bytes));
  } finally {
    clearTimeout(idle);
  }
  return SOURCE_ZIP;
}

// ─── helpers ─────────────────────────────────────────────────────────────────
function fileLines(zip: JSZip, name: string): AsyncIterable<string> | null {
  const file = zip.file(name);
  if (!file) return null;
  return createInterface({
    input: file.nodeStream("nodebuffer"),
    crlfDelay: Infinity,
  });
}

// Most common route_type in a feed folder, as a string — the folder's canonical
// mode (keeps each stop's mode set to one entry per folder it appears in).
function modalRouteType(routes: Route[]): string {
  const counts = new Map<string, number>();
  for (const r of routes)
    counts.set(
      String(r.route_type),
      (counts.get(String(r.route_type)) ?? 0) + 1,
    );
  let best = "";
  let bestN = -1;
  for (const [k, n] of counts)
    if (n > bestN) {
      bestN = n;
      best = k;
    }
  return best;
}

const NULLABLE = <T>(v: T | undefined): T | null => v ?? null;

/** A calendar row's operating days as a bitmask: Mon=bit0 … Sun=bit6.
 *
 *  The same shape as shapes.pat_days and the client's `days & (1 << weekday)` (app/filters/status.ts,
 *  app/api/search/vehicles.ts), so one convention covers the whole pipeline. Stored instead of the seven
 *  GTFS columns, which only ever got read back to fold into exactly this; the raw fields remain in the
 *  json blob, so /api/gtfs/calendar is byte-identical. */
const dayMask = (c: Calendar): number =>
  (c.monday ? 1 : 0) |
  (c.tuesday ? 2 : 0) |
  (c.wednesday ? 4 : 0) |
  (c.thursday ? 8 : 0) |
  (c.friday ? 16 : 0) |
  (c.saturday ? 32 : 0) |
  (c.sunday ? 64 : 0);

// ─── schema ────────────────────────────────────────────────────────────────────
function createSchema(db: DatabaseSync) {
  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA temp_store = MEMORY;
    -- ─── GTFS tables, alphabetical ──────────────────────────────────────────────
    CREATE TABLE agency (
      -- NOT NULL is not redundant: SQLite permits NULL in a non-INTEGER PRIMARY KEY, and several of
      -- them, which would defeat the uniqueness the key is there to state. GTFS makes agency_id only
      -- CONDITIONALLY required (a single-agency feed may omit it), so the insert falls back to
      -- agency_name - the same key agencyById already dedupes on - rather than storing NULL.
      agency_id TEXT PRIMARY KEY NOT NULL,  -- the only promoted field: ?agency_id= filters on it
      json      TEXT NOT NULL               -- pure GTFS Agency object, as sent to the client
    );
    -- calendar / calendar_dates hold every feed (feed column disambiguates
    -- service_ids that repeat across feeds); the whole-table blob stays tram-only.
    CREATE TABLE calendar (
      service_id TEXT NOT NULL,
      feed       TEXT NOT NULL,
      -- All three are Required in calendar.txt. NOT NULL holds the shape, but note what it cannot
      -- check: dayMask returns 0 when every day field is falsy, so a feed that OMITS monday…sunday
      -- stores "runs no days" rather than failing. Catching that needs validateCalendar, not a column.
      days       INTEGER NOT NULL, -- operating days as a bitmask, Mon=bit0 … Sun=bit6 (see dayMask).
                                   -- The raw monday…sunday fields stay in the json blob, so the
                                   -- mirror output is unchanged.
      start_date TEXT NOT NULL,
      end_date   TEXT NOT NULL,
      json       TEXT NOT NULL,
      -- service_id is NOT unique: 'T3' appears in 7 feeds (5,951 distinct ids over 6,089 rows). The
      -- composite is the real identity, and it is how the app joins — see the calendar JOIN in
      -- app/api/util.ts, which matches on feed AND service_id. Its implicit index leads with
      -- service_id, so it also serves the ?service_id= filter and replaces idx_calendar_service.
      PRIMARY KEY (service_id, feed)
    );
    CREATE TABLE calendar_dates (
      service_id     TEXT NOT NULL,
      feed           TEXT NOT NULL,
      date           TEXT NOT NULL,
      exception_type INTEGER NOT NULL,  -- Required by GTFS. 1 adds service, 2 removes it. PTV only ever
                                        -- sends 2 (all 89,451 rows), but activeServices branches on
                                        -- both, so the add path stays supported.
      json           TEXT NOT NULL,
      -- DATE LEADS, and that is the point. Only (service_id, feed, date) is unique — service_id alone is
      -- 5,906 distinct over 89,451 rows, one row per exception date — but the only query that runs is
      -- activeServices' WHERE date = ?, and a service_id-leading index leaves that a full scan
      -- (measured 2.2ms vs 0.34ms). This ordering is both the uniqueness constraint and that query's
      -- index, replacing idx_calendar_dates_service. The ?service_id= filter falls back to a scan, which
      -- it can afford: no caller, and 1.8ms at this size.
      PRIMARY KEY (date, service_id, feed)
    );
    CREATE TABLE levels (
      level_id TEXT PRIMARY KEY NOT NULL,  -- required by GTFS; level_index stays in the blob
      json     TEXT NOT NULL
    );
    CREATE TABLE pathways (
      -- pathway_id IS unique per GTFS; the feed only looks otherwise because a station served by
      -- several modes declares its pathways once per feed folder. All 1,218 surplus rows were EXACT
      -- duplicates (Southern Cross alone repeats x3), so the key dedupes rather than disambiguating —
      -- hence INSERT OR REPLACE, as levels does, and no feed column to break the tie.
      pathway_id   TEXT PRIMARY KEY NOT NULL,
      from_stop_id TEXT NOT NULL,  -- → stops.stop_id (0 orphans; see the note on foreign keys below)
      to_stop_id   TEXT NOT NULL,  -- → stops.stop_id
      json         TEXT NOT NULL   -- pathway_mode and is_bidirectional live here, both Required,
                                   -- both present on every row
    );
    CREATE TABLE routes (
      -- route_type is promoted because it is the selective half of every route predicate. short_name is
      -- NOT: it is filtered on in six places, but this table is 1,112 rows and short_name carries no
      -- index, so the column version scanned too (0.027ms vs 0.034ms against json_extract). Callers read
      -- it out of the blob; getRoutesData and the payload builder already parse that blob anyway.
      route_id   TEXT PRIMARY KEY NOT NULL,
      route_type INTEGER NOT NULL,
      json       TEXT NOT NULL
    );
    CREATE TABLE stop_times (
      -- (trip_id, stop_sequence) is stop_times.txt's own primary key and is exactly unique here
      -- (12,101,547 of 12,101,547). WITHOUT ROWID because this table IS that key: it replaces
      -- idx_stop_times_trip, and every call site reads "WHERE trip_id = ? ORDER BY stop_sequence", which
      -- the key order satisfies without a sort step. Measured on a 684,922-row sample: ~6% smaller than
      -- the rowid layout it replaces (so roughly -70 MB at full size) and ~27% faster on the
      -- GROUP BY trip_id aggregates in buildStopFields and the shapes payload.
      trip_id        TEXT NOT NULL,
      stop_sequence  INTEGER NOT NULL,
      -- stop_id is only CONDITIONALLY required: GTFS-Flex feeds state a location_group_id or
      -- location_id instead, which is why types/gtfs/stop-time.ts and validateStopTimes both mark it
      -- optional. PTV publishes no Flex and has 0 nulls, but NOT NULL here would reject a spec-valid
      -- feed, so the constraint stays off.
      stop_id        TEXT,
      -- arrival/departure are conditionally required too (timepoints and trip ends); 66 rows lack both.
      arrival_time   TEXT,
      departure_time TEXT,
      stop_headsign  TEXT,     -- optional, and absent on 99.1% of rows
      pickup_type    INTEGER,  -- optional
      drop_off_type  INTEGER,  -- optional
      PRIMARY KEY (trip_id, stop_sequence)
    ) WITHOUT ROWID;
    CREATE TABLE stops (
      -- Only what SQL acts on is promoted. stop_name/stop_lat/stop_lon were SELECT-list only and are
      -- duplicated in the blob (as name/lat/lon); the feed column was never read at all. The one loss is
      -- feed's tram-stop name form ("Glenferrie Rd/Wattletree Rd #45") where TramTracker's differs —
      -- 1,619 stops, all trams, none rail — and the flag number it carries is already extracted into
      -- the blob's stopNumber for all 1,624 tram stops, so nothing downstream depends on it.
      stop_id        TEXT PRIMARY KEY NOT NULL,
      parent_station TEXT,     -- WHERE/JOIN in 3 places; Conditionally Required in GTFS, 28,350 null
      location_type  INTEGER,  -- WHERE location_type = 1 (generate-station-ids); Optional, 28,899 null
      json           TEXT NOT NULL  -- the app's normalised Stop, not the raw GTFS row
    );
    CREATE TABLE transfers (
      -- SPECULATIVE PROMOTION, and the only one in this schema. Nothing queries this table today; these
      -- columns exist for the planned "this train continues as …" lookups. The table is 15,397 rows, so
      -- five columns and three indexes cost a few hundred KB.
      --
      -- WHAT THIS TABLE IS: every row is an in-seat transfer (transfer_type 4) where from_stop_id ==
      -- to_stop_id, the from_trip TERMINATES at that platform, and the to_trip leaves it a median 3
      -- minutes later. Flinders Street's platforms and Town Hall's two, i.e. the through-running pairs
      -- (Sunbury<->Pakenham/Cranbourne, Sandringham<->Werribee, Hurstbridge<->Mernda, …). It maps 1:1
      -- onto the block_id chain the Services panel already derives: 15,397 block transitions, 15,397
      -- transfer rows, 100% overlap. The difference is semantic, not coverage — a block says ONE VEHICLE
      -- runs both trips; transfer_type 4 says PASSENGERS MAY STAY ABOARD. Only the latter licenses
      -- telling someone not to get off.
      --
      -- Nullability follows the spec, not this feed. Only transfer_type is Required; the trip ids are
      -- populated for trip-to-trip transfers (types 4/5) and would be NULL on an ordinary stop-to-stop
      -- one (0-3), which PTV does not publish today but may. That is also why from_trip_id is not the
      -- primary key despite being unique here: SQLite permits several NULLs in a non-INTEGER key, so it
      -- would quietly stop enforcing anything the day such a row arrives.
      from_stop_id  TEXT,
      to_stop_id    TEXT,
      from_trip_id  TEXT,
      to_trip_id    TEXT,
      -- ALWAYS filter on this. Every row is 4 today, but the enum includes NotPossible (3) and
      -- NoInSeatTransfer (5) — reading the table without checking would tell a passenger to stay on a
      -- train they must leave.
      transfer_type INTEGER NOT NULL,
      json          TEXT NOT NULL
    );
    CREATE TABLE trips (
      -- Six of these are genuinely filtered: route_id (WHERE .. IN), shape_id (idx_trips_shape),
      -- direction_id (WHERE direction_id IN (0,1)), service_id + feed (the composite JOIN calendar),
      -- block_id (self-join + WHERE .. IN). headsign is the exception — SELECT-list only in SQL, but
      -- matched on in JS when build-skips groups patterns into merge_groups by path + headsign.
      --
      -- Kept as a ROWID table deliberately. WITHOUT ROWID measured 12.5 MB LARGER here (145.4 vs 132.9),
      -- because the three secondary indexes would each carry the full ~20-char trip_id instead of a
      -- compact rowid. The opposite call to stop_times, where the key REPLACED an index.
      trip_id      TEXT PRIMARY KEY NOT NULL,
      route_id     TEXT NOT NULL,   -- Required
      service_id   TEXT NOT NULL,   -- Required. → calendar.service_id, paired with feed
      feed         TEXT NOT NULL,   -- ours, not GTFS: the feed folder, set unconditionally by ingest
      shape_id     TEXT,            -- Optional
      direction_id INTEGER,         -- Optional
      headsign     TEXT,            -- Optional; 938 null
      block_id     TEXT,            -- Optional; 300,696 null (metro trains only)
      json         TEXT NOT NULL    -- pure GTFS Trip object, as sent to the client
    );
    -- ─── ours, not in the feed ──────────────────────────────────────────────────
    -- geometries holds shapes.txt's actual content (deduped); shapes is the classification pass's
    -- output, keyed by a GTFS shape_id but otherwise entirely ours. skips is built later, by
    -- scripts/build-skips.ts, so it is not declared here.
    -- Deduped geometries: PTV reissues identical geometry under many shape_ids
    -- (rail is ~97% dupes), so unique polylines live once here, keyed by index.
    CREATE TABLE geometries (
      idx    INTEGER PRIMARY KEY,   -- position in the {g} array sent to the client
      coords TEXT                   -- flat [lat, lon, lat, lon, …], sequence-ordered
    );
    -- One row per shape_id: which geometry it uses + its variant classification.
    -- The client's {g,s} / {g,s,m} shape payloads are assembled from these.
    --
    -- OURS, not GTFS. shape_id is the only field shapes.txt contributes; the feed's actual content —
    -- the points — lives in geometries. This table is the OUTPUT OF THE CLASSIFICATION PASS, which is
    -- why most of it cannot be obtained by joining. See the two groups below.
    --
    -- ONLY THE FIRST THREE ARE NOT NULL. Every other column is null for a shape no trip uses: ingest
    -- writes a null for all of them when there is no meta, so following the data (0 nulls today)
    -- rather than the code would declare a constraint the writer can already violate.
    CREATE TABLE shapes (
      shape_id  TEXT PRIMARY KEY NOT NULL,
      geom_idx  INTEGER NOT NULL,  -- → geometries.idx (this is s[shape_id]); structural, 0 orphans

      -- THE REPRESENTATIVE TRIP. Joinable in principle, and route_id/direction would be SAFE to join:
      -- 0 of 10,679 shapes have trips that disagree on either. headsign is NOT — 100 shapes carry
      -- several (2-CBE-vpt-1.13.R has three), so the stored value is an arbitrary pick that ingest
      -- froze, and not even the most common one. They stay as columns because they are filtered on
      -- (route_id in 8 predicates, direction in 4) and because keeping the four together is what makes
      -- them consistent with EACH OTHER: build-skips groups merge_group by path + headsign, so an
      -- unfrozen headsign would make that grouping non-deterministic between ingests.
      route_id  TEXT,
      trip_id   TEXT,
      headsign  TEXT,
      direction INTEGER,

      -- THE CLASSIFICATION. pattern hashes a trip's ordered stop_ids and interns them to a small
      -- integer; merge_group needs geometry comparison in build-skips. Neither is expressible in SQL.
      -- kind is the ONLY flag now (see ShapeKind in types/shape.ts). is_main was a second one saying
      -- almost the same thing, and the two disagreed: the synthetic-feed pass forced is_main without
      -- touching kind. default = the shape the browse map fetches on load, depot = its last stop is a
      -- tram depot (a TramTracker StopNo list bridged at ingest, so trams only), alternative = the rest.
      kind      TEXT,      -- main | depot | alternative  (null if no trips)
      pattern   INTEGER,   -- stop-pattern id: shapes with the same ordered stop
                           -- sequence share it (PTV reissues one pattern under many
                           -- shape_ids); this is how the client groups variants
      -- pat_trips / pat_days USED TO LIVE HERE: per-pattern aggregates stored on every shape sharing
      -- the pattern (2.8x duplication — 10,679 shapes, 3,848 patterns). They were the only columns this
      -- table ever held that SQL can recompute, so they are joined for now — see patternTripCounts and
      -- patternDayMasks in app/api/util.ts, which cache them for the day. The payload is unchanged; the
      -- client still receives them as meta.trips / meta.days, which it needs because it builds variants
      -- from shapes and never has the trips table.
      merge_group INTEGER  -- variant-merge group (populated by build-skips): lowest pattern id of
                           -- patterns that share this pattern full physical path + headsign; null
                           -- when it merges with nothing (client falls back to pattern)
    );
  `);
}

function createIndexes(db: DatabaseSync) {
  db.exec(`
    CREATE INDEX idx_stop_times_stop ON stop_times(stop_id);
    CREATE INDEX idx_trips_shape ON trips(shape_id);
    CREATE INDEX idx_trips_route_dir ON trips(route_id, direction_id);
    CREATE INDEX idx_trips_block ON trips(block_id);
    CREATE INDEX idx_pathways_from ON pathways(from_stop_id);
    -- The two trip lookups are the point of the table; the stop one is insurance (14 distinct values
    -- today, because every row is the same-platform through-running case).
    CREATE INDEX idx_transfers_from_trip ON transfers(from_trip_id);
    CREATE INDEX idx_transfers_to_trip ON transfers(to_trip_id);
    CREATE INDEX idx_transfers_from ON transfers(from_stop_id);
  `);
}

// ─── main ingest ─────────────────────────────────────────────────────────────
async function ingest(archivePath: string) {
  await rm(DB_PATH, { force: true });
  const db = new DatabaseSync(DB_PATH);
  createSchema(db);

  const insStopTime = db.prepare(
    `INSERT INTO stop_times (trip_id, stop_sequence, stop_id, arrival_time, departure_time, stop_headsign, pickup_type, drop_off_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insTrip = db.prepare(
    `INSERT OR REPLACE INTO trips (trip_id, route_id, shape_id, direction_id, headsign, service_id, block_id, feed, json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insRoute = db.prepare(
    `INSERT OR REPLACE INTO routes (route_id, route_type, json) VALUES (?, ?, ?)`,
  );
  const insGeom = db.prepare(
    `INSERT INTO geometries (idx, coords) VALUES (?, ?)`,
  );
  const insShape = db.prepare(
    `INSERT OR REPLACE INTO shapes
       (shape_id, geom_idx, route_id, trip_id, headsign, direction, kind, pattern)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insStop = db.prepare(
    `INSERT OR REPLACE INTO stops (stop_id, parent_station, location_type, json)
     VALUES (?, ?, ?, ?)`,
  );
  const insAgency = db.prepare(
    `INSERT INTO agency (agency_id, json) VALUES (?, ?)`,
  );
  const insLevel = db.prepare(
    `INSERT OR REPLACE INTO levels (level_id, json) VALUES (?, ?)`,
  );
  const insCalendar = db.prepare(
    `INSERT INTO calendar (service_id, feed, days, start_date, end_date, json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insCalendarDate = db.prepare(
    `INSERT INTO calendar_dates (service_id, feed, date, exception_type, json) VALUES (?, ?, ?, ?, ?)`,
  );
  const insPathway = db.prepare(
    `INSERT OR REPLACE INTO pathways (pathway_id, from_stop_id, to_stop_id, json) VALUES (?, ?, ?, ?)`,
  );
  const insTransfer = db.prepare(
    `INSERT INTO transfers (from_stop_id, to_stop_id, from_trip_id, to_trip_id, transfer_type, json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  // In-memory accumulators — all small (stops are ~31k; the shape dedup index is
  // bounded by the number of unique geometries). Everything is written to SQLite;
  // only the derived shape structures also become blobs.
  const stopsById = new Map<string, IngestStop>();
  const stopModes = new Map<string, Set<string>>();
  const g: number[][] = []; // unique shape geometries
  const s: Record<string, number> = {}; // shape_id → index into g
  const byKey = new Map<string, number>(); // geometry key → index (dedup)
  // Small reference tables — deduped by id across folders (agencies/levels repeat
  // across feeds), or concatenated where there is no natural key.
  const agencyById = new Map<string, Agency>();
  const levelById = new Map<string, Level>();
  const pathways: Pathway[] = [];
  const transfers: Transfer[] = [];

  const foldersOf = (e: Record<string, unknown>) =>
    Object.keys(e)
      .map((n) => /^([^/]+)\/google_transit\.zip$/.exec(n)?.[1])
      .filter((f): f is string => !!f)
      .sort((a, b) => Number(a) - Number(b));

  const outer = new StreamZip.async({ file: archivePath });
  const folders = foldersOf(await outer.entries());
  log(`Found ${folders.length} feed folders:`, folders.join(", "));

  // Optional synthetic feed (SRL / Melbourne Airport Rail) — a second zip-of-zips. Each folder's
  // routes get feed = the folder name (srl/mar) rather than their route_type, like the SkyBus branch
  // below, so route_type-900 lines still land under their own mode filter.
  type Archive = InstanceType<typeof StreamZip.async>;
  let futureArchive: Archive | undefined;
  let futureFolders: string[] = [];
  if (existsSync(FUTURE_ZIP)) {
    futureArchive = new StreamZip.async({ file: FUTURE_ZIP });
    futureFolders = foldersOf(await futureArchive.entries());
    log(`Found ${futureFolders.length} synthetic feed folders:`, futureFolders.join(", ")); // prettier-ignore
  }

  const jobs: { archive: Archive; feedOverride?: string; folder: string }[] = [
    ...folders.map((folder) => ({ folder, archive: outer })),
    ...futureFolders.map((folder) => ({
      folder,
      archive: futureArchive!,
      feedOverride: folder,
    })),
  ];

  const syntheticRouteIds: string[] = []; // routes from the future feed(s) — forced default below

  for (const { folder, archive, feedOverride } of jobs) {
    const innerBuf = await archive.entryData(`${folder}/google_transit.zip`);
    const zip = await new JSZip().loadAsync(innerBuf);

    // routes.txt (small) — sets the folder's canonical mode.
    let folderMode = "";
    {
      const lines = fileLines(zip, "routes.txt");
      const routes: Route[] = [];
      if (lines)
        for await (const r of parseRows(Filename.Routes, lines))
          routes.push(r as Route);
      folderMode =
        feedOverride ??
        (folder === SKYBUS_FOLDER ? "skybus" : modalRouteType(routes));
      if (feedOverride)
        syntheticRouteIds.push(...routes.map((r) => r.route_id));
      db.exec("BEGIN");
      for (const r of routes) {
        r.feed = folderMode as Feed; // folderMode is a route_type string or "skybus" — all valid Feed values
        // The source tags rail replacement buses as UrbanRail (400, same as metro trains). Retag them to
        // the GTFS extended "Rail Replacement Bus Service" (714) so a bus is typed as a bus, and give
        // them the matching FEED so they group as their own mode rather than riding inside Metro Train —
        // they are a different service, they are not part of the train network, and every consumer keys
        // modes off `feed ?? route_type`. Markers: PTV's "-R:" route-id convention + the "Replacement
        // Bus" short_name.
        if (
          r.route_id.endsWith("-R:") ||
          r.route_short_name === "Replacement Bus"
        ) {
          r.route_type = RouteType.ReplacementBus;
          r.feed = Feed.ReplacementBus;
        }
        insRoute.run(r.route_id, r.route_type, JSON.stringify(r));
      }
      db.exec("COMMIT");
    }

    // trips.txt — streamed into SQLite.
    {
      const lines = fileLines(zip, "trips.txt");
      if (lines) {
        let n = 0;
        db.exec("BEGIN");
        for await (const row of parseRows(Filename.Trips, lines)) {
          const t = row as Trip;
          insTrip.run(
            t.trip_id,
            t.route_id,
            NULLABLE(t.shape_id),
            NULLABLE(t.direction_id),
            NULLABLE(t.trip_headsign),
            t.service_id,
            NULLABLE(t.block_id),
            folder,
            JSON.stringify(t),
          );
          if (++n % BATCH === 0) {
            db.exec("COMMIT");
            db.exec("BEGIN");
          }
        }
        db.exec("COMMIT");
        log(`  folder ${folder} (${folderMode}): ${n} trips`);
      }
    }

    // stops.txt — small; kept in memory (deduped by stop_id, modes accumulated).
    {
      const lines = fileLines(zip, "stops.txt");
      if (lines)
        for await (const row of parseRows(Filename.Stops, lines)) {
          const st = row as IngestStop;
          st.feed = folder;
          stopsById.set(st.stop_id, st);
          if (folderMode) {
            let m = stopModes.get(st.stop_id);
            if (!m) stopModes.set(st.stop_id, (m = new Set()));
            m.add(folderMode);
          }
        }
    }

    // shapes.txt — streamed, grouped by shape_id (file is already grouped &
    // sequence-ordered). Deduped in memory into g/s; rows are written after the
    // loop, once trips are loaded and variant classification can be computed.
    await ingestShapes(zip, g, s, byKey);

    // stop_times.txt — the big one; streamed straight into SQLite (all feeds,
    // including the 565 MB bus file). Never held in memory.
    {
      const lines = fileLines(zip, "stop_times.txt");
      if (lines) {
        let n = 0;
        db.exec("BEGIN");
        for await (const row of parseRows(Filename.StopTimes, lines)) {
          const st = row as import("@/types/gtfs").StopTime;
          insStopTime.run(
            st.trip_id,
            st.stop_sequence,
            NULLABLE(st.stop_id),
            NULLABLE(st.arrival_time),
            NULLABLE(st.departure_time),
            NULLABLE(st.stop_headsign),
            NULLABLE(st.pickup_type),
            NULLABLE(st.drop_off_type),
          );
          if (++n % BATCH === 0) {
            db.exec("COMMIT");
            db.exec("BEGIN");
          }
        }
        db.exec("COMMIT");
        log(`  folder ${folder}: ${n} stop_times  (${rss()})`);
      }
    }

    // Small reference tables (agency/levels/pathways/transfers) — accumulate
    // across every folder for their whole-table endpoints.
    {
      const ag = fileLines(zip, "agency.txt");
      if (ag)
        for await (const r of parseRows(Filename.Agency, ag)) {
          const a = r as unknown as Agency;
          agencyById.set(a.agency_id ?? a.agency_name, a);
        }
      const lv = fileLines(zip, "levels.txt");
      if (lv)
        for await (const r of parseRows(Filename.Levels, lv)) {
          const l = r as unknown as Level;
          levelById.set(l.level_id, l);
        }
      const pw = fileLines(zip, "pathways.txt");
      if (pw)
        for await (const r of parseRows(Filename.Pathways, pw))
          pathways.push(r as unknown as Pathway);
      const tr = fileLines(zip, "transfers.txt");
      if (tr)
        for await (const r of parseRows(Filename.Transfers, tr))
          transfers.push(r as unknown as Transfer);
    }

    // calendar / calendar_dates: every feed goes into the tables, tagged with
    // its feed folder (service_ids can repeat across feeds).
    {
      const cl = fileLines(zip, "calendar.txt");
      if (cl) {
        db.exec("BEGIN");
        for await (const r of parseRows(Filename.Calendar, cl)) {
          const c = r as Calendar;
          insCalendar.run(
            c.service_id,
            folder,
            dayMask(c),
            c.start_date,
            c.end_date,
            JSON.stringify(c),
          );
        }
        db.exec("COMMIT");
      }
      const cd = fileLines(zip, "calendar_dates.txt");
      if (cd) {
        db.exec("BEGIN");
        for await (const r of parseRows(Filename.CalendarDates, cd)) {
          const d = r as CalendarDate;
          insCalendarDate.run(
            d.service_id,
            folder,
            d.date,
            d.exception_type,
            JSON.stringify(d),
          );
        }
        db.exec("COMMIT");
      }
    }
  }
  await outer.close();
  await futureArchive?.close();

  // Attach accumulated mode sets to the surviving stop records.
  for (const [id, stop] of stopsById) {
    const m = stopModes.get(id);
    if (m) stop.modes = [...m].sort();
  }

  // Overlay tram-stop accessibility from TramTracker (GTFS has none for trams).
  log("Enriching tram stop accessibility from TramTracker…");
  const tramAccessUpdated = await enrichTramStopAccess(stopsById);
  log(`  tram stops updated=${tramAccessUpdated}`);

  // Populate the remaining raw tables now that cross-folder derivations (stop
  // modes) are finalised. All small, so a single transaction each.
  db.exec("BEGIN");
  for (const stop of stopsById.values())
    insStop.run(
      stop.stop_id,
      NULLABLE(stop.parent_station),
      NULLABLE(stop.location_type),
      JSON.stringify(stop),
    );
  for (const a of agencyById.values())
    // agency_id ?? agency_name mirrors agencyById's key: GTFS lets a single-agency feed omit the id,
    // and the column is NOT NULL, so the name stands in as the identity rather than storing NULL.
    insAgency.run(a.agency_id ?? a.agency_name, JSON.stringify(a));
  for (const l of levelById.values())
    insLevel.run(l.level_id, JSON.stringify(l));
  for (const p of pathways)
    insPathway.run(
      p.pathway_id,
      p.from_stop_id,
      p.to_stop_id,
      JSON.stringify(p),
    );
  for (const t of transfers)
    insTransfer.run(
      NULLABLE(t.from_stop_id),
      NULLABLE(t.to_stop_id),
      NULLABLE(t.from_trip_id),
      NULLABLE(t.to_trip_id),
      t.transfer_type,
      JSON.stringify(t),
    );
  db.exec("COMMIT");

  log("Creating indexes…");
  createIndexes(db);

  // Rail stop modes come from folder membership above (coarse); refine them to the
  // route_types actually serving each stop so metro/regional/interstate platforms
  // colour correctly at interchanges. Needs the trip index just created.
  log("Reclassifying rail stop modes by service…");
  const rc = fixRailStopModes(db);
  log(`  rail-served stops=${rc.served}, stops updated=${rc.changed}`);

  // Fill in platform_codes the feed omits (e.g. Southern Cross metro platforms) so the Platforms list
  // can label them. Real feed codes always win — see scripts/fix-stop-platforms.ts.
  log("Patching missing stop platform codes…");
  const pp = fixStopPlatforms(db);
  log(`  platform codes patched=${pp.patched}`);

  // Rail-replacement bus stops lose their folder mode to the pass above and have no rail service to put
  // one back, so stamp the Replacement Bus mode from the sentinel platform_code — which the platform
  // pass has only just finished minting. See scripts/fix-replacement-bus-modes.ts.
  log("Stamping rail-replacement bus stop modes…");
  const rb = fixReplacementBusModes(db);
  log(`  replacement-bus stops stamped=${rb.stamped}`);

  // Put the handful of stops the feed publishes on the wrong side of the road back on their own track —
  // see scripts/fix-stop-coords.ts. Applied only while the feed still carries the coordinate each entry
  // was measured against.
  log("Fixing wrong-sided stop coordinates…");
  const sc = fixStopCoords(db);
  log(`  stop coordinates moved=${sc.moved}`);

  // ─── shape tables (geometries + per-shape classification) ───────────────────
  // The client's {g,s} and {g,s,m} shape payloads are assembled from these at
  // request time — no blobs. Geometries are the deduped {g} array; each shape row
  // records its geometry index plus variant metadata.
  log("Building shape tables…");
  db.exec("BEGIN");
  for (let i = 0; i < g.length; i++) insGeom.run(i, JSON.stringify(g[i]));
  db.exec("COMMIT");

  const shapeStops = computeShapeStops(db); // feeds kind classification only
  const { meta, mainIds } = classifyShapes(
    db,
    shapeStops,
    new Set(syntheticRouteIds),
  );

  db.exec("BEGIN");
  for (const shapeId of Object.keys(s)) {
    const mm = meta.get(shapeId);
    insShape.run(
      shapeId,
      s[shapeId],
      mm ? mm.route_id : null,
      mm ? mm.trip_id : null,
      mm ? mm.headsign : null,
      mm ? mm.direction : null,
      mm ? mm.kind : null,
      mm ? mm.pattern : null,
    );
  }
  db.exec("COMMIT");

  // Synthetic feeds (SRL/MAR) are single alignments whose divergent branches + construction stages
  // must ALL draw, not just the busiest pattern per direction — force every such shape to default.
  // This used to set is_main and leave kind alone, so the two disagreed on 8 SRL shapes: is_main said
  // draw, kind said alternative, and route-geojson derives the layer filter from kind.
  // (`feed` lives in routes.json, not a column, so target the collected synthetic route_ids directly.)
  if (syntheticRouteIds.length) {
    const placeholders = syntheticRouteIds.map(() => "?").join(",");
    const res = db
      .prepare(
        `UPDATE shapes SET kind = '${ShapeKind.Default}' WHERE route_id IN (${placeholders})`,
      )
      .run(...syntheticRouteIds);
    log(`  forced kind=default on ${res.changes} synthetic-feed shapes`);
  }

  correctShapes(db);

  // Skip edges + variant merge groups. Called here rather than left to `pnpm migrate:skips` because
  // shapes.kind depends on it: the canonical-line rule that decides what the map draws needs to know
  // which patterns skip stops, and a separate step is one anyone can forget — leaving the rendered set
  // silently wrong. Still runnable standalone (see scripts/build-skips.ts).
  log("Building skip edges and merge groups…");
  const skips = buildSkips(db);
  log(
    `  ${skips.edges} skip edges, ${skips.merged} merge groups across ${skips.routes} route/direction pairs` +
      ` (${skips.cycles} cyclic skipped) in ${skips.seconds.toFixed(1)}s`,
  );

  // The stop fields that are ours, not GTFS's (direction_id, ptv_id). Needs shapes classified (a tram
  // diversion doesn't get a direction vote) and every feed's stop_times in place. Static until the next
  // ingest, which is the point of doing it here.
  const stopFields = buildStopFields(db);
  log(
    `  stop fields direction=${stopFields.directions} (ambiguous=${stopFields.ambiguous})` +
      ` ptvId=${stopFields.ptvIds} stopNumber=${stopFields.stopNumbers} tramTrackerOnly=${stopFields.unmapped}`,
  );

  const tables = [
    "agency",
    "calendar",
    "calendar_dates",
    "levels",
    "pathways",
    "routes",
    "shapes",
    "stops",
    "stop_times",
    "transfers",
    "trips",
  ];
  const counts = tables
    .map(
      (t) =>
        `${t}=${(db.prepare(`SELECT COUNT(*) c FROM ${t}`).get() as { c: number }).c}`,
    )
    .join(", ");
  db.close();
  log(`Done. Tables: ${counts}, geometries=${g.length}.`);
  log(`Derived: ${meta.size} shape metas, ${mainIds.size} main shapes.`);
  log("Peak", rss());
}

// Stream one feed's shapes.txt: flush each shape as soon as the id changes,
// deduping geometries into the shared g/s/byKey accumulators (no DB writes here —
// the shape rows are written after the loop, once classification is possible).
async function ingestShapes(
  zip: JSZip,
  g: number[][],
  s: Record<string, number>,
  byKey: Map<string, number>,
) {
  const lines = fileLines(zip, "shapes.txt");
  if (!lines) return;
  let curId: string | null = null;
  let pts: Array<[number, number, number]> = []; // [seq, lat, lon]

  const flush = () => {
    if (curId === null || pts.length === 0) return;
    pts.sort((a, b) => a[0] - b[0]);
    const coords = new Array<number>(pts.length * 2);
    for (let i = 0; i < pts.length; i++) {
      coords[i * 2] = pts[i][1];
      coords[i * 2 + 1] = pts[i][2];
    }
    const key = coords.join(",");
    let idx = byKey.get(key);
    if (idx === undefined) {
      idx = g.length;
      g.push(coords);
      byKey.set(key, idx);
    }
    s[curId] = idx;
    pts = [];
  };

  for await (const row of parseRows(Filename.Shapes, lines)) {
    const sh = row as Shape;
    const id = sh.shape_id;
    if (!id) continue;
    if (id !== curId) {
      flush();
      curId = id;
    }
    pts.push([sh.shape_pt_sequence ?? 0, sh.shape_pt_lat, sh.shape_pt_lon]);
  }
  flush();
}

// shape_id → ordered stop_id[] for a representative trip, for every non-bus shape.
// Computed with SQL: pick one trip per shape, then read that trip's stops.
function computeShapeStops(db: DatabaseSync): Record<string, string[]> {
  const reps = db
    .prepare(
      `SELECT shape_id, MIN(trip_id) AS trip_id FROM trips
       WHERE shape_id IS NOT NULL AND shape_id != '' AND feed != ?
       GROUP BY shape_id`,
    )
    .all(BUS_FOLDER) as Array<{ shape_id: string; trip_id: string }>;
  const stopsOfTrip = db.prepare(
    `SELECT stop_id FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence`,
  );
  const result: Record<string, string[]> = {};
  for (const { shape_id, trip_id } of reps) {
    const rows = stopsOfTrip.all(trip_id) as Array<{ stop_id: string | null }>;
    if (rows.length) result[shape_id] = rows.map((r) => r.stop_id ?? "");
  }
  return result;
}




type ShapeMeta = {
  direction: number;
  headsign: string;
  kind: ShapeKind;
  pattern: number;
  route_id: string;
  trip_id: string;
};

// Per-shape variant classification, computed from trips + stop_times:
//   meta    — { route_id, trip_id, headsign, direction, kind } for shapes with trips
//   mainIds — the most-served shape per (route_id, direction)
// These become the shapes table's metadata/is_main columns; the client's
// {g,s,m} payload is assembled from them at request time.
function classifyShapes(
  db: DatabaseSync,
  shapeStops: Record<string, string[]>,
  // Routes whose variants should be split by headsign as well as stop sequence (the synthetic
  // SRL/MAR feed, where alternative alignments share stops but not headsign).
  futureRouteIds: Set<string>,
): { mainIds: Set<string>; meta: Map<string, ShapeMeta> } {
  // Representative trip per shape (any trip is fine — stops along a shape match).
  const reps = db
    .prepare(
      `SELECT shape_id, route_id, COALESCE(direction_id, 0) AS dir, trip_id, headsign FROM trips
       WHERE shape_id IS NOT NULL AND shape_id != '' GROUP BY shape_id`,
    )
    .all() as Array<{
    dir: number;
    headsign: string | null;
    route_id: string;
    shape_id: string;
    trip_id: string;
  }>;

  // Stop-pattern id per shape: hash the representative trip's ordered stop_ids and
  // intern each distinct sequence to a small integer. Shapes that stop at the same
  // places in the same order (PTV's reissued-per-service-period shape_ids, or two
  // shapes that merely differ in geometry) collapse to one id; genuinely different
  // stopping patterns (expresses, short-workings) get distinct ids. This is what the
  // client groups variants by, so every unique stop pattern surfaces as a variant.
  const stopsOfTrip = db.prepare(
    `SELECT stop_id FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence`,
  );
  const patternIds = new Map<string, number>();
  const patternOf = (
    shapeId: string,
    tripId: string,
    headsignKey: string | null,
  ): number => {
    // Reuse the non-bus stop lists already read for classification; query the rest
    // (buses) on demand — indexed by trip_id, so cheap even across every bus shape.
    const stops =
      shapeStops[shapeId] ??
      (stopsOfTrip.all(tripId) as Array<{ stop_id: string | null }>).map(
        (r) => r.stop_id ?? "",
      );
    // Intern the ordered stop sequence. Ids are shared across routes, but the client
    // groups variants per route, so cross-route id reuse is harmless. Synthetic feeds
    // (SRL/MAR) fold the headsign in (headsignKey non-null) so two alternative alignments
    // that serve the SAME stops (SRL North's Stage 2A/2B) stay DISTINCT variants; real
    // feeds pass null, so their same-stops reissues still collapse to one pattern.
    const sig =
      headsignKey != null
        ? `${headsignKey}\x1f${stops.join(",")}`
        : stops.join(",");
    let id = patternIds.get(sig);
    if (id === undefined) patternIds.set(sig, (id = patternIds.size));
    return id;
  };

  /**
   * THE MAIN VARIANT IS A PATTERN, NOT A SHAPE_ID.
   *
   * PTV reissues a route's path under a new shape_id for every service period, so one physical
   * variant arrives as several shapes that stop at the same places in the same order. Route 86's
   * direction 0 is four of them — 5.3.H, 6.1.H, 7.1.H and 8.3.H — each carrying all 1315 trips.
   *
   * This used to take the single busiest SHAPE per route+direction, with a strictly-greater test, so
   * exactly one of those four won and the ordering of a GROUP BY decided which. The other three were
   * `is_main = 0`, which for a tram means variantSuffix appends "a": every 86 on three quarters of
   * the reissues was badged "86a", on a route that has no 86a.
   *
   * Counting by pattern instead flags ALL the shapes of the winning variant, which is what the flag
   * has always meant. The pattern ids are interned just above and already collapse reissues — the
   * knowledge was here, it just was not used for this.
   */
  const patternByShape = new Map<string, number>();
  for (const r of reps)
    patternByShape.set(
      r.shape_id,
      patternOf(
        r.shape_id,
        r.trip_id,
        futureRouteIds.has(r.route_id) ? (r.headsign ?? "") : null,
      ),
    );

  const tripsPerShape = new Map<string, number>();
  for (const row of db
    .prepare(
      `SELECT shape_id, COUNT(*) AS c FROM trips
       WHERE shape_id IS NOT NULL AND shape_id != '' GROUP BY shape_id`,
    )
    .all() as Array<{ c: number; shape_id: string }>)
    tripsPerShape.set(row.shape_id, row.c);

  // Trips summed ACROSS the shapes that share a pattern, per route+direction.
  const byRouteDir = new Map<string, Map<number, number>>();
  for (const r of reps) {
    const key = `${r.route_id}:${r.dir}`;
    const pattern = patternByShape.get(r.shape_id);
    if (pattern == null) continue;
    let perPattern = byRouteDir.get(key);
    if (!perPattern) byRouteDir.set(key, (perPattern = new Map()));
    perPattern.set(
      pattern,
      (perPattern.get(pattern) ?? 0) + (tripsPerShape.get(r.shape_id) ?? 0),
    );
  }
  const mainPatternByRouteDir = new Map<string, number>();
  for (const [key, perPattern] of byRouteDir) {
    let best: number | null = null;
    let bestTrips = -1;
    for (const [pattern, trips] of perPattern)
      // Strictly greater still, but the ties it used to split are now summed into one entry, so a
      // tie here is between genuinely different stopping patterns — where picking either is fine.
      if (trips > bestTrips) {
        best = pattern;
        bestTrips = trips;
      }
    if (best != null) mainPatternByRouteDir.set(key, best);
  }

  const mainIds = new Set<string>();
  for (const r of reps) {
    const key = `${r.route_id}:${r.dir}`;
    if (patternByShape.get(r.shape_id) !== mainPatternByRouteDir.get(key))
      continue;
    mainIds.add(r.shape_id);
  }

  // Resolved once: the depot list is kept as TramTracker StopNos and crosses the bridge here.
  const depotStops = depotStopIds();
  const meta = new Map<string, ShapeMeta>();
  for (const r of reps) {
    const stops = shapeStops[r.shape_id] ?? [];
    const lastStop = stops[stops.length - 1];
    // main is EXACTLY the shape the map draws by default, nothing else. A short working whose stops are
    // a tail of the main run used to be classified main too — 445 shapes network-wide — but that was
    // invisible everywhere it mattered: the server never sends those shapes (mainLine decides that), so
    // the is_main layer filter never sees them, and variantSuffix badges them "a" like any other
    // alternative. The one place it did show was representativeRank's tiebreaker, whose stated reason is
    // "its geometry is already loaded" — which was false for exactly these shapes.
    let kind: ShapeKind;
    if (mainIds.has(r.shape_id)) kind = ShapeKind.Default;
    else if (lastStop && depotStops.has(lastStop)) kind = ShapeKind.Depot;
    else kind = ShapeKind.Alternative;
    meta.set(r.shape_id, {
      route_id: r.route_id,
      trip_id: r.trip_id,
      headsign: r.headsign ?? "",
      direction: r.dir,
      kind,
      pattern: patternByShape.get(r.shape_id) ?? 0,
    });
  }

  return { meta, mainIds };
}

// ─── Targeted geometry corrections ─────────────────────────────────────────────
// Delete known-bad segments the feed provides. Flag them in app/lib/shape-fixes.ts.

// Clean up every geometry: apply flagged segment replacements (Nicholson St spur,
// route 96 depot detour, etc. — PTV reuses the same broken run across variants,
// matched as a contiguous sub-sequence and swapped for a correction or deleted) and
// drop rogue spike points.
function correctShapes(db: DatabaseSync) {
  const rows = db.prepare(`SELECT idx, coords FROM geometries`).all() as Array<{
    coords: string;
    idx: number;
  }>;
  const upd = db.prepare(`UPDATE geometries SET coords = ? WHERE idx = ?`);
  const samePts = (a: Point[], b: Point[]) =>
    a.length === b.length &&
    a.every(
      (p, i) => p.latitude === b[i].latitude && p.longitude === b[i].longitude,
    );
  let changed = 0;
  let replacedGeoms = 0;
  let removedRogue = 0;
  db.exec("BEGIN");
  for (const row of rows) {
    const flat = JSON.parse(row.coords) as number[];
    const pts: Point[] = [];
    for (let i = 0; i < flat.length; i += 2)
      pts.push({ latitude: flat[i], longitude: flat[i + 1] });
    const afterSegments = replaceFlaggedSegments(pts);
    const fixed = removeRoguePoints(afterSegments, ROGUE_JUMP_METERS);
    // A replacement can keep the point count, so compare by content, not length.
    const segmentChanged = !samePts(afterSegments, pts);
    const rogueRemoved = afterSegments.length - fixed.length;
    if (segmentChanged || rogueRemoved > 0) {
      upd.run(
        JSON.stringify(fixed.flatMap((p) => [p.latitude, p.longitude])),
        row.idx,
      );
      changed++;
      if (segmentChanged) replacedGeoms++;
      removedRogue += rogueRemoved;
    }
  }
  db.exec("COMMIT");
  if (changed)
    log(
      `  corrected ${changed} geometr${changed === 1 ? "y" : "ies"} (${replacedGeoms} via segment replace, ${removedRogue} rogue pts)`,
    );
}

async function main() {
  await loadEnvLocal();
  await mkdir(DATA_DIR, { recursive: true });
  const zipArg = process.argv.indexOf("--zip");
  const explicit = zipArg !== -1 ? process.argv[zipArg + 1] : undefined;
  const archive = await ensureArchive(explicit);
  const t0 = Date.now();
  await ingest(archive);
  log(`Total ${(Date.now() - t0) / 1000}s`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
