import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import zlib from "node:zlib";
import cache from "memory-cache";
import { getTimestamp } from "../util";
import { DB_PATH } from "./gtfs-data";

// ─── Runtime GTFS store ────────────────────────────────────────────────────────
// The heavy lifting (parsing the 500 MB zip-of-zips) happens offline in
// scripts/ingest-gtfs.ts, which writes a single SQLite database. At runtime every
// endpoint is a SQLite query — whole tables are streamed through gzip and cached;
// per-id lookups (stop_times, trips, shapes) are indexed. SQLite is memory-mapped
// and the cached gzip buffers are a few tens of MB, so this fits a 1 GB Pi.

const gzip = promisify(zlib.gzip);
const ONE_DAY = 86_400_000;

// ─── SQLite (lazy, read-only singleton) ────────────────────────────────────────
// Cached on globalThis so it survives Next dev's module hot-reloads — otherwise
// editing this file re-evaluates the module, re-opens the handle, and leaks/breaks
// the native node:sqlite connection (every DB route then 500s until a restart).
const dbHolder = globalThis as unknown as { __gtfsDb?: DatabaseSync };
function getDb(): DatabaseSync {
  if (!dbHolder.__gtfsDb) dbHolder.__gtfsDb = new DatabaseSync(DB_PATH, { readOnly: true });
  return dbHolder.__gtfsDb;
}

// Rail-station list (name + coordinates) for reverse-labelling synthetic lines
// (e.g. naming the SRL phases' termini). location_type=1 is the GTFS parent-station
// record — actual railway stations, not the bus stops that merely have "Station St"
// in their name — and the "… Railway Station" suffix is trimmed to the suburb name.
// Cached — the scan parses the whole stops table.
export function getRailStations(): { name: string; lat: number; lon: number }[] {
  const key = "rail-stations:v2"; // bump when the selection/cleaning below changes
  const hit = cache.get(key) as { name: string; lat: number; lon: number }[] | null;
  if (hit) return hit;
  const out: { name: string; lat: number; lon: number }[] = [];
  for (const row of getDb().prepare("SELECT json FROM stops").iterate()) {
    const s = JSON.parse((row as { json: string }).json) as {
      stop_name?: string;
      stop_lat?: number;
      stop_lon?: number;
      location_type?: number | string;
    };
    if (!s.stop_name || s.stop_lat == null || s.stop_lon == null) continue;
    if (String(s.location_type) !== "1") continue;
    const name = s.stop_name.replace(/\s+Railway Station.*$/i, "").trim();
    out.push({ name: name || s.stop_name, lat: s.stop_lat, lon: s.stop_lon });
  }
  cache.put(key, out, ONE_DAY);
  return out;
}

const gzipResponse = (body: BodyInit | Buffer) =>
  new Response(body as BodyInit, { headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" } });

const notFound = () => new Response("null", { status: 404, headers: { "Content-Type": "application/json" } });

// Maps the endpoint path segment (…/api/gtfs/<segment>) to its SQLite table.
const SEGMENT_TO_TABLE: Record<string, string> = {
  routes: "routes",
  stops: "stops",
  trips: "trips",
  calendar: "calendar",
  "calendar-dates": "calendar_dates",
  agency: "agency",
  levels: "levels",
  pathways: "pathways",
  transfers: "transfers",
};

// Per-table id column for filtering. When the request carries this query param, the
// endpoint returns only the matching rows (and [] for unknown ids) instead of the
// whole table. transfers is omitted — it has no single id (composite from/to stop).
// Values are a fixed whitelist, so they're safe to interpolate into SQL.
const TABLE_ID_COLUMN: Record<string, string> = {
  routes: "route_id",
  stops: "stop_id",
  calendar: "service_id",
  calendar_dates: "service_id",
  agency: "agency_id",
  levels: "level_id",
  pathways: "pathway_id",
};

// Whole-table endpoints. Plain tables are assembled from SQLite — each table's
// `json` column already holds the exact row shape the client expects. An id query
// param (named after the table's id column) filters to those rows. (The shapes
// endpoints are derived structures and handled by their own functions below.)
export async function getData(request: Request): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const segment = pathname.split("/").filter(Boolean).pop() ?? "";
  const table = SEGMENT_TO_TABLE[segment];
  if (!table) {
    console.warn(getTimestamp(), request.method, 404, request.url, "(unknown table)");
    return gzipResponse(await gzip("[]"));
  }

  // Filter by id when the param is present — never fall through to the whole table.
  const idCol = TABLE_ID_COLUMN[table];
  const idParam = idCol ? searchParams.get(idCol) : null;
  if (idParam != null) {
    const ids = idParam.split(",").map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) return gzipResponse(await gzip("[]"));
    const rows = getDb()
      .prepare(`SELECT json FROM ${table} WHERE ${idCol} IN (${ids.map(() => "?").join(",")})`)
      .all(...ids) as Array<{ json: string }>;
    console.info(getTimestamp(), request.method, 200, request.url, `(${rows.length} by ${idCol})`);
    return gzipResponse(await gzip("[" + rows.map((r) => r.json).join(",") + "]"));
  }

  const body = await gzippedTable(table);
  console.info(getTimestamp(), request.method, 200, request.url);
  return gzipResponse(body);
}

