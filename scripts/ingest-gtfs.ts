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
import { gunzipSync } from "node:zlib";
import { fixStopCoords } from "./fix-stop-coords";
import { fixReplacementBusModes } from "./fix-replacement-bus-modes";
import { fixStopPlatforms } from "./fix-stop-platforms";
import { fixRailStopModes } from "./fix-rail-stops";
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

// ─── schema ────────────────────────────────────────────────────────────────────
function createSchema(db: DatabaseSync) {
  db.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA temp_store = MEMORY;

    CREATE TABLE stop_times (
      trip_id        TEXT,
      stop_id        TEXT,
      stop_sequence  INTEGER,
      arrival_time   TEXT,
      departure_time TEXT,
      stop_headsign  TEXT,
      pickup_type    INTEGER,
      drop_off_type  INTEGER
    );
    CREATE TABLE trips (
      trip_id      TEXT PRIMARY KEY,
      route_id     TEXT,
      shape_id     TEXT,
      direction_id INTEGER,
      headsign     TEXT,
      service_id   TEXT,   -- → calendar.service_id (drives per-variant operating days)
      block_id     TEXT,   -- GTFS block: the trips one vehicle runs consecutively (metro trains only)
      feed         TEXT,   -- folder number (used to exclude bus from shape_stops)
      json         TEXT    -- pure GTFS Trip object, as sent to the client
    );
    CREATE TABLE routes (
      route_id   TEXT PRIMARY KEY,
      route_type INTEGER,
      short_name TEXT,
      json       TEXT
    );
    -- Deduped geometries: PTV reissues identical geometry under many shape_ids
    -- (rail is ~97% dupes), so unique polylines live once here, keyed by index.
    CREATE TABLE geometries (
      idx    INTEGER PRIMARY KEY,   -- position in the {g} array sent to the client
      coords TEXT                   -- flat [lat, lon, lat, lon, …], sequence-ordered
    );
    -- One row per shape_id: which geometry it uses + its variant classification.
    -- The client's {g,s} / {g,s,m} shape payloads are assembled from these.
    CREATE TABLE shapes (
      shape_id  TEXT PRIMARY KEY,
      geom_idx  INTEGER,   -- → geometries.idx  (this is s[shape_id])
      route_id  TEXT,      -- representative-trip metadata (null if no trips use it)
      trip_id   TEXT,
      headsign  TEXT,
      direction INTEGER,
      kind      TEXT,      -- main | depot | other  (null if no trips)
      is_main   INTEGER,   -- 1 if the most-served shape for its route+direction
      pattern   INTEGER,   -- stop-pattern id: shapes with the same ordered stop
                           -- sequence share it (PTV reissues one pattern under many
                           -- shape_ids); this is how the client groups variants
      pat_trips INTEGER,   -- total trips across all shapes sharing this pattern
      pat_days  INTEGER,   -- weekday bitmask (bit0=Mon … bit6=Sun) the pattern runs
      merge_group INTEGER  -- variant-merge group (populated by build-skips): lowest pattern id of
                           -- patterns that share this pattern full physical path + headsign; null
                           -- when it merges with nothing (client falls back to pattern)
    );
    CREATE TABLE stops (
      stop_id        TEXT PRIMARY KEY,
      stop_name      TEXT,
      stop_lat       REAL,
      stop_lon       REAL,
      parent_station TEXT,
      location_type  INTEGER,
      feed           TEXT,
      json           TEXT   -- enriched Stop (feed + modes), as sent to the client
    );
    CREATE TABLE agency (
      agency_id   TEXT,
      agency_name TEXT,
      json        TEXT
    );
    CREATE TABLE levels (
      level_id TEXT PRIMARY KEY,
      json     TEXT
    );
    -- calendar / calendar_dates hold every feed (feed column disambiguates
    -- service_ids that repeat across feeds); the whole-table blob stays tram-only.
    CREATE TABLE calendar (
      service_id TEXT,
      feed       TEXT,
      monday     INTEGER, tuesday INTEGER, wednesday INTEGER, thursday INTEGER,
      friday     INTEGER, saturday INTEGER, sunday INTEGER,
      start_date TEXT,
      end_date   TEXT,
      json       TEXT
    );
    CREATE TABLE calendar_dates (
      service_id     TEXT,
      feed           TEXT,
      date           TEXT,
      exception_type INTEGER,
      json           TEXT
    );
    CREATE TABLE pathways (
      pathway_id   TEXT,
      from_stop_id TEXT,
      to_stop_id   TEXT,
      json         TEXT
    );
    CREATE TABLE transfers (
      from_stop_id TEXT,
      to_stop_id   TEXT,
      json         TEXT
    );
  `);
}

function createIndexes(db: DatabaseSync) {
  db.exec(`
    CREATE INDEX idx_stop_times_trip ON stop_times(trip_id);
    CREATE INDEX idx_stop_times_stop ON stop_times(stop_id);
    CREATE INDEX idx_trips_shape ON trips(shape_id);
    CREATE INDEX idx_trips_route_dir ON trips(route_id, direction_id);
    CREATE INDEX idx_trips_block ON trips(block_id);
    CREATE INDEX idx_calendar_service ON calendar(service_id);
    CREATE INDEX idx_calendar_dates_service ON calendar_dates(service_id);
    CREATE INDEX idx_pathways_from ON pathways(from_stop_id);
    CREATE INDEX idx_transfers_from ON transfers(from_stop_id);
  `);
}

// ─── main ingest ─────────────────────────────────────────────────────────────
async function ingest(archivePath: string) {
  await rm(DB_PATH, { force: true });
  const db = new DatabaseSync(DB_PATH);
  createSchema(db);

  const insStopTime = db.prepare(
    `INSERT INTO stop_times (trip_id, stop_id, stop_sequence, arrival_time, departure_time, stop_headsign, pickup_type, drop_off_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insTrip = db.prepare(
    `INSERT OR REPLACE INTO trips (trip_id, route_id, shape_id, direction_id, headsign, service_id, block_id, feed, json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insRoute = db.prepare(
    `INSERT OR REPLACE INTO routes (route_id, route_type, short_name, json) VALUES (?, ?, ?, ?)`,
  );
  const insGeom = db.prepare(
    `INSERT INTO geometries (idx, coords) VALUES (?, ?)`,
  );
  const insShape = db.prepare(
    `INSERT OR REPLACE INTO shapes
       (shape_id, geom_idx, route_id, trip_id, headsign, direction, kind, is_main, pattern, pat_trips, pat_days)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insStop = db.prepare(
    `INSERT OR REPLACE INTO stops (stop_id, stop_name, stop_lat, stop_lon, parent_station, location_type, feed, json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insAgency = db.prepare(
    `INSERT INTO agency (agency_id, agency_name, json) VALUES (?, ?, ?)`,
  );
  const insLevel = db.prepare(
    `INSERT OR REPLACE INTO levels (level_id, json) VALUES (?, ?)`,
  );
  const insCalendar = db.prepare(
    `INSERT INTO calendar (service_id, feed, monday, tuesday, wednesday, thursday, friday, saturday, sunday, start_date, end_date, json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insCalendarDate = db.prepare(
    `INSERT INTO calendar_dates (service_id, feed, date, exception_type, json) VALUES (?, ?, ?, ?, ?)`,
  );
  const insPathway = db.prepare(
    `INSERT INTO pathways (pathway_id, from_stop_id, to_stop_id, json) VALUES (?, ?, ?, ?)`,
  );
  const insTransfer = db.prepare(
    `INSERT INTO transfers (from_stop_id, to_stop_id, json) VALUES (?, ?, ?)`,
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

  const syntheticRouteIds: string[] = []; // routes from the future feed(s) — forced is_main below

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
        insRoute.run(
          r.route_id,
          r.route_type,
          NULLABLE(r.route_short_name),
          JSON.stringify(r),
        );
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
            NULLABLE(t.route_id),
            NULLABLE(t.shape_id),
            NULLABLE(t.direction_id),
            NULLABLE(t.trip_headsign),
            NULLABLE(t.service_id),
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
            NULLABLE(st.stop_id),
            NULLABLE(st.stop_sequence),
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
            NULLABLE(c.monday),
            NULLABLE(c.tuesday),
            NULLABLE(c.wednesday),
            NULLABLE(c.thursday),
            NULLABLE(c.friday),
            NULLABLE(c.saturday),
            NULLABLE(c.sunday),
            NULLABLE(c.start_date),
            NULLABLE(c.end_date),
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
            NULLABLE(d.date),
            NULLABLE(d.exception_type),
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
      NULLABLE(stop.stop_name),
      NULLABLE(stop.stop_lat),
      NULLABLE(stop.stop_lon),
      NULLABLE(stop.parent_station),
      NULLABLE(stop.location_type),
      NULLABLE(stop.feed),
      JSON.stringify(stop),
    );
  for (const a of agencyById.values())
    insAgency.run(
      NULLABLE(a.agency_id),
      NULLABLE(a.agency_name),
      JSON.stringify(a),
    );
  for (const l of levelById.values())
    insLevel.run(l.level_id, JSON.stringify(l));
  for (const p of pathways)
    insPathway.run(
      NULLABLE(p.pathway_id),
      NULLABLE(p.from_stop_id),
      NULLABLE(p.to_stop_id),
      JSON.stringify(p),
    );
  for (const t of transfers)
    insTransfer.run(
      NULLABLE(t.from_stop_id),
      NULLABLE(t.to_stop_id),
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
      mainIds.has(shapeId) ? 1 : 0,
      mm ? mm.pattern : null,
      mm ? mm.patternTrips : null,
      mm ? mm.patternDays : null,
    );
  }
  db.exec("COMMIT");

  // Synthetic feeds (SRL/MAR) are single alignments whose divergent branches + construction stages
  // must ALL draw, not just the busiest pattern per direction — force every such shape to is_main.
  // (`feed` lives in routes.json, not a column, so target the collected synthetic route_ids directly.)
  if (syntheticRouteIds.length) {
    const placeholders = syntheticRouteIds.map(() => "?").join(",");
    const res = db
      .prepare(
        `UPDATE shapes SET is_main = 1 WHERE route_id IN (${placeholders})`,
      )
      .run(...syntheticRouteIds);
    log(`  forced is_main on ${res.changes} synthetic-feed shapes`);
  }

  correctShapes(db);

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

type ShapeKind = "main" | "depot" | "other";

function isTail(sub: string[], full: string[]): boolean {
  if (sub.length === 0 || sub.length > full.length) return false;
  for (let i = 1; i <= sub.length; i++)
    if (sub[sub.length - i] !== full[full.length - i]) return false;
  return true;
}

type ShapeMeta = {
  direction: number;
  headsign: string;
  kind: ShapeKind;
  pattern: number;
  patternDays: number; // weekday bitmask (bit0=Mon … bit6=Sun) the pattern runs
  patternTrips: number; // total trips across all shapes sharing this pattern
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
  /** One shape of the main pattern per route+direction, for the tail test below. Any of them will
   *  do: shapes sharing a pattern stop at the same places in the same order, by construction. */
  const mainByRouteDir = new Map<string, string>();
  for (const r of reps) {
    const key = `${r.route_id}:${r.dir}`;
    if (patternByShape.get(r.shape_id) !== mainPatternByRouteDir.get(key))
      continue;
    mainIds.add(r.shape_id);
    if (!mainByRouteDir.has(key)) mainByRouteDir.set(key, r.shape_id);
  }

  // Resolved once: the depot list is kept as TramTracker StopNos and crosses the bridge here.
  const depotStops = depotStopIds();
  const meta = new Map<string, ShapeMeta>();
  for (const r of reps) {
    const mainShapeId = mainByRouteDir.get(`${r.route_id}:${r.dir}`);
    const stops = shapeStops[r.shape_id] ?? [];
    const lastStop = stops[stops.length - 1];
    let kind: ShapeKind;
    if (mainIds.has(r.shape_id)) kind = "main";
    else if (lastStop && depotStops.has(lastStop)) kind = "depot";
    else if (mainShapeId)
      kind = isTail(stops, shapeStops[mainShapeId] ?? []) ? "main" : "other";
    else kind = "other";
    meta.set(r.shape_id, {
      route_id: r.route_id,
      trip_id: r.trip_id,
      headsign: r.headsign ?? "",
      direction: r.dir,
      kind,
      pattern: patternByShape.get(r.shape_id) ?? 0,
      patternTrips: 0, // filled below once every shape's pattern is known
      patternDays: 0,
    });
  }

  // Per-pattern rollups for the info panel: total trips and the weekday mask.
  // Trips per shape, and the weekday mask of each shape's service_ids (from
  // calendar), then summed / OR-ed across the shapes that share a pattern.
  const tripsByShape = new Map<string, number>();
  for (const row of db
    .prepare(
      `SELECT shape_id, COUNT(*) AS c FROM trips WHERE shape_id IS NOT NULL AND shape_id != '' GROUP BY shape_id`,
    )
    .all() as Array<{ c: number; shape_id: string }>)
    tripsByShape.set(row.shape_id, row.c);

  // service_id repeats across feeds, so key by feed|service_id (trips.feed matches
  // calendar.feed). bit0=Mon … bit6=Sun.
  const daysByService = new Map<string, number>();
  for (const r of db
    .prepare(
      `SELECT feed, service_id, monday, tuesday, wednesday, thursday, friday, saturday, sunday FROM calendar`,
    )
    .all() as Array<Record<string, number | string>>) {
    const mask =
      (r.monday ? 1 : 0) |
      (r.tuesday ? 2 : 0) |
      (r.wednesday ? 4 : 0) |
      (r.thursday ? 8 : 0) |
      (r.friday ? 16 : 0) |
      (r.saturday ? 32 : 0) |
      (r.sunday ? 64 : 0);
    const key = `${r.feed}|${r.service_id}`;
    daysByService.set(key, (daysByService.get(key) ?? 0) | mask);
  }

  const daysByShape = new Map<string, number>();
  for (const r of db
    .prepare(
      `SELECT shape_id, feed, service_id FROM trips
       WHERE shape_id IS NOT NULL AND shape_id != '' AND service_id IS NOT NULL
       GROUP BY shape_id, feed, service_id`,
    )
    .all() as Array<{ feed: string; service_id: string; shape_id: string }>) {
    const d = daysByService.get(`${r.feed}|${r.service_id}`) ?? 0;
    daysByShape.set(r.shape_id, (daysByShape.get(r.shape_id) ?? 0) | d);
  }

  const patternTrips = new Map<number, number>();
  const patternDays = new Map<number, number>();
  for (const [shapeId, mm] of meta) {
    patternTrips.set(
      mm.pattern,
      (patternTrips.get(mm.pattern) ?? 0) + (tripsByShape.get(shapeId) ?? 0),
    );
    patternDays.set(
      mm.pattern,
      (patternDays.get(mm.pattern) ?? 0) | (daysByShape.get(shapeId) ?? 0),
    );
  }
  for (const mm of meta.values()) {
    mm.patternTrips = patternTrips.get(mm.pattern) ?? 0;
    mm.patternDays = patternDays.get(mm.pattern) ?? 0;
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
