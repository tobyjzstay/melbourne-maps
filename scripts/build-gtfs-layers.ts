// The layered GTFS store: every weekly feed we have, in one database, deduplicated by content.
//
//   pnpm gtfs:layer -- --zip data/source/gtfs-06-08-2026-previous.zip --label 2026-08-06
//   pnpm gtfs:layer                       # the current data/source/gtfs.zip
//   pnpm gtfs:layer -- --status           # what the store covers, and any gaps
//
// Unlike gtfs.sqlite (rebuilt from one zip by `pnpm ingest`), this database is never deleted; each feed is
// added as a layer. Id survival measured on two feeds three weeks apart:
//
//     route_id    100%  survive   → mask by id, newest wins
//     stop_id     100% / 99.9%    → mask by id, newest wins
//     service_id   93.8%          → id survives, but its dates shift every publication
//     trip_id       0.0%          → nothing to mask against
//     shape_id      0.0%          → nothing to mask against
//
// So trips and shapes are interned by content: 73-81% of a feed's trips share another's journey exactly
// (PTV emits one trip per journey × service window), and 67-95% of a new feed's journeys already exist.
// 13.19M stop_time rows → 3.34M for one feed; a year of weekly layers is ~1.8 GB against ~65 GB naively.

import { SKYBUS_FOLDER } from "@/app/api/gtfs-data";
import {
  addPolyline,
  type ArcStore,
  createArcStore,
  joinArcs,
  resolveArcIds,
  storedPoints,
} from "@/app/lib/arcs";
import { type Point } from "@/app/lib/geo";
import {
  removeRoguePoints,
  replaceFlaggedSegments,
} from "@/app/lib/shape-fixes";
import {
  coverageGaps,
  layerCoverage,
  layerForDate,
  type Layer,
} from "@/app/lib/layers";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import JSZip from "jszip";
import StreamZip from "node-stream-zip";

const DATA_DIR = "data";
const STORE_PATH = `${DATA_DIR}/gtfs-layers.sqlite`;
const DEFAULT_ZIP = `${DATA_DIR}/source/gtfs.zip`;

const log = (...args: unknown[]) =>
  console.info(new Date().toISOString().slice(11, 19), ...args);

function createSchema(db: DatabaseSync) {
  db.exec(`
    PRAGMA journal_mode = WAL;

    -- ─── Layers ──────────────────────────────────────────────────────────────
    -- One per ingested feed. The id ascends with ingest order, and that ordering IS the precedence the
    -- date rule uses: for a service date, the newest layer whose coverage contains it wins. Coverage
    -- comes from the feed's own calendar.txt — these zips carry no feed_info.txt, and their mtimes are
    -- unusable (two of the four on disk are byte-identical copies stamped the same day).
    CREATE TABLE IF NOT EXISTS layers (
      id          INTEGER PRIMARY KEY,
      label       TEXT NOT NULL UNIQUE,
      source_sha  TEXT,
      ingested_at INTEGER NOT NULL,
      covers_from TEXT NOT NULL,   -- YYYYMMDD, min start_date across every mode folder
      covers_to   TEXT NOT NULL    -- YYYYMMDD, max end_date
    );

    -- ─── Content-addressed: the things whose ids churn ───────────────────────
    -- Geometry, as shared runs of coordinates (see app/lib/arcs.ts). A corridor several routes drive
    -- over is held once, and so is a corridor unchanged from one week to the next.
    CREATE TABLE IF NOT EXISTS arcs (
      id     INTEGER PRIMARY KEY,
      coords TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS geometries (
      id      INTEGER PRIMARY KEY,
      arc_ids TEXT NOT NULL UNIQUE
    );

    -- A JOURNEY is a trip's stop_times with the trip_id removed: the ordered (stop, arrival, departure)
    -- sequence and nothing else. It is the unit that repeats — within a feed and across feeds.
    CREATE TABLE IF NOT EXISTS journeys (
      id   INTEGER PRIMARY KEY,
      hash TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS journey_calls (
      journey_id INTEGER NOT NULL,
      seq        INTEGER NOT NULL,
      stop_id    TEXT NOT NULL,
      -- Seconds from the start of the service day. NOT a clock time: GTFS runs past midnight, so 25:10
      -- is a real and different thing from 01:10, and storing text would sort it wrongly.
      arrival    INTEGER,
      departure  INTEGER,
      PRIMARY KEY (journey_id, seq)
    ) WITHOUT ROWID;
    -- The departures board asks "what calls at this stop", which under interning means journeys first
    -- and then their trips. This index replaces idx_stop_times_stop (176 MB) over a quarter the rows.
    CREATE INDEX IF NOT EXISTS idx_journey_calls_stop ON journey_calls(stop_id);

    -- A TRIP, described by content rather than by its id: what it runs, when, and under what name.
    --
    -- GEOMETRY IS NOT PART OF THIS. Two things pushed it out. A shape_id cannot be here because it churns
    -- 100% between feeds — with it in the tuple 0% of trips are shared, without it 81.8% are. And the
    -- geometry itself cannot be here either, because the same trip legitimately carries a slightly
    -- different path from one week to the next (PTV redraws a few vertices near a stop), so binding the
    -- path into the identity would split a trip that never changed. Which shape a layer drew for a trip
    -- is that layer's statement, and lives on layer_trips.
    CREATE TABLE IF NOT EXISTS trips (
      id          INTEGER PRIMARY KEY,
      journey_id  INTEGER NOT NULL,
      -- The zip FOLDER the trip came from. Present because a service_id is only unique within one: 58
      -- ids appear in several folders of the 8 September feed meaning different things — "T0" is a
      -- single Thursday in folder 1 and Monday-to-Friday for three months in folder 6. Without this the
      -- service_id below would resolve to whichever mode happened to be loaded last.
      --
      -- NOT the same as a route's feed, which is its MODE (route_type, or skybus). This is the file
      -- boundary that scopes an id; that is what the app groups routes by.
      folder      TEXT NOT NULL,
      route_id    TEXT NOT NULL,
      service_id  TEXT NOT NULL,
      direction   INTEGER,
      headsign    TEXT,
      UNIQUE (journey_id, folder, service_id, route_id, direction, headsign)
    );

    -- ─── Membership: what each layer actually contained ──────────────────────
    -- Without this the store could only answer "the latest state of everything", which is the opposite
    -- of the point. Masking alone destroys the history it is meant to keep.
    -- KEYED ON THE FEED'S OWN trip_id, not on the interned trip. A feed contains trips that are identical
    -- in every respect except their ids — 79 of them in the 8 September feed, doubled-up replacement
    -- buses such as 02-FKN-R-65-T5_WD07-BD6001 and …-BD6053: same route, service, headsign, shape and
    -- journey. They are two vehicles and two departures. Keying on the interned trip collapsed them into
    -- one and silently dropped a service.
    CREATE TABLE IF NOT EXISTS layer_trips (
      layer_id INTEGER NOT NULL,
      trip_id  TEXT NOT NULL,       -- the feed's own id, unique within its layer
      trip     INTEGER NOT NULL,    -- → trips.id, the interned content
      -- The shape this layer drew for the trip, as that layer called it. Resolved to geometry through
      -- layer_shapes; kept as the label so no backfill is needed when geometry lands.
      shape_id TEXT,
      PRIMARY KEY (layer_id, trip_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_layer_trips_trip ON layer_trips(trip);
    CREATE INDEX IF NOT EXISTS idx_layer_trips_trip ON layer_trips(trip);

    -- shape_id is a per-layer LABEL on a shared geometry, not an identity.
    CREATE TABLE IF NOT EXISTS layer_shapes (
      layer_id    INTEGER NOT NULL,
      shape_id    TEXT NOT NULL,
      geometry_id INTEGER NOT NULL,
      PRIMARY KEY (layer_id, shape_id)
    ) WITHOUT ROWID;

    -- Services are per-layer even though service_id survives 93.8% of the time: the same id covers
    -- DIFFERENT dates in each publication, so sharing the row across layers would silently move a
    -- timetable onto days it never ran.
    CREATE TABLE IF NOT EXISTS layer_services (
      layer_id   INTEGER NOT NULL,
      folder     TEXT NOT NULL,     -- the zip folder that scopes service_id; see trips.folder
      service_id TEXT NOT NULL,
      days       INTEGER NOT NULL,  -- bit0=Mon … bit6=Sun
      start_date TEXT NOT NULL,
      end_date   TEXT NOT NULL,
      PRIMARY KEY (layer_id, folder, service_id)
    ) WITHOUT ROWID;
    -- calendar_dates.txt: the exceptions that override the weekly pattern above. A public holiday is
    -- usually a removal on the weekday service and an addition on the Sunday one, so a date rule that
    -- reads only the weekday mask would run a full weekday timetable on Christmas Day.
    CREATE TABLE IF NOT EXISTS layer_service_dates (
      layer_id   INTEGER NOT NULL,
      folder     TEXT NOT NULL,
      service_id TEXT NOT NULL,
      date       TEXT NOT NULL,
      added      INTEGER NOT NULL,  -- 1 = extra service, 0 = cancelled
      PRIMARY KEY (layer_id, folder, service_id, date)
    ) WITHOUT ROWID;

    -- ─── Id-stable: masked, newest layer wins ────────────────────────────────
    -- first_layer/last_layer are provenance, not identity: they say when we first and last saw the
    -- entity, so a withdrawn route can be told from a current one without consulting every layer.
    -- MASKED BY ID: the newest layer that carried the stop describes it. Safe because stop_id is stable
    -- (0 of 1,622 tram and 0 of 2,852 rail stops vanished over three weeks) and because the only
    -- cross-folder disagreements are cosmetic — 41 ids differ between "Victoria St/Sydney Rd #23" and
    -- "23-Victoria St/Sydney Rd", the two tram naming conventions, at identical coordinates.
    CREATE TABLE IF NOT EXISTS stops (
      stop_id        TEXT PRIMARY KEY,
      stop_name      TEXT,
      stop_lat       REAL,
      stop_lon       REAL,
      parent_station TEXT,
      location_type  INTEGER,
      json           TEXT NOT NULL,
      first_layer    INTEGER NOT NULL,
      last_layer     INTEGER NOT NULL
    );
    -- Masked by id too, and safely: no route_id in the 8 September feed is defined differently in two
    -- folders. The feed column here is the route's MODE, derived exactly as ingest derives it, since
    -- that is what the filter list groups by.
    CREATE TABLE IF NOT EXISTS routes (
      route_id    TEXT PRIMARY KEY,
      route_type  INTEGER,
      short_name  TEXT,
      feed        TEXT,
      json        TEXT NOT NULL,
      first_layer INTEGER NOT NULL,
      last_layer  INTEGER NOT NULL
    );
  `);
}