// A whole table as a gzipped JSON array, cached after first build. Rows are
// streamed from SQLite through gzip so even the 313k-row trips table never
// materialises fully in memory. `table` is only ever a fixed whitelist value.
async function gzippedTable(table: string): Promise<Buffer> {
  const key = `table:${table}`;
  const hit = cache.get(key) as Buffer | null;
  if (hit) return hit;
  const gz = zlib.createGzip();
  const chunks: Buffer[] = [];
  gz.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    gz.on("end", () => resolve(Buffer.concat(chunks)));
    gz.on("error", reject);
  });
  gz.write("[");
  let first = true;
  for (const row of getDb().prepare(`SELECT json FROM ${table}`).iterate()) {
    if (!gz.write((first ? "" : ",") + (row as { json: string }).json)) {
      await new Promise((r) => gz.once("drain", r));
    }
    first = false;
  }
  gz.end("]");
  const buf = await done;
  cache.put(key, buf, ONE_DAY);
  return buf;
}

// Full deduped shapes payload { g: geometries, s: shape_id→index }, assembled
// from the geometries + shapes tables. Cached after first build.
export async function getAllShapesData(): Promise<Response> {
  const key = "shapes:all";
  const hit = cache.get(key) as Buffer | null;
  if (hit) return gzipResponse(hit);
  const db = getDb();
  const g: number[][] = [];
  for (const row of db.prepare("SELECT idx, coords FROM geometries ORDER BY idx").iterate()) {
    const r = row as { idx: number; coords: string };
    g[r.idx] = JSON.parse(r.coords);
  }
  const s: Record<string, number> = {};
  for (const row of db.prepare("SELECT shape_id, geom_idx FROM shapes").iterate()) {
    const r = row as { shape_id: string; geom_idx: number };
    s[r.shape_id] = r.geom_idx;
  }
  const buf = await gzip(JSON.stringify({ g, s }));
  cache.put(key, buf, ONE_DAY);
  return gzipResponse(buf);
}

// Main-shapes payload { g, s, m }: geometry + index for main shapes only, plus
// metadata for every classified shape. Assembled from the shape tables; cached.
export async function getMainShapesData(): Promise<Response> {
  const key = "shapes:main";
  const hit = cache.get(key) as Buffer | null;
  if (hit) return gzipResponse(hit);
  const db = getDb();

  const geomByIdx = new Map<number, number[]>();
  for (const row of db.prepare("SELECT idx, coords FROM geometries").iterate()) {
    const r = row as { idx: number; coords: string };
    geomByIdx.set(r.idx, JSON.parse(r.coords));
  }

  // Keep geometry only for main shapes, remapping to a compact index range.
  const mainRows = db.prepare("SELECT shape_id, geom_idx FROM shapes WHERE is_main = 1").all() as Array<{
    shape_id: string;
    geom_idx: number;
  }>;
  const used = [...new Set(mainRows.map((r) => r.geom_idx))].sort((a, b) => a - b);
  const remap = new Map<number, number>();
  const g: number[][] = [];
  for (const old of used) {
    remap.set(old, g.length);
    g.push(geomByIdx.get(old)!);
  }
  const s: Record<string, number> = {};
  for (const r of mainRows) s[r.shape_id] = remap.get(r.geom_idx)!;

  const m: Record<
    string,
    {
      route_id: string;
      trip_id: string;
      headsign: string;
      direction: number;
      kind: string;
      pattern: number;
      trips: number;
      days: number;
    }
  > = {};
  for (const row of db
    .prepare(
      "SELECT shape_id, route_id, trip_id, headsign, direction, kind, pattern, pat_trips, pat_days FROM shapes WHERE kind IS NOT NULL",
    )
    .iterate()) {
    const r = row as {
      shape_id: string;
      route_id: string | null;
      trip_id: string | null;
      headsign: string | null;
      direction: number | null;
      kind: string;
      pattern: number | null;
      pat_trips: number | null;
      pat_days: number | null;
    };
    m[r.shape_id] = {
      route_id: r.route_id ?? "",
      trip_id: r.trip_id ?? "",
      headsign: r.headsign ?? "",
      direction: r.direction ?? 0,
      kind: r.kind,
      pattern: r.pattern ?? -1,
      trips: r.pat_trips ?? 0,
      days: r.pat_days ?? 0,
    };
  }

  const buf = await gzip(JSON.stringify({ g, s, m }));
  cache.put(key, buf, ONE_DAY);
  return gzipResponse(buf);
}