/**
 * One CSV line → its fields, honouring quotes. A plain comma split truncates headsigns like
 * "Croydon Station (via Ridge Rd, Kilsyth)" (797 trips stored wrong). Doubled quotes ("") are an escaped
 * quote, per RFC 4180.
 */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(field);
      field = "";
    } else field += c;
  }
  out.push(field);
  return out;
}

// ─── Journeys ────────────────────────────────────────────────────────────────

/** "HH:MM:SS" → seconds from the start of the service day. Past 24:00 is normal and kept as-is. */
function toSeconds(time: string): number | null {
  if (!time) return null;
  const parts = time.split(":");
  if (parts.length < 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2] ?? 0);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 3600 + m * 60 + (Number.isFinite(s) ? s : 0);
}

type Call = {
  arrival: number | null;
  departure: number | null;
  seq: number;
  stopId: string;
};

/**
 * A journey's identity: its calls in order, as (stop, arrival, departure). stop_sequence numbers are
 * excluded, only their order matters: renumbering 1,2,3 as 10,20,30 is the same journey.
 */
function journeyHash(calls: Call[]): string {
  const hash = createHash("sha1");
  for (const call of calls)
    hash.update(
      `${call.stopId}|${call.arrival ?? ""}|${call.departure ?? ""}\n`,
    );
  return hash.digest("hex").slice(0, 24);
}

type FillStats = {
  calls: number;
  newJourneys: number;
  reusedJourneys: number;
  split: number;
  trips: number;
};

/**
 * Intern every trip's journey from one feed. Takes no layer: a journey is content shared by every layer
 * containing it (layer_trips records membership). Streams stop_times.txt, which is 341 MB for trams and
 * 553 MB for buses.
 */
async function fillJourneys(
  db: DatabaseSync,
  zipPath: string,
): Promise<FillStats> {
  // Every journey already known, from this layer or any earlier one.
  const known = new Map<string, number>();
  for (const row of db.prepare("SELECT id, hash FROM journeys").iterate()) {
    const r = row as { hash: string; id: number };
    known.set(r.hash, r.id);
  }
  let nextId =
    ((
      db.prepare("SELECT MAX(id) AS m FROM journeys").get() as {
        m: number | null;
      }
    ).m ?? 0) + 1;

  const insJourney = db.prepare(
    "INSERT INTO journeys (id, hash) VALUES (?, ?)",
  );
  const insCall = db.prepare(
    "INSERT INTO journey_calls (journey_id, seq, stop_id, arrival, departure) VALUES (?, ?, ?, ?, ?)",
  );
  const stats: FillStats = {
    trips: 0,
    newJourneys: 0,
    reusedJourneys: 0,
    calls: 0,
    split: 0,
  };

  const outer = new StreamZip.async({ file: zipPath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder)
    .sort((a, b) => Number(a) - Number(b));

  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    const file = zip.file("stop_times.txt");
    if (!file) continue;
    const lines = createInterface({
      input: file.nodeStream("nodebuffer"),
      crlfDelay: Infinity,
    });

    let cols: string[] | null = null;
    let tripCol = 0,
      arrCol = 1,
      depCol = 2,
      stopCol = 3,
      seqCol = 4;
    let current: string | null = null;
    let calls: Call[] = [];
    const seen = new Set<string>();

    const flush = () => {
      if (current === null || calls.length === 0) return;
      // The file's row order isn't part of the spec, and a journey's identity is its stops in order.
      calls.sort((a, b) => a.seq - b.seq);
      if (seen.has(current)) stats.split++;
      seen.add(current);
      const hash = journeyHash(calls);
      stats.trips++;
      const hit = known.get(hash);
      if (hit !== undefined) {
        stats.reusedJourneys++;
      } else {
        const id = nextId++;
        known.set(hash, id);
        insJourney.run(id, hash);
        for (let i = 0; i < calls.length; i++)
          insCall.run(
            id,
            i,
            calls[i].stopId,
            calls[i].arrival,
            calls[i].departure,
          );
        stats.newJourneys++;
        stats.calls += calls.length;
      }
      calls = [];
    };

    db.exec("BEGIN");
    for await (const line of lines) {
      if (!line) continue;
      if (!cols) {
        cols = line
          .split(",")
          .map((c) => c.replace(/^\uFEFF?"|"$/g, "").trim());
        tripCol = cols.indexOf("trip_id");
        arrCol = cols.indexOf("arrival_time");
        depCol = cols.indexOf("departure_time");
        stopCol = cols.indexOf("stop_id");
        seqCol = cols.indexOf("stop_sequence");
        continue;
      }
      const f = splitCsv(line);
      const unq = (v: string | undefined) => v ?? "";
      const trip = unq(f[tripCol]);
      if (!trip) continue;
      if (trip !== current) {
        flush();
        current = trip;
      }
      calls.push({
        stopId: unq(f[stopCol]),
        arrival: toSeconds(unq(f[arrCol])),
        departure: toSeconds(unq(f[depCol])),
        seq: Number(unq(f[seqCol])) || 0,
      });
    }
    flush();
    current = null;
    db.exec("COMMIT");
    log(
      `  ${folder}: ${stats.trips.toLocaleString()} trips, ${known.size.toLocaleString()} journeys held`,
    );
  }
  await outer.close();
  return stats;
}

/**
 * Rebuild every trip in a feed from the store and compare it against the zip, since a hash collision or a
 * mis-sorted sequence would otherwise leave one trip quietly wrong.
 */
async function verifyJourneys(
  db: DatabaseSync,
  zipPath: string,
): Promise<{ checked: number; mismatched: number; missing: number }> {
  const idOf = new Map<string, number>();
  for (const row of db.prepare("SELECT id, hash FROM journeys").iterate()) {
    const r = row as { hash: string; id: number };
    idOf.set(r.hash, r.id);
  }
  const callsOf = db.prepare(
    "SELECT stop_id, arrival, departure FROM journey_calls WHERE journey_id = ? ORDER BY seq",
  );
  let checked = 0,
    missing = 0,
    mismatched = 0;

  const outer = new StreamZip.async({ file: zipPath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder);

  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    const file = zip.file("stop_times.txt");
    if (!file) continue;
    const lines = createInterface({
      input: file.nodeStream("nodebuffer"),
      crlfDelay: Infinity,
    });
    let cols: string[] | null = null;
    let tripCol = 0,
      arrCol = 1,
      depCol = 2,
      stopCol = 3,
      seqCol = 4;
    let current: string | null = null;
    let pending: Call[] = [];
    const compare = () => {
      if (current === null || pending.length === 0) return;
      pending.sort((a, b) => a.seq - b.seq);
      const hash = journeyHash(pending);
      checked++;
      const id = idOf.get(hash);
      if (id === undefined) {
        missing++;
        pending = [];
        return;
      }
      const stored = callsOf.all(id) as {
        arrival: number | null;
        departure: number | null;
        stop_id: string;
      }[];
      const same =
        stored.length === pending.length &&
        stored.every(
          (row, i) =>
            row.stop_id === pending[i].stopId &&
            row.arrival === pending[i].arrival &&
            row.departure === pending[i].departure,
        );
      if (!same) {
        if (mismatched < 3)
          log(
            `  MISMATCH on trip ${current}: ${pending.length} calls vs ${stored.length} stored`,
          );
        mismatched++;
      }
      pending = [];
    };

    for await (const line of lines) {
      if (!line) continue;
      if (!cols) {
        cols = line
          .split(",")
          .map((c) => c.replace(/^\uFEFF?"|"$/g, "").trim());
        tripCol = cols.indexOf("trip_id");
        arrCol = cols.indexOf("arrival_time");
        depCol = cols.indexOf("departure_time");
        stopCol = cols.indexOf("stop_id");
        seqCol = cols.indexOf("stop_sequence");
        continue;
      }
      const f = splitCsv(line);
      const unq = (v: string | undefined) => v ?? "";
      const trip = unq(f[tripCol]);
      if (!trip) continue;
      if (trip !== current) {
        compare();
        current = trip;
      }
      pending.push({
        stopId: unq(f[stopCol]),
        arrival: toSeconds(unq(f[arrCol])),
        departure: toSeconds(unq(f[depCol])),
        seq: Number(unq(f[seqCol])) || 0,
      });
    }
    compare();
    current = null;
  }
  await outer.close();
  return { checked, missing, mismatched };
}

// ─── Shapes ──────────────────────────────────────────────────────────────────

// Matches ingest's own cleanup, so an archived corridor is the one the app would have drawn (else the same
// street is stored twice, once corrected and once not).
const ROGUE_JUMP_METERS = 2000;

type ShapeStats = {
  newArcs: number;
  newPoints: number;
  pointsIn: number;
  reusedGeometries: number;
  shapes: number;
};

/** The corrections ingest applies, so a stored path is identical to the drawn one. */
function corrected(coords: number[]): number[] {
  const points: Point[] = [];
  for (let i = 0; i < coords.length; i += 2)
    points.push({ latitude: coords[i], longitude: coords[i + 1] });
  return removeRoguePoints(
    replaceFlaggedSegments(points),
    ROGUE_JUMP_METERS,
  ).flatMap((p) => [p.latitude, p.longitude]);
}

/** Load the arcs already held into a fresh store, so this layer shares with every layer before it. */
function loadArcs(db: DatabaseSync): ArcStore {
  const store = createArcStore();
  let max = 0;
  for (const row of db.prepare("SELECT id, coords FROM arcs").iterate()) {
    const r = row as { coords: string; id: number };
    store.arcs.set(r.id, JSON.parse(r.coords) as number[]);
    if (r.id > max) max = r.id;
  }
  store.nextId = max + 1;
  // The point index is derived, not stored: one pass over a few hundred thousand points.
  for (const [id, arc] of store.arcs)
    for (let at = 0; at < arc.length / 2; at++) {
      const key = `${arc[at * 2]},${arc[at * 2 + 1]}`;
      const entries = store.points.get(key);
      if (entries) entries.push({ arc: id, at });
      else store.points.set(key, [{ arc: id, at }]);
    }
  return store;
}

/**
 * Store this feed's geometry as shared arcs, and record what the layer called each one. Within a feed,
 * routes sharing a street hold it once (12.1M points → 516k); across feeds, an unchanged corridor isn't
 * stored again (0.1% growth per week). shape_id churns 100% between publications, so it is a per-layer
 * label on layer_shapes, never on the geometry.
 */