// Single shape geometry, on demand — indexed lookup, no full table in memory.
export async function getShapeByIdData(shapeId: string): Promise<Response> {
  const row = getDb()
    .prepare("SELECT g.coords AS coords FROM shapes sh JOIN geometries g ON g.idx = sh.geom_idx WHERE sh.shape_id = ?")
    .get(shapeId) as { coords: string } | undefined;
  if (!row) return notFound();
  const coords = JSON.parse(row.coords) as number[];
  return gzipResponse(await gzip(JSON.stringify({ g: [coords], s: { [shapeId]: 0 } })));
}

// Geometry for a batch of shape_ids as the deduped {g,s} structure. Used to
// resolve headings/bounds for live vehicles running non-main shape variants,
// whose geometry isn't in the main-shapes payload.
export async function getShapesByIdsData(shapeIds: string[]): Promise<Response> {
  if (shapeIds.length === 0) return gzipResponse(await gzip('{"g":[],"s":{}}'));
  const placeholders = shapeIds.map(() => "?").join(",");
  const rows = getDb()
    .prepare(
      `SELECT sh.shape_id AS shape_id, sh.geom_idx AS geom_idx, gm.coords AS coords
       FROM shapes sh JOIN geometries gm ON gm.idx = sh.geom_idx
       WHERE sh.shape_id IN (${placeholders})`,
    )
    .all(...shapeIds) as Array<{ shape_id: string; geom_idx: number; coords: string }>;
  const g: number[][] = [];
  const posByGeom = new Map<number, number>();
  const s: Record<string, number> = {};
  for (const r of rows) {
    let pos = posByGeom.get(r.geom_idx);
    if (pos === undefined) {
      pos = g.length;
      g.push(JSON.parse(r.coords));
      posByGeom.set(r.geom_idx, pos);
    }
    s[r.shape_id] = pos;
  }
  return gzipResponse(await gzip(JSON.stringify({ g, s })));
}

// One or more trips by id — returns the same Trip[] shape as the full endpoint.
export async function getFilteredTripData(tripIds: string[]): Promise<Response> {
  if (tripIds.length === 0) return gzipResponse(await gzip("[]"));
  const placeholders = tripIds.map(() => "?").join(",");
  const rows = getDb()
    .prepare(`SELECT json FROM trips WHERE trip_id IN (${placeholders})`)
    .all(...tripIds) as Array<{ json: string }>;
  const body = "[" + rows.map((r) => r.json).join(",") + "]";
  return gzipResponse(await gzip(body));
}

// Stop-time rows for a single trip (any mode, including bus). Plain JSON — the
// client fetches this per selected vehicle, so payloads are tiny.
export async function getStopTimeData(request: Request): Promise<Response> {
  const tripId = new URL(request.url).searchParams.get("trip_id");
  if (!tripId) return new Response("[]", { headers: { "Content-Type": "application/json" } });
  const rows = getDb()
    .prepare(
      `SELECT stop_id, stop_sequence, arrival_time, departure_time, stop_headsign, pickup_type, drop_off_type
       FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence`,
    )
    .all(tripId)
    .map((r) => {
      const row = r as Record<string, unknown>;
      return { trip_id: tripId, ...row };
    });
  return new Response(JSON.stringify(rows), { headers: { "Content-Type": "application/json" } });
}

// Resolves a GTFS trip_id to the params resolveRunPattern needs (PTV bridge).
export async function getGtfsTripContext(tripId: string): Promise<{
  routeNumber: string;
  headsign: string;
  startTime: string;
  routeType: number;
} | null> {
  const trip = getDb().prepare("SELECT route_id, headsign FROM trips WHERE trip_id = ?").get(tripId) as
    | { route_id: string | null; headsign: string | null }
    | undefined;
  if (!trip || !trip.route_id) return null;
  const route = getDb().prepare("SELECT route_type, short_name FROM routes WHERE route_id = ?").get(trip.route_id) as
    | { route_type: number | null; short_name: string | null }
    | undefined;
  const routeNumber = route?.short_name ? String(route.short_name) : "";
  if (!routeNumber) return null;
  const firstStop = getDb()
    .prepare("SELECT departure_time, arrival_time FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence LIMIT 1")
    .get(tripId) as { departure_time: string | null; arrival_time: string | null } | undefined;
  const startTime = firstStop?.departure_time ?? firstStop?.arrival_time ?? "";
  if (!startTime) return null;
  return { routeNumber, headsign: trip.headsign ?? "", startTime, routeType: route?.route_type ?? 3 };
}