async function fillShapes(
  db: DatabaseSync,
  zipPath: string,
  layerId: number,
): Promise<ShapeStats> {
  const store = loadArcs(db);
  const pointsBefore = storedPoints(store);
  const arcsBefore = store.arcs.size;

  const insShape = db.prepare(
    "INSERT OR REPLACE INTO layer_shapes (layer_id, shape_id, geometry_id) VALUES (?, ?, ?)",
  );
  db.prepare("DELETE FROM layer_shapes WHERE layer_id = ?").run(layerId);

  // Recorded now, written after the scan: a later polyline splits arcs an earlier one referenced. Only arc
  // ids are kept: holding a feed's 12.1 million points is what got the process OOM-killed. The round trip is
  // checked afterwards by re-reading the zip.
  const added: { ids: number[]; shapeId: string }[] = [];
  const stats: ShapeStats = {
    shapes: 0,
    pointsIn: 0,
    newArcs: 0,
    newPoints: 0,
    reusedGeometries: 0,
  };

  const outer = new StreamZip.async({ file: zipPath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder)
    .sort((a, b) => Number(a) - Number(b));

  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    const file = zip.file("shapes.txt");
    if (!file) continue;
    const lines = createInterface({
      input: file.nodeStream("nodebuffer"),
      crlfDelay: Infinity,
    });
    let cols: string[] | null = null;
    let idCol = 0,
      latCol = 1,
      lonCol = 2,
      seqCol = 3;
    let current: string | null = null;
    let points: [number, number, number][] = [];

    const flush = () => {
      if (current === null || points.length === 0) return;
      points.sort((a, b) => a[0] - b[0]);
      const raw: number[] = [];
      for (const p of points) raw.push(p[1], p[2]);
      points = [];
      const coords = corrected(raw);
      if (coords.length < 4) return; // fewer than two points is not a line
      stats.pointsIn += coords.length / 2;
      added.push({ shapeId: current, ids: addPolyline(store, coords) });
      stats.shapes++;
    };

    for await (const line of lines) {
      if (!line) continue;
      const fields = splitCsv(line.replace(/^\uFEFF/, ""));
      if (!cols) {
        cols = fields.map((c) => c.trim());
        idCol = cols.indexOf("shape_id");
        latCol = cols.indexOf("shape_pt_lat");
        lonCol = cols.indexOf("shape_pt_lon");
        seqCol = cols.indexOf("shape_pt_sequence");
        continue;
      }
      const id = fields[idCol] ?? "";
      if (!id) continue;
      if (id !== current) {
        flush();
        current = id;
      }
      points.push([
        Number(fields[seqCol]) || 0,
        Number(fields[latCol]),
        Number(fields[lonCol]),
      ]);
    }
    flush();
    current = null;
  }
  await outer.close();

  db.exec("BEGIN");
  // Arcs split during this run retired their old ids, so every arc-id list on disk is re-flattened through
  // those splits, keeping readers free of the forwarding table.
  const updGeom = db.prepare("UPDATE geometries SET arc_ids = ? WHERE id = ?");
  for (const row of db.prepare("SELECT id, arc_ids FROM geometries").all() as {
    arc_ids: string;
    id: number;
  }[]) {
    const live = JSON.stringify(
      resolveArcIds(store, JSON.parse(row.arc_ids) as number[]),
    );
    if (live !== row.arc_ids) updGeom.run(live, row.id);
  }

  // Only now, with every arc id final, is a geometry's identity settled.
  const geomIdByKey = new Map<string, number>();
  for (const row of db.prepare("SELECT id, arc_ids FROM geometries").all() as {
    arc_ids: string;
    id: number;
  }[])
    geomIdByKey.set(row.arc_ids, row.id);
  let nextGeomId =
    ((
      db.prepare("SELECT MAX(id) AS m FROM geometries").get() as {
        m: number | null;
      }
    ).m ?? 0) + 1;
  const insGeom = db.prepare(
    "INSERT INTO geometries (id, arc_ids) VALUES (?, ?)",
  );
  for (const entry of added) {
    const key = JSON.stringify(resolveArcIds(store, entry.ids));
    let geomId = geomIdByKey.get(key);
    if (geomId === undefined) {
      geomId = nextGeomId++;
      geomIdByKey.set(key, geomId);
      insGeom.run(geomId, key);
    } else stats.reusedGeometries++;
    insShape.run(layerId, entry.shapeId, geomId);
  }

  // Rewritten wholesale: a split retires one id and creates two, so "what changed" is most of them.
  db.prepare("DELETE FROM arcs").run();
  const insArc = db.prepare("INSERT INTO arcs (id, coords) VALUES (?, ?)");
  for (const [id, coords] of store.arcs) insArc.run(id, JSON.stringify(coords));
  db.exec("COMMIT");

  stats.newArcs = store.arcs.size - arcsBefore;
  stats.newPoints = storedPoints(store) - pointsBefore;
  return stats;
}

// ─── Stops and routes ────────────────────────────────────────────────────────

type MaskStats = { routes: number; stops: number };

/**
 * Mask this feed's stops and routes over what is already held. A definition is replaced only by one from a
 * later layer, whatever order they arrive in, so loading last week's feed after this week's can't roll the
 * network back.
 */
async function fillStopsAndRoutes(
  db: DatabaseSync,
  zipPath: string,
  layerId: number,
): Promise<MaskStats> {
  const insStop = db.prepare(
    `INSERT INTO stops (stop_id, stop_name, stop_lat, stop_lon, parent_station, location_type, json, first_layer, last_layer)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(stop_id) DO UPDATE SET
       stop_name      = CASE WHEN excluded.last_layer >= stops.last_layer THEN excluded.stop_name      ELSE stops.stop_name      END,
       stop_lat       = CASE WHEN excluded.last_layer >= stops.last_layer THEN excluded.stop_lat       ELSE stops.stop_lat       END,
       stop_lon       = CASE WHEN excluded.last_layer >= stops.last_layer THEN excluded.stop_lon       ELSE stops.stop_lon       END,
       parent_station = CASE WHEN excluded.last_layer >= stops.last_layer THEN excluded.parent_station ELSE stops.parent_station END,
       location_type  = CASE WHEN excluded.last_layer >= stops.last_layer THEN excluded.location_type  ELSE stops.location_type  END,
       json           = CASE WHEN excluded.last_layer >= stops.last_layer THEN excluded.json           ELSE stops.json           END,
       first_layer    = MIN(stops.first_layer, excluded.first_layer),
       last_layer     = MAX(stops.last_layer,  excluded.last_layer)`,
  );
  const insRoute = db.prepare(
    `INSERT INTO routes (route_id, route_type, short_name, feed, json, first_layer, last_layer)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(route_id) DO UPDATE SET
       route_type = CASE WHEN excluded.last_layer >= routes.last_layer THEN excluded.route_type ELSE routes.route_type END,
       short_name = CASE WHEN excluded.last_layer >= routes.last_layer THEN excluded.short_name ELSE routes.short_name END,
       feed       = CASE WHEN excluded.last_layer >= routes.last_layer THEN excluded.feed       ELSE routes.feed       END,
       json       = CASE WHEN excluded.last_layer >= routes.last_layer THEN excluded.json       ELSE routes.json       END,
       first_layer = MIN(routes.first_layer, excluded.first_layer),
       last_layer  = MAX(routes.last_layer,  excluded.last_layer)`,
  );

  const stats: MaskStats = { stops: 0, routes: 0 };
  const outer = new StreamZip.async({ file: zipPath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder)
    .sort((a, b) => Number(a) - Number(b));

  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    db.exec("BEGIN");

    const stopsFile = zip.file("stops.txt");
    if (stopsFile) {
      const lines = createInterface({
        input: stopsFile.nodeStream("nodebuffer"),
        crlfDelay: Infinity,
      });
      let cols: string[] | null = null;
      for await (const line of lines) {
        if (!line) continue;
        const fields = splitCsv(line.replace(/^\uFEFF/, ""));
        if (!cols) {
          cols = fields.map((c) => c.trim());
          continue;
        }
        const row: Record<string, string> = {};
        cols.forEach((c, i) => (row[c] = fields[i] ?? ""));
        const stopId = row.stop_id;
        if (!stopId) continue;
        insStop.run(
          stopId,
          row.stop_name || null,
          row.stop_lat ? Number(row.stop_lat) : null,
          row.stop_lon ? Number(row.stop_lon) : null,
          row.parent_station || null,
          row.location_type ? Number(row.location_type) : null,
          JSON.stringify(row),
          layerId,
          layerId,
        );
        stats.stops++;
      }
    }

    // Read whole so the folder's modal route_type is known before anything is written: a route's mode is a
    // property of the folder it arrived in, not of the row.
    const routesFile = zip.file("routes.txt");
    if (!routesFile) {
      db.exec("COMMIT");
      continue;
    }
    const rows: Record<string, string>[] = [];
    {
      const lines = createInterface({
        input: routesFile.nodeStream("nodebuffer"),
        crlfDelay: Infinity,
      });
      let cols: string[] | null = null;
      for await (const line of lines) {
        if (!line) continue;
        const fields = splitCsv(line.replace(/^\uFEFF/, ""));
        if (!cols) {
          cols = fields.map((c) => c.trim());
          continue;
        }
        const row: Record<string, string> = {};
        cols.forEach((c, i) => (row[c] = fields[i] ?? ""));
        if (row.route_id) rows.push(row);
      }
    }
    const counts = new Map<string, number>();
    for (const row of rows)
      counts.set(row.route_type, (counts.get(row.route_type) ?? 0) + 1);
    let modal = "";
    let best = -1;
    for (const [type, n] of counts)
      if (n > best) {
        best = n;
        modal = type;
      }
    const feed = folder === SKYBUS_FOLDER ? "skybus" : modal;

    for (const row of rows) {
      // PTV files rail replacement buses in the train feed as UrbanRail. Ingest retags them, and the layered
      // store has to agree or a route changes mode when it retires.
      const replacement =
        row.route_id.endsWith("-R:") ||
        row.route_short_name === "Replacement Bus";
      const routeType = replacement ? 714 : Number(row.route_type);
      insRoute.run(
        row.route_id,
        Number.isFinite(routeType) ? routeType : null,
        row.route_short_name || null,
        feed,
        JSON.stringify({ ...row, feed, route_type: routeType }),
        layerId,
        layerId,
      );
      stats.routes++;
    }
    db.exec("COMMIT");
  }
  await outer.close();
  return stats;
}

// ─── Services ────────────────────────────────────────────────────────────────

const DAY_COLUMNS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

type ServiceStats = { dates: number; services: number };

/**
 * Load this feed's calendars, per layer and scoped by feed folder. Per layer because a service_id survives
 * 93.8% of publications while its dates shift every time; scoped because an id is only unique within a
 * folder (58 ids in the 8 September feed mean different things in different folders).
 */
async function fillServices(
  db: DatabaseSync,
  zipPath: string,
  layerId: number,
): Promise<ServiceStats> {
  const insService = db.prepare(
    `INSERT OR REPLACE INTO layer_services (layer_id, folder, service_id, days, start_date, end_date)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insDate = db.prepare(
    `INSERT OR REPLACE INTO layer_service_dates (layer_id, folder, service_id, date, added)
     VALUES (?, ?, ?, ?, ?)`,
  );
  db.prepare("DELETE FROM layer_services WHERE layer_id = ?").run(layerId);
  db.prepare("DELETE FROM layer_service_dates WHERE layer_id = ?").run(layerId);

  const stats: ServiceStats = { services: 0, dates: 0 };
  const outer = new StreamZip.async({ file: zipPath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder)
    .sort((a, b) => Number(a) - Number(b));

  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    db.exec("BEGIN");

    const calendar = zip.file("calendar.txt");
    if (calendar) {
      const lines = createInterface({
        input: calendar.nodeStream("nodebuffer"),
        crlfDelay: Infinity,
      });
      let cols: string[] | null = null;
      for await (const line of lines) {
        if (!line) continue;
        const fields = splitCsv(line.replace(/^\uFEFF/, ""));
        if (!cols) {
          cols = fields.map((c) => c.trim());
          continue;
        }
        const at = (name: string) => {
          const i = cols!.indexOf(name);
          return i >= 0 ? (fields[i] ?? "") : "";
        };
        const serviceId = at("service_id");
        if (!serviceId) continue;
        // bit0 = Monday … bit6 = Sunday, the mask the rest of the app speaks.
        let days = 0;
        DAY_COLUMNS.forEach((day, bit) => {
          if (at(day) === "1") days |= 1 << bit;
        });
        insService.run(
          layerId,
          folder,
          serviceId,
          days,
          at("start_date"),
          at("end_date"),
        );
        stats.services++;
      }
    }

    const exceptions = zip.file("calendar_dates.txt");
    if (exceptions) {
      const lines = createInterface({
        input: exceptions.nodeStream("nodebuffer"),
        crlfDelay: Infinity,
      });
      let cols: string[] | null = null;
      for await (const line of lines) {
        if (!line) continue;
        const fields = splitCsv(line.replace(/^\uFEFF/, ""));
        if (!cols) {
          cols = fields.map((c) => c.trim());
          continue;
        }
        const at = (name: string) => {
          const i = cols!.indexOf(name);
          return i >= 0 ? (fields[i] ?? "") : "";
        };
        const serviceId = at("service_id");
        const date = at("date");
        if (!serviceId || !date) continue;
        // GTFS exception_type: 1 = service added on this date, 2 = removed.
        insDate.run(
          layerId,
          folder,
          serviceId,
          date,
          at("exception_type") === "1" ? 1 : 0,
        );
        stats.dates++;
      }
    }
    db.exec("COMMIT");
  }
  await outer.close();
  return stats;
}

// ─── Trips ───────────────────────────────────────────────────────────────────

type TripStats = {
  collisions: number;
  newTrips: number;
  reusedTrips: number;
  trips: number;
  unmatched: number;
};

/**
 * Intern this feed's trips and record which ones the layer contained. Re-reads stop_times to recover each
 * trip's journey, as journeys are stored by content: one extra streaming read keeps the passes separable.
 */
async function fillTrips(
  db: DatabaseSync,
  zipPath: string,
  layerId: number,
): Promise<TripStats> {
  const journeyIdOf = new Map<string, number>();
  for (const row of db.prepare("SELECT id, hash FROM journeys").iterate()) {
    const r = row as { hash: string; id: number };
    journeyIdOf.set(r.hash, r.id);
  }
  // Trips already interned, by their identifying tuple. Once a previous layer is loaded, most are found here.
  const known = new Map<string, number>();
  for (const row of db
    .prepare(
      "SELECT id, journey_id, folder, service_id, route_id, direction, headsign FROM trips",
    )
    .iterate()) {
    const r = row as {
      direction: number | null;
      folder: string;
      headsign: string | null;
      id: number;
      journey_id: number;
      route_id: string;
      service_id: string;
    };
    known.set(
      `${r.journey_id}|${r.folder}|${r.service_id}|${r.route_id}|${r.direction ?? ""}|${r.headsign ?? ""}`,
      r.id,
    );
  }
  let nextId =
    ((
      db.prepare("SELECT MAX(id) AS m FROM trips").get() as { m: number | null }
    ).m ?? 0) + 1;

  const insTrip = db.prepare(
    "INSERT INTO trips (id, journey_id, folder, route_id, service_id, direction, headsign) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const insLayerTrip = db.prepare(
    "INSERT OR IGNORE INTO layer_trips (layer_id, trip_id, trip, shape_id) VALUES (?, ?, ?, ?)",
  );
  // Re-running a layer replaces its membership rather than adding to it.
  db.prepare("DELETE FROM layer_trips WHERE layer_id = ?").run(layerId);

  const stats: TripStats = {
    trips: 0,
    newTrips: 0,
    reusedTrips: 0,
    unmatched: 0,
    collisions: 0,
  };

  const outer = new StreamZip.async({ file: zipPath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder)
    .sort((a, b) => Number(a) - Number(b));

  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );

    // Pass one: this folder's trip → journey, per folder so the largest map alive is one mode's trips.
    const hashOf = new Map<string, string>();
    const stopTimes = zip.file("stop_times.txt");
    if (stopTimes) {
      const lines = createInterface({
        input: stopTimes.nodeStream("nodebuffer"),
        crlfDelay: Infinity,
      });
      let cols: string[] | null = null;
      let tripCol = 0,
        arrCol = 1,
        depCol = 2,
        stopCol = 3,
        seqCol = 4;
      let current: string | null = null;
      let calls: Call[] = [];
      const flush = () => {
        if (current === null || calls.length === 0) return;
        calls.sort((a, b) => a.seq - b.seq);
        hashOf.set(current, journeyHash(calls));
        calls = [];
      };
      for await (const line of lines) {
        if (!line) continue;
        if (!cols) {
          cols = splitCsv(line.replace(/^\uFEFF/, "")).map((c) => c.trim());
          tripCol = cols.indexOf("trip_id");
          arrCol = cols.indexOf("arrival_time");
          depCol = cols.indexOf("departure_time");
          stopCol = cols.indexOf("stop_id");
          seqCol = cols.indexOf("stop_sequence");
          continue;
        }
        const f = splitCsv(line);
        const unq = (v: string | undefined) => v ?? "";
        const trip = unq(f[tripCol]);
        if (!trip) continue;
        if (trip !== current) {
          flush();
          current = trip;
        }
        calls.push({
          stopId: unq(f[stopCol]),
          arrival: toSeconds(unq(f[arrCol])),
          departure: toSeconds(unq(f[depCol])),
          seq: Number(unq(f[seqCol])) || 0,
        });
      }
      flush();
    }

    // Pass two: trips.txt, which names the journey's route, service, direction, headsign and shape.
    const tripsFile = zip.file("trips.txt");
    if (!tripsFile) continue;
    const lines = createInterface({
      input: tripsFile.nodeStream("nodebuffer"),
      crlfDelay: Infinity,
    });
    let cols: string[] | null = null;
    db.exec("BEGIN");
    for await (const line of lines) {
      if (!line) continue;
      const fields = splitCsv(line.replace(/^\uFEFF/, ""));
      if (!cols) {
        cols = fields.map((c) => c.trim());
        continue;
      }
      const at = (name: string) => {
        const i = cols!.indexOf(name);
        return i >= 0 ? (fields[i] ?? "") : "";
      };
      const tripId = at("trip_id");
      if (!tripId) continue;
      stats.trips++;
      const hash = hashOf.get(tripId);
      const journeyId = hash ? journeyIdOf.get(hash) : undefined;
      if (journeyId === undefined) {
        stats.unmatched++;
        continue;
      }
      const direction = at("direction_id");
      const headsign = at("trip_headsign");
      const key = `${journeyId}|${folder}|${at("service_id")}|${at("route_id")}|${direction}|${headsign}`;
      let trip = known.get(key);
      if (trip === undefined) {
        trip = nextId++;
        known.set(key, trip);
        insTrip.run(
          trip,
          journeyId,
          folder,
          at("route_id"),
          at("service_id"),
          direction === "" ? null : Number(direction),
          headsign || null,
        );
        stats.newTrips++;
      } else stats.reusedTrips++;
      const written = insLayerTrip.run(
        layerId,
        tripId,
        trip,
        at("shape_id") || null,
      );
      // Keyed on the feed's own id, so a rejection means the feed repeated a trip_id within one publication.
      // Counted, never silent.
      if (written.changes === 0) {
        stats.collisions++;
        if (stats.collisions <= 3)
          log(`    duplicate trip_id in ${folder}: ${tripId}`);
      }
    }
    db.exec("COMMIT");
    log(
      `  ${folder}: ${stats.trips.toLocaleString()} trips seen, ${known.size.toLocaleString()} interned`,
    );
  }
  await outer.close();
  return stats;
}

/**
 * Every trip in a feed must appear in its layer, filed under content that still says what the feed said:
 * the same journey, route, service, direction and headsign. Proves interning merged no two different trips.
 */
async function verifyTrips(
  db: DatabaseSync,
  zipPath: string,
  layerId: number,
): Promise<{ checked: number; missing: number; wrong: number }> {
  const membership = db.prepare(
    `SELECT t.journey_id, t.route_id, t.service_id, t.direction, t.headsign, lt.shape_id
       FROM layer_trips lt JOIN trips t ON t.id = lt.trip
      WHERE lt.layer_id = ? AND lt.trip_id = ?`,
  );
  const journeyIdOf = new Map<string, number>();
  for (const row of db.prepare("SELECT id, hash FROM journeys").iterate()) {
    const r = row as { hash: string; id: number };
    journeyIdOf.set(r.hash, r.id);
  }
  let checked = 0,
    missing = 0,
    wrong = 0;

  const outer = new StreamZip.async({ file: zipPath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder);

  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    const tripsFile = zip.file("trips.txt");
    if (!tripsFile) continue;
    const lines = createInterface({
      input: tripsFile.nodeStream("nodebuffer"),
      crlfDelay: Infinity,
    });
    let cols: string[] | null = null;
    for await (const line of lines) {
      if (!line) continue;
      const fields = splitCsv(line.replace(/^\uFEFF/, ""));
      if (!cols) {
        cols = fields.map((c) => c.trim());
        continue;
      }
      const at = (name: string) => {
        const i = cols!.indexOf(name);
        return i >= 0 ? (fields[i] ?? "") : "";
      };
      const tripId = at("trip_id");
      if (!tripId) continue;
      checked++;
      const held = membership.get(layerId, tripId) as
        | {
            direction: number | null;
            headsign: string | null;
            journey_id: number;
            route_id: string;
            service_id: string;
            shape_id: string | null;
          }
        | undefined;
      if (!held) {
        missing++;
        continue;
      }
      const direction = at("direction_id");
      const same =
        held.route_id === at("route_id") &&
        held.service_id === at("service_id") &&
        (held.direction ?? "") ===
          (direction === "" ? "" : Number(direction)) &&
        (held.headsign ?? "") === at("trip_headsign") &&
        (held.shape_id ?? "") === at("shape_id");
      if (!same) {
        if (wrong < 3)
          log(
            `    WRONG ${tripId}: stored ${held.route_id}/${held.service_id}/${held.headsign}/${held.shape_id}`,
          );
        wrong++;
      }
    }
  }
  await outer.close();
  return { checked, missing, wrong };
}

/**
 * Rebuild every shape in a feed from the store and compare it against the zip. A second streaming pass, as
 * holding a feed's coordinates for a check during the fill is what made it unrunnable.
 */
async function verifyShapes(
  db: DatabaseSync,
  zipPath: string,
  layerId: number,
): Promise<{ checked: number; mismatched: number; missing: number }> {
  const arcs = new Map<number, number[]>();
  for (const row of db.prepare("SELECT id, coords FROM arcs").iterate()) {
    const r = row as { coords: string; id: number };
    arcs.set(r.id, JSON.parse(r.coords) as number[]);
  }
  const geomOf = db.prepare(
    `SELECT g.arc_ids AS arcIds FROM layer_shapes ls JOIN geometries g ON g.id = ls.geometry_id
      WHERE ls.layer_id = ? AND ls.shape_id = ?`,
  );
  let checked = 0,
    missing = 0,
    mismatched = 0;

  const outer = new StreamZip.async({ file: zipPath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder);

  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    const file = zip.file("shapes.txt");
    if (!file) continue;
    const lines = createInterface({
      input: file.nodeStream("nodebuffer"),
      crlfDelay: Infinity,
    });
    let cols: string[] | null = null;
    let idCol = 0,
      latCol = 1,
      lonCol = 2,
      seqCol = 3;
    let current: string | null = null;
    let points: [number, number, number][] = [];

    const compare = () => {
      if (current === null || points.length === 0) return;
      points.sort((a, b) => a[0] - b[0]);
      const raw: number[] = [];
      for (const p of points) raw.push(p[1], p[2]);
      points = [];
      const want = corrected(raw);
      if (want.length < 4) return;
      checked++;
      const held = geomOf.get(layerId, current) as
        { arcIds: string } | undefined;
      if (!held) {
        missing++;
        return;
      }
      const got = joinArcs(arcs, JSON.parse(held.arcIds) as number[]);
      if (got.length !== want.length || got.some((v, i) => v !== want[i])) {
        if (mismatched < 3)
          log(
            `    MISMATCH ${current}: ${want.length / 2} points vs ${got.length / 2} stored`,
          );
        mismatched++;
      }
    };

    for await (const line of lines) {
      if (!line) continue;
      const fields = splitCsv(line.replace(/^\uFEFF/, ""));
      if (!cols) {
        cols = fields.map((c) => c.trim());
        idCol = cols.indexOf("shape_id");
        latCol = cols.indexOf("shape_pt_lat");
        lonCol = cols.indexOf("shape_pt_lon");
        seqCol = cols.indexOf("shape_pt_sequence");
        continue;
      }
      const id = fields[idCol] ?? "";
      if (!id) continue;
      if (id !== current) {
        compare();
        current = id;
      }
      points.push([
        Number(fields[seqCol]) || 0,
        Number(fields[latCol]),
        Number(fields[lonCol]),
      ]);
    }
    compare();
    current = null;
  }
  await outer.close();
  return { checked, missing, mismatched };
}

type StoredLayer = Layer & { label: string };

function readLayers(db: DatabaseSync): StoredLayer[] {
  return db
    .prepare(
      "SELECT id, label, covers_from AS coversFrom, covers_to AS coversTo FROM layers ORDER BY id",
    )
    .all() as StoredLayer[];
}

function report(db: DatabaseSync) {
  const layers = readLayers(db);
  if (layers.length === 0) {
    log("No layers registered.");
    return;
  }
  log(`${layers.length} layer(s):`);
  for (const layer of layers)
    log(
      `  ${layer.id}  ${layer.label.padEnd(14)} ${layer.coversFrom} → ${layer.coversTo}`,
    );
  const coverage = layerCoverage(layers);
  log(`Coverage: ${coverage?.from} → ${coverage?.to}`);
  const gaps = coverageGaps(layers);
  if (gaps.length === 0) log("No gaps — every date in that span has a layer.");
  else
    for (const gap of gaps)
      log(`  GAP: ${gap.from} → ${gap.to} (no feed describes these dates)`);
  // The rule at the edges and middle of the span: the dates a reader would want to check by hand.
  const probes = [coverage!.from, "20260915", coverage!.to];
  log("Resolution:");
  for (const date of probes) {
    const hit = layerForDate(layers, date) as StoredLayer | null;
    log(`  ${date} → ${hit ? `layer ${hit.id} (${hit.label})` : "no layer"}`);
  }
}

/**
 * What ran on a date: resolves the layer, then its active services (weekday mask, validity window, then
 * calendar_dates exceptions) and counts their trips. Ignoring exceptions runs a full weekday timetable on
 * Christmas Day.
 */
function tripsOnDate(
  db: DatabaseSync,
  date: string,
): { layer: StoredLayer; services: number; trips: number } | null {
  const layer = layerForDate(readLayers(db), date) as StoredLayer | null;
  if (!layer) return null;
  // GTFS weekday bits are Monday-first; Date.getUTCDay is Sunday-first.
  const weekday =
    (new Date(
      Date.UTC(
        Number(date.slice(0, 4)),
        Number(date.slice(4, 6)) - 1,
        Number(date.slice(6, 8)),
      ),
    ).getUTCDay() +
      6) %
    7;
  const active = db
    .prepare(
      `SELECT folder, service_id FROM layer_services
        WHERE layer_id = ? AND (days & (1 << ?)) <> 0 AND start_date <= ? AND end_date >= ?
          AND NOT EXISTS (SELECT 1 FROM layer_service_dates d
                           WHERE d.layer_id = layer_services.layer_id AND d.folder = layer_services.folder
                             AND d.service_id = layer_services.service_id AND d.date = ? AND d.added = 0)
        UNION
       SELECT folder, service_id FROM layer_service_dates
        WHERE layer_id = ? AND date = ? AND added = 1`,
    )
    .all(layer.id, weekday, date, date, date, layer.id, date) as {
    folder: string;
    service_id: string;
  }[];
  if (active.length === 0) return { layer, services: 0, trips: 0 };
  const keys = active.map((s) => `${s.folder}\u0000${s.service_id}`);
  const placeholders = keys.map(() => "?").join(",");
  const trips = db
    .prepare(
      `SELECT COUNT(*) c FROM layer_trips lt JOIN trips t ON t.id = lt.trip
        WHERE lt.layer_id = ? AND (t.folder || char(0) || t.service_id) IN (${placeholders})`,
    )
    .get(layer.id, ...keys) as { c: number };
  return { layer, services: active.length, trips: trips.c };
}

/** A GTFS date is exactly YYYYMMDD. Anything else must not bound coverage. */
function isGtfsDate(value: string | undefined): value is string {
  return !!value && /^\d{8}$/.test(value);
}

/** min(start_date) … max(end_date) across every mode folder's calendar.txt. */
async function coverageOf(
  zipPath: string,
): Promise<{ from: string; to: string } | null> {
  const outer = new StreamZip.async({ file: zipPath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder);
  let from: string | null = null;
  let to: string | null = null;
  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    const file = zip.file("calendar.txt");
    if (!file) continue;
    const lines = createInterface({
      input: file.nodeStream("nodebuffer"),
      crlfDelay: Infinity,
    });
    let cols: string[] | null = null;
    for await (const line of lines) {
      if (!line) continue;
      const fields = line
        .split(",")
        .map((f) => f.replace(/^﻿?"|"$/g, "").trim());
      if (!cols) {
        cols = fields;
        continue;
      }
      const start = fields[cols.indexOf("start_date")];
      const end = fields[cols.indexOf("end_date")];
      // Compared as strings, so a malformed value poisons the min/max: "0" sorts below every real date. PTV's
      // 2026-11-11 feed shipped three Transport Victoria calendar rows with start_date "0", making the feed look
      // like it covered all time, and the order guard refused it. Only 8-digit dates count.
      if (isGtfsDate(start) && (from === null || start < from)) from = start;
      if (isGtfsDate(end) && (to === null || end > to)) to = end;
    }
    // SkyBus's calendar counts toward coverage like any other folder's.
    void SKYBUS_FOLDER;
  }
  await outer.close();
  return from && to ? { from, to } : null;
}

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex").slice(0, 16);
}

async function main() {
  const argv = process.argv;
  await mkdir(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(STORE_PATH);
  createSchema(db);

  if (argv.includes("--status")) {
    report(db);
    db.close();
    return;
  }

  const onAt = argv.indexOf("--on");
  if (onAt !== -1) {
    const date = argv[onAt + 1];
    const answer = tripsOnDate(db, date);
    if (!answer) log(`${date}: no layer covers this date`);
    else
      log(
        `${date}: layer ${answer.layer.id} (${answer.layer.label}) — ${answer.services.toLocaleString()} services active, ${answer.trips.toLocaleString()} trips`,
      );
    db.close();
    return;
  }

  if (argv.includes("--verify")) {
    const at = argv.indexOf("--zip");
    const target = at !== -1 ? argv[at + 1] : DEFAULT_ZIP;
    const labelAt = argv.indexOf("--label");
    log(`Verifying every trip in ${target} against the store…`);
    const result = await verifyJourneys(db, target);
    log(
      `  journeys: ${result.checked.toLocaleString()} trips rebuilt, ${result.missing} with no journey, ${result.mismatched} mismatched`,
    );
    let bad = result.missing + result.mismatched;
    if (labelAt !== -1) {
      const layer = db
        .prepare("SELECT id FROM layers WHERE label = ?")
        .get(argv[labelAt + 1]) as { id: number } | undefined;
      if (!layer) {
        log(
          `  no layer labelled "${argv[labelAt + 1]}" — skipping the membership check`,
        );
      } else {
        const trips = await verifyTrips(db, target, layer.id);
        log(
          `  trips:    ${trips.checked.toLocaleString()} checked, ${trips.missing} absent from the layer, ${trips.wrong} describing something else`,
        );
        bad += trips.missing + trips.wrong;
        const shapes = await verifyShapes(db, target, layer.id);
        log(
          `  shapes:   ${shapes.checked.toLocaleString()} rebuilt, ${shapes.missing} with no geometry, ${shapes.mismatched} mismatched`,
        );
        bad += shapes.missing + shapes.mismatched;
      }
    }
    if (bad) process.exitCode = 1;
    db.close();
    return;
  }

  const zipArg = argv.indexOf("--zip");
  const zipPath = zipArg !== -1 ? argv[zipArg + 1] : DEFAULT_ZIP;
  const labelArg = argv.indexOf("--label");
  const label =
    labelArg !== -1
      ? argv[labelArg + 1]
      : (zipPath.split("/").pop() ?? zipPath).replace(/\.zip$/, "");
  if (!existsSync(zipPath)) {
    console.error(`No such zip: ${zipPath}`);
    process.exitCode = 1;
    return;
  }

  const coverage = await coverageOf(zipPath);
  if (!coverage) {
    console.error(
      `${zipPath} has no calendar.txt in any folder — cannot date it.`,
    );
    process.exitCode = 1;
    return;
  }

  const existing = db
    .prepare("SELECT id FROM layers WHERE label = ?")
    .get(label) as { id: number } | undefined;

  // Ingest order is the chronology: ids are MAX(id) + 1, and everything downstream reads a higher id as a
  // later feed (layerForDate, newestLayer(), droppedShapes). An older feed ingested after a newer one would
  // invert all of that quietly, so it is refused: the fix is to rebuild in order.
  const newest = db
    .prepare("SELECT label, covers_from FROM layers ORDER BY id DESC LIMIT 1")
    .get() as { covers_from: string; label: string } | undefined;
  if (!existing && newest && coverage.from < newest.covers_from) {
    console.error(
      `Refusing to ingest "${label}" (covers from ${coverage.from}): the store's newest layer ` +
        `"${newest.label}" covers from ${newest.covers_from}, and a layer ingested out of order would ` +
        `claim to supersede it.\n` +
        `Rebuild in chronological order instead: delete ${STORE_PATH} and ingest oldest first.`,
    );
    process.exitCode = 1;
    return;
  }

  const id =
    existing?.id ??
    ((
      db.prepare("SELECT MAX(id) AS m FROM layers").get() as {
        m: number | null;
      }
    ).m ?? 0) + 1;
  db.prepare(
    `INSERT INTO layers (id, label, source_sha, ingested_at, covers_from, covers_to)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       label = excluded.label, source_sha = excluded.source_sha,
       covers_from = excluded.covers_from, covers_to = excluded.covers_to`,
  ).run(
    id,
    label,
    await sha256(zipPath),
    Date.now(),
    coverage.from,
    coverage.to,
  );

  log(`Layer ${id} "${label}": ${coverage.from} → ${coverage.to}`);

  const before = Date.now();
  const stats = await fillJourneys(db, zipPath);
  const seconds = ((Date.now() - before) / 1000).toFixed(0);
  log(
    `  ${stats.trips.toLocaleString()} trips → ${stats.reusedJourneys.toLocaleString()} reused an existing journey ` +
      `(${((stats.reusedJourneys / stats.trips) * 100).toFixed(1)}%), ${stats.newJourneys.toLocaleString()} new`,
  );
  log(`  ${stats.calls.toLocaleString()} calls written in ${seconds}s`);
  if (stats.split)
    log(
      `  WARNING: ${stats.split} trips had non-contiguous rows and were hashed in pieces`,
    );
  const totals = db
    .prepare(
      "SELECT (SELECT COUNT(*) FROM journeys) j, (SELECT COUNT(*) FROM journey_calls) c",
    )
    .get() as { c: number; j: number };
  log(
    `  store now holds ${totals.j.toLocaleString()} journeys / ${totals.c.toLocaleString()} calls`,
  );

  const shapes = await fillShapes(db, zipPath, id);
  log(
    `  ${shapes.shapes.toLocaleString()} shapes, ${shapes.pointsIn.toLocaleString()} points in → ` +
      `${shapes.newPoints.toLocaleString()} stored (${((shapes.newPoints / shapes.pointsIn) * 100).toFixed(1)}%), ` +
      `${shapes.reusedGeometries.toLocaleString()} reused a geometry already held`,
  );

  const masked = await fillStopsAndRoutes(db, zipPath, id);
  log(
    `  ${masked.stops.toLocaleString()} stop rows and ${masked.routes.toLocaleString()} route rows masked`,
  );

  const services = await fillServices(db, zipPath, id);
  log(
    `  ${services.services.toLocaleString()} services, ${services.dates.toLocaleString()} calendar exceptions`,
  );

  const tripsBefore = Date.now();
  const trips = await fillTrips(db, zipPath, id);
  log(
    `  ${trips.trips.toLocaleString()} trips → ${trips.reusedTrips.toLocaleString()} already interned ` +
      `(${((trips.reusedTrips / trips.trips) * 100).toFixed(1)}%), ${trips.newTrips.toLocaleString()} new` +
      ` in ${((Date.now() - tripsBefore) / 1000).toFixed(0)}s`,
  );
  if (trips.unmatched)
    log(
      `  ${trips.unmatched.toLocaleString()} trips had no stop_times and were skipped`,
    );
  if (trips.collisions)
    log(
      `  WARNING: ${trips.collisions} trips collided within this layer — the trip tuple is not unique`,
    );
  const tripTotals = db
    .prepare(
      "SELECT (SELECT COUNT(*) FROM trips) t, (SELECT COUNT(*) FROM layer_trips) lt",
    )
    .get() as { lt: number; t: number };
  log(
    `  store now holds ${tripTotals.t.toLocaleString()} trips / ${tripTotals.lt.toLocaleString()} layer memberships`,
  );

  report(db);
  db.close();
}

void main();
