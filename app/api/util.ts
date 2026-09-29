import { RouteId } from "@/generated/route-ids";
import { RouteType } from "@/types/gtfs";
import cache from "memory-cache";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { ETA_QUANTUM_MS } from "@/app/lib/tram-progress";
import { COLORS } from "../constants";
import { pathDistances } from "../lib/along-shape";
import {
  Bearing,
  bearing,
  closestPointOnShape,
  haversine,
  type Point as GeoPoint,
  roundCoord,
  toCardinal,
} from "../lib/geo";
import { MODES } from "../lib/modes";
import { routeGroupKeys } from "../lib/route-group";
import { getTimestamp } from "../lib/timestamp";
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
  dbHolder.__gtfsDb ??= new DatabaseSync(DB_PATH, { readOnly: true });
  return dbHolder.__gtfsDb;
}

// Rail-station list (name + coordinates) for reverse-labelling synthetic lines
// (e.g. naming the SRL phases' termini). location_type=1 is the GTFS parent-station
// record — actual railway stations, not the bus stops that merely have "Station St"
// in their name — and the "… Railway Station" suffix is trimmed to the suburb name.
// Cached — the scan parses the whole stops table.
export function getRailStations(): {
  lat: number;
  lon: number;
  name: string;
}[] {
  const key = "rail-stations:v2"; // bump when the selection/cleaning below changes
  const hit = cache.get(key) as
    { lat: number; lon: number; name: string }[] | null;
  if (hit) return hit;
  const out: { lat: number; lon: number; name: string }[] = [];
  for (const row of getDb().prepare("SELECT json FROM stops").iterate()) {
    const s = JSON.parse((row as { json: string }).json) as {
      location_type?: number | string;
      stop_lat?: number;
      stop_lon?: number;
      stop_name?: string;
    };
    if (!s.stop_name || s.stop_lat == null || s.stop_lon == null) continue;
    if (String(s.location_type) !== "1") continue;
    const name = s.stop_name.replace(/\s+Railway Station.*$/i, "").trim();
    out.push({ name: name || s.stop_name, lat: s.stop_lat, lon: s.stop_lon });
  }
  cache.put(key, out, ONE_DAY);
  return out;
}

// Route number (short_name) → GTFS route_id for a route_type, cached. Resolves a TramTracker
// route number (e.g. tram "3a" → base "3", or a connecting bus number) back to a GTFS route
// for its icon/colour. First route_id wins when a number is shared across variants.
export function getRouteIdByNumber(routeType: number): Map<string, string> {
  const key = `route-by-number:${routeType}`;
  const hit = cache.get(key) as Map<string, string> | null;
  if (hit) return hit;
  const map = new Map<string, string>();
  for (const row of getDb()
    .prepare(
      "SELECT route_id, short_name FROM routes WHERE route_type = ? AND short_name != ''",
    )
    .iterate(routeType)) {
    const r = row as { route_id: string; short_name: string };
    if (!map.has(r.short_name)) map.set(r.short_name, r.route_id);
  }
  cache.put(key, map, ONE_DAY);
  return map;
}

// Tram route number → GTFS route_id (route_type 0).
export function getTramRouteIdByNumber(): Map<string, string> {
  return getRouteIdByNumber(0);
}

// GTFS route_id middle segment (uppercased) → every route_id of `routeType` carrying it, e.g. "G53" →
// the four 67/68/69/70-G53-aus-1 routes. Bus route_ids are "<feed>-<code>-<agency>-<n>" and the same
// public route is duplicated across operator feeds, so this is one-to-many by design. It exists because
// the PTV Timetable API names regional buses by a LETTER-PREFIXED code ("4-G53" = Geelong 53) while their
// GTFS short_name is the bare number ("53") — which Bendigo's B53 also has. Matching on the number alone
// therefore crosses towns; matching on the code doesn't. Routes whose id isn't in that shape (rail/tram,
// "aus:vic:vic-03-6:") simply don't appear here — they're resolved by their id directly.
export function getRouteIdsByCode(routeType: number): Map<string, string[]> {
  const key = `route-ids-by-code:${routeType}`;
  const hit = cache.get(key) as Map<string, string[]> | null;
  if (hit) return hit;
  const map = new Map<string, string[]>();
  for (const row of getDb()
    .prepare("SELECT route_id FROM routes WHERE route_type = ?")
    .iterate(routeType)) {
    const { route_id } = row as { route_id: string };
    const m = /^\d+-([^-]+)-/.exec(route_id);
    if (!m) continue;
    const code = m[1].toUpperCase();
    const arr = map.get(code);
    if (arr) arr.push(route_id);
    else map.set(code, [route_id]);
  }
  cache.put(key, map, ONE_DAY);
  return map;
}

// Public route NUMBER → every route_id carrying it, but ONLY where the route_id's own middle segment
// agrees with the number ("53-400-aus-1" short_name "400" segment "400" ✓). Returns all matches, because
// the same public bus route is duplicated across operator feeds (200 = 14/17/33-200-aus-1) and a
// disruption naming it affects every copy.
//
// The corroboration requirement is what stops a bare number matching the wrong town. Neither field is
// sufficient alone, and each rejects a case the other lets through:
//   - short_name alone matched Mildura's "6-M40-vpt-1" (short_name "400") to Melbourne's route 400.
//   - the id segment alone matched Albury's "6-901-vpt-2" (segment "901", short_name "NSW901") to the
//     Frankston–Melbourne Airport SmartBus, and "21-695-F-aus-1" (segment "695") to route 695.
// Requiring both to say the same thing excludes all of them and keeps every genuine metro-bus match.
// A route whose number is only in one of the two fields simply isn't matchable this way — deliberately,
// since guessing would attach a disruption to a town 300 km from the one it's about.
export function getRouteIdsByNumber(routeType: number): Map<string, string[]> {
  const key = `route-ids-by-number:corroborated:${routeType}`;
  const hit = cache.get(key) as Map<string, string[]> | null;
  if (hit) return hit;
  const map = new Map<string, string[]>();
  for (const row of getDb()
    .prepare(
      "SELECT route_id, short_name FROM routes WHERE route_type = ? AND short_name != ''",
    )
    .iterate(routeType)) {
    const r = row as { route_id: string; short_name: string };
    const segment = /^\d+-([^-]+)-/.exec(r.route_id)?.[1];
    if (!segment || segment.toUpperCase() !== r.short_name.toUpperCase())
      continue;
    const arr = map.get(r.short_name);
    if (arr) arr.push(r.route_id);
    else map.set(r.short_name, [r.route_id]);
  }
  cache.put(key, map, ONE_DAY);
  return map;
}

// Every GTFS route_id, for existence-checking an id built from another source. The PTV Timetable API
// names routes by their OLD-format GTFS id ("3-006", "2-ALM") which maps onto our new-format ids
// ("aus:vic:vic-03-6:", "aus:vic:vic-02-ALM:") — the transform is right for rail and tram but wrong for
// buses (whose ids come from a differently-shaped feed), so the result has to be checked, not trusted.
export function getRouteIdSet(): Set<string> {
  const key = "route-id-set";
  const hit = cache.get(key) as Set<string> | null;
  if (hit) return hit;
  const set = new Set<string>();
  for (const row of getDb().prepare("SELECT route_id FROM routes").iterate())
    set.add((row as { route_id: string }).route_id);
  cache.put(key, set, ONE_DAY);
  return set;
}

// The reverse of getStopPtvId(): PTV Timetable stop_id → the GTFS stop id(s) it names, COLLAPSED TO THE
// PARENT STATION where there is one. A station's platforms all carry the station's PTV id, so the raw
// reverse lookup returns every platform (Essendon → 15543, 15544, 15545, 22253); collapsing to
// `parent_station` (vic:rail:ESD) both dedupes them and matches the convention GTFS-R alerts already use,
// which is what lets the panel render one station badge per affected station. Stops with no parent (bus
// and tram stops) keep their own id. Still one-to-many: one PTV id can name several unrelated stops.
// Scans the whole stops table, so it's cached (~20k ids over ~31k stops).
export function getStopIdsByPtvId(): Map<number, string[]> {
  const key = "stop-ids-by-ptv-id:v2"; // bump when the collapsing below changes
  const hit = cache.get(key) as Map<number, string[]> | null;
  if (hit) return hit;
  const map = new Map<number, string[]>();
  for (const row of getDb()
    .prepare("SELECT stop_id, json FROM stops")
    .iterate()) {
    const r = row as { json: string; stop_id: string };
    const stop = JSON.parse(r.json) as {
      parent_station?: string;
      stop_url?: string;
    };
    const m = /\/stop\/(\d+)\//.exec(String(stop.stop_url ?? ""));
    if (!m) continue;
    const ptvId = Number(m[1]);
    const id = stop.parent_station?.trim() || r.stop_id;
    const arr = map.get(ptvId);
    if (arr) {
      if (!arr.includes(id)) arr.push(id);
    } else map.set(ptvId, [id]);
  }
  cache.put(key, map, ONE_DAY);
  return map;
}

const gzipResponse = (body: BodyInit | Buffer) =>
  new Response(body as BodyInit, {
    headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
  });

/**
 * Response.json(), gzipped.
 *
 * For endpoints built per request, which cannot use the cached whole-table dumps above. The tram sweep
 * went out uncompressed at 3.35 MB a poll — every other endpoint here compresses about ten to one, and
 * on a phone that difference is the whole budget.
 *
 * Level 1, not the default 6: this runs on every request and the body changes every time (positions are
 * advanced to now), so there is nothing to cache and the trade is CPU against bytes. Level 1 gets most
 * of the ratio for a fraction of the time.
 */
export async function gzipJson(value: unknown): Promise<Response> {
  return gzipResponse(await gzip(JSON.stringify(value), { level: 1 }));
}

const notFound = () =>
  new Response("null", {
    status: 404,
    headers: { "Content-Type": "application/json" },
  });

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
    console.warn(
      getTimestamp(),
      request.method,
      404,
      request.url,
      "(unknown table)",
    );
    return gzipResponse(await gzip("[]"));
  }

  // Filter by id when the param is present — never fall through to the whole table.
  const idCol = TABLE_ID_COLUMN[table];
  const idParam = idCol ? searchParams.get(idCol) : null;
  if (idParam != null) {
    const ids = idParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (ids.length === 0) return gzipResponse(await gzip("[]"));
    const rows = getDb()
      .prepare(
        `SELECT json FROM ${table} WHERE ${idCol} IN (${ids.map(() => "?").join(",")})`,
      )
      .all(...ids) as Array<{ json: string }>;
    console.info(
      getTimestamp(),
      request.method,
      200,
      request.url,
      `(${rows.length} by ${idCol})`,
    );
    return gzipResponse(
      await gzip("[" + rows.map((r) => r.json).join(",") + "]"),
    );
  }

  const body = await gzippedTable(table);
  console.info(getTimestamp(), request.method, 200, request.url);
  return gzipResponse(body);
}

// Optional WHERE for whole-table dumps (fixed constants — safe to interpolate).
// The vic:rail feed is station accessibility infrastructure (entrances, lifts, taxi
// ranks, drop-offs, …) that's never boarded and never in stop_times, so it's excluded
// from the stops payload entirely rather than filtered on the client.
const TABLE_WHERE: Record<string, string> = {
  stops: "stop_id NOT LIKE 'vic:rail:%'",
};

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
  const where = TABLE_WHERE[table] ? ` WHERE ${TABLE_WHERE[table]}` : "";
  for (const row of getDb()
    .prepare(`SELECT json FROM ${table}${where}`)
    .iterate()) {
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

/** A stored geometry as it goes on the wire: the flat [lat, lon, lat, lon, …] array at COORD_DP.
 *
 *  The store keeps coordinates exactly as the feed gave them — full float64s, eight decimal places,
 *  about a millimetre. Those trailing digits are finer than GPS, never reach a pixel at any zoom the map
 *  offers, and being effectively random they are the LEAST compressible part of the payload. geo.ts
 *  already declares 6 dp as the precision for everything on the wire (see COORD_DP); the shapes payload
 *  is by far the largest thing on it and was the one place that never applied it.
 *
 *  It mattered off-LAN. main_only carries 2.17 million coordinates: 8.0 MB gzipped / 33.8 MB of JSON
 *  before, 6.0 MB / 29.4 MB after. Over a VPN on mobile data the old payload took 20–56 s (measured) and
 *  the phone aborted partway, so the map drew no lines at all.
 *
 *  Used where geometry is put on the wire, NOT where it is read for computation — getRouteTicks keeps
 *  working from the unrounded coordinates its bearing maths has always used. */
function wireGeometry(coords: string): number[] {
  return (JSON.parse(coords) as number[]).map(roundCoord);
}

/* "Runs no track of its own" — the geometry half of the shorter-version test below.
 *
 *  Station sets alone cannot tell a short working from a separate routing. The Werribee line is why:
 *  its direct run calls at a subset of the via-Altona-Loop stations, yet it is a line of its own — it
 *  leaves the corridor at Newport and rejoins at Laverton, on track the loop run never touches. The
 *  Craigieburn run that omits Southern Cross is the opposite case: same rails end to end, just one stop
 *  fewer, and drawing it would lay a second polyline over the first. So a pattern is only a shorter
 *  version of another if its PATH also lies on that other's path.
 *
 *  Coordinates are the geometries table's flat [lat, lon, lat, lon, …]. Distances are planar, in metres
 *  scaled for Melbourne's latitude — at a 60 m threshold the projection error over Victoria is ~2 m. */
const COVER_EPS_M = 60; // a parallel track through a station throat sits well beyond this
// Off-path metres a "covered" run may still have. Low enough to keep a short bus deviation that serves
// no stop of its own, which costs the occasional few-hundred-metre stub where a short working leaves a
// terminus from a different platform group — track the service genuinely runs. The routings this test
// exists to keep apart (direct vs via City Loop, Werribee direct vs via Altona Loop) differ by km.
const OWN_TRACK_M = 250;
const SAMPLE_M = 30;
const GRID_M = 120;
const METRES_PER_DEGREE_LAT = 111_320;
const METRES_PER_DEGREE_LON = 88_000; // 111_320 × cos(37.8°)

type SegmentGrid = Map<string, number[]>; // cell key → index of each segment's first coordinate

function segmentGrid(coords: number[]): SegmentGrid {
  const grid: SegmentGrid = new Map();
  for (let i = 0; i + 3 < coords.length; i += 2) {
    const xA = (coords[i + 1] * METRES_PER_DEGREE_LON) / GRID_M;
    const yA = (coords[i] * METRES_PER_DEGREE_LAT) / GRID_M;
    const xB = (coords[i + 3] * METRES_PER_DEGREE_LON) / GRID_M;
    const yB = (coords[i + 2] * METRES_PER_DEGREE_LAT) / GRID_M;
    for (
      let cx = Math.floor(Math.min(xA, xB));
      cx <= Math.floor(Math.max(xA, xB));
      cx++
    )
      for (
        let cy = Math.floor(Math.min(yA, yB));
        cy <= Math.floor(Math.max(yA, yB));
        cy++
      ) {
        const key = `${cx}|${cy}`;
        let cell = grid.get(key);
        if (!cell) grid.set(key, (cell = []));
        cell.push(i);
      }
  }
  return grid;
}

/** Metres from (latitude, longitude) to the segment starting at `i`, both projected flat. */
function distanceToSegment(
  coords: number[],
  i: number,
  latitude: number,
  longitude: number,
): number {
  const x = longitude * METRES_PER_DEGREE_LON;
  const y = latitude * METRES_PER_DEGREE_LAT;
  const xA = coords[i + 1] * METRES_PER_DEGREE_LON;
  const yA = coords[i] * METRES_PER_DEGREE_LAT;
  const dx = coords[i + 3] * METRES_PER_DEGREE_LON - xA;
  const dy = coords[i + 2] * METRES_PER_DEGREE_LAT - yA;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared
    ? Math.max(0, Math.min(1, ((x - xA) * dx + (y - yA) * dy) / lengthSquared))
    : 0;
  return Math.hypot(x - (xA + t * dx), y - (yA + t * dy));
}

function onPath(
  grid: SegmentGrid,
  coords: number[],
  latitude: number,
  longitude: number,
): boolean {
  const cx = Math.floor((longitude * METRES_PER_DEGREE_LON) / GRID_M);
  const cy = Math.floor((latitude * METRES_PER_DEGREE_LAT) / GRID_M);
  for (let gx = cx - 1; gx <= cx + 1; gx++)
    for (let gy = cy - 1; gy <= cy + 1; gy++)
      for (const i of grid.get(`${gx}|${gy}`) ?? [])
        if (distanceToSegment(coords, i, latitude, longitude) <= COVER_EPS_M)
          return true;
  return false;
}

/** Metres of `inner` that run further than COVER_EPS_M from `outer` — the length of track `inner` has
 *  to itself. Walked at SAMPLE_M so a shortcut between two on-path vertices is caught. */
function ownTrackMetres(
  inner: number[],
  outer: number[],
  outerGrid: SegmentGrid,
): number {
  let own = 0;
  let previousOff = false;
  let first = true;
  for (let i = 0; i + 3 < inner.length; i += 2) {
    const latitude = inner[i];
    const longitude = inner[i + 1];
    const deltaLatitude = inner[i + 2] - latitude;
    const deltaLongitude = inner[i + 3] - longitude;
    const length = Math.hypot(
      deltaLatitude * METRES_PER_DEGREE_LAT,
      deltaLongitude * METRES_PER_DEGREE_LON,
    );
    const steps = Math.max(1, Math.ceil(length / SAMPLE_M));
    for (let step = 0; step < steps; step++) {
      const t = step / steps;
      const off = !onPath(
        outerGrid,
        outer,
        latitude + t * deltaLatitude,
        longitude + t * deltaLongitude,
      );
      // Each sample stands for the span back to the one before it: both ends off, the whole span is the
      // run's own; one end off, half of it.
      if (!first)
        own += (length / steps) * ((off ? 1 : 0) + (previousOff ? 1 : 0)) * 0.5;
      previousOff = off;
      first = false;
    }
  }
  return own;
}

/** Whether `inner`'s path lies on `outer`'s — no stretch of track of its own worth drawing. */
function pathCoveredBy(
  inner: number[],
  outer: number[],
  outerGrid: SegmentGrid,
): boolean {
  if (inner.length < 4 || outer.length < 4) return false;
  return ownTrackMetres(inner, outer, outerGrid) <= OWN_TRACK_M;
}

// Full deduped shapes payload { g: geometries, s: shape_id→index }, assembled
// from the geometries + shapes tables. Cached after first build.
export async function getAllShapesData(): Promise<Response> {
  // v2: geometry is serialised at COORD_DP (see wireGeometry), so a cached v1 buffer is stale.
  const key = "shapes:all:v2";
  const hit = cache.get(key) as Buffer | null;
  if (hit) return gzipResponse(hit);
  const db = getDb();
  const g: number[][] = [];
  for (const row of db
    .prepare("SELECT idx, coords FROM geometries ORDER BY idx")
    .iterate()) {
    const r = row as { coords: string; idx: number };
    g[r.idx] = wireGeometry(r.coords);
  }
  const s: Record<string, number> = {};
  for (const row of db
    .prepare("SELECT shape_id, geom_idx FROM shapes")
    .iterate()) {
    const r = row as { geom_idx: number; shape_id: string };
    s[r.shape_id] = r.geom_idx;
  }
  const buf = await gzip(JSON.stringify({ g, s }));
  cache.put(key, buf, ONE_DAY);
  return gzipResponse(buf);
}

// The shape_ids the default map actually draws — getMainShapesData's "main line" set (is_main + canonical
// line shapes). Cached as a side effect of that build so the route-ticks layer can emit ticks for EXACTLY
// the drawn shapes (every canonical variant), not just is_main. Date-independent (canonical doesn't depend
// on the date), so a static key; refreshed whenever getMainShapesData rebuilds.
const MAIN_LINE_SHAPE_IDS_KEY = "main-line-shape-ids:v1";
async function getMainLineShapeIds(): Promise<Set<string>> {
  let ids = cache.get(MAIN_LINE_SHAPE_IDS_KEY) as Set<string> | null;
  if (!ids) {
    await mainShapes(); // builds + caches the set (cache-hit + cheap once built today)
    ids = cache.get(MAIN_LINE_SHAPE_IDS_KEY) as Set<string> | null;
  }
  return ids ?? new Set();
}

// Every shape that can EVER appear as a polyline — one per (variant-group, geometry) across ALL
// classified shapes, not just browse-drawn ones. Clicking any route/variant/vehicle draws that variant's
// geometry (mergeGroupShapeIds fan-out), so the route-ticks layer emits ticks for all of these; the
// selection also fetches + draws the same geometries (see useSelection), keeping ticks and polylines in
// lockstep for EVERY variant (incl. "hidden until selected" ones). Cached by getMainShapesData.
const DRAWABLE_SHAPE_IDS_KEY = "drawable-shape-ids:v2";
async function getDrawableShapeIds(): Promise<Set<string>> {
  let ids = cache.get(DRAWABLE_SHAPE_IDS_KEY) as Set<string> | null;
  if (!ids) {
    await mainShapes();
    ids = cache.get(DRAWABLE_SHAPE_IDS_KEY) as Set<string> | null;
  }
  return ids ?? new Set();
}

/**
 * Main-shapes payload, optionally narrowed to a set of feeds.
 *
 * GEOMETRY is what the feed filter applies to, and it is the only thing worth filtering: of the payload's
 * 5.53 MB on the wire, `g` is 5.16 MB, `m` is 0.22 MB and `p` is 0.14 MB. Measured against the modes a
 * first visit actually shows (tram, metro train, regional train), 145 of the 1730 geometries are drawn
 * and the other 1585 — 19.98 MB decoded, mostly buses and coaches — are for modes behind an unticked box.
 *
 * METADATA AND SCHEDULE ARE NEVER FILTERED, and that is deliberate rather than an oversight. The filter
 * panel builds its route list from `m` (see routeIdsWithShapes) and its status dots from `p`, so a feed
 * missing from either shows as a mode with 0 routes and disabled checkboxes — the exact broken screen
 * this whole line of work started from. They are cheap enough to always send.
 *
 * `geometryOnly` is for the follow-up requests, when a mode is ticked and the client already holds the
 * metadata: it then wants the 5 MB half and none of the 0.36 MB it has.
 */
export async function getMainShapesData(
  options: { feeds?: readonly string[]; geometryOnly?: boolean } = {},
): Promise<Response> {
  const { feeds, geometryOnly = false } = options;
  const scope = feeds ? [...feeds].sort().join(",") : "all";
  const key = `shapes:main:v18:${melbParts(new Date()).dateStr}:${scope}:${
    geometryOnly ? "geom" : "full"
  }`;
  const hit = cache.get(key) as Buffer | null;
  if (hit) return gzipResponse(hit);
  const full = await mainShapes();
  const payload = feeds
    ? projectFeeds(full, new Set(feeds), geometryOnly)
    : full;
  const buf = await gzip(JSON.stringify(payload));
  cache.put(key, buf, ONE_DAY);
  return gzipResponse(buf);
}

type MainShapes = Awaited<ReturnType<typeof buildMainShapes>>;

/** The whole payload, built once a day and shared by every narrowed variant served from it. */
async function mainShapes(): Promise<MainShapes> {
  const key = `shapes:main-object:v18:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as MainShapes | null;
  if (hit) return hit;
  const built = await buildMainShapes();
  cache.put(key, built, ONE_DAY);
  return built;
}

/** route_id → the feed it belongs to, matching how the client derives it (route.feed ?? route_type). */
function routeFeeds(): Map<string, string> {
  const key = "route-feeds:v1";
  const hit = cache.get(key) as Map<string, string> | null;
  if (hit) return hit;
  const feeds = new Map<string, string>();
  for (const row of getDb()
    .prepare("SELECT route_id, route_type, json FROM routes")
    .iterate()) {
    const r = row as { json: string; route_id: string; route_type: number };
    let feed = String(r.route_type);
    try {
      feed = (JSON.parse(r.json) as { feed?: string }).feed ?? feed;
    } catch {
      /* keep the route_type fallback */
    }
    feeds.set(r.route_id, feed);
  }
  cache.put(key, feeds, ONE_DAY);
  return feeds;
}

/** Keep only the geometry belonging to these feeds, renumbering the index so `g` stays dense. */
function projectFeeds(
  full: MainShapes,
  feeds: Set<string>,
  geometryOnly: boolean,
) {
  const feedOf = routeFeeds();
  const g: number[][] = [];
  const s: Record<string, number> = {};
  const remap = new Map<number, number>();
  for (const [shapeId, index] of Object.entries(full.s)) {
    const routeId = full.m[shapeId]?.route_id;
    if (!routeId || !feeds.has(feedOf.get(routeId) ?? "")) continue;
    let mapped = remap.get(index);
    if (mapped === undefined) {
      mapped = g.length;
      remap.set(index, mapped);
      g.push(full.g[index]);
    }
    s[shapeId] = mapped;
  }
  return geometryOnly ? { g, s } : { g, s, m: full.m, p: full.p };
}

async function buildMainShapes() {
  // v18: the "shorter version" drop now needs geometry coverage as well as a station subset, so a
  // routing with track of its own (Werribee direct, the direct CBD approaches) draws again.
  // v15: `m` gained `geom` (geom_idx) for tick matching.
  // v14: the canonical-line + road-merge rules now also cover coach + replacement bus (were is_main only).
  // v13: parentGroup is now keyed by route GROUP (feed+short+long name) not route_id, so a route's split
  // route_ids collapse to one variant everywhere (filter list + map canonical). v12: buses additionally
  // merge "effectively the same" canonical variants (same headsign + endpoints → keep the fullest). v11:
  // the canonical-line set (maximal non-skipping stopping patterns, subset ones
  // dropped) covers buses too, not just metro. v10 introduced it for metro (full branch + City Loop) and
  // the per-shape `mainLine` flag. v8: each shape's metadata gains a `skips` flag. v7: the
  // per-pattern timetable `p` is date-accurate (current week's active services) and expressed in
  // service-day minutes (24:00+ kept whole), so the key carries the Melbourne date — a new day rebuilds
  // it; yesterday's entry expires via ONE_DAY TTL. (v6 swapped the badge's `daysNow` for validFrom/To.)
  // v16: geometry serialised at COORD_DP (see wireGeometry).
  const db = getDb();

  // Rounded on the way in rather than at the g.push that consumes this: that push is the map's only
  // reader, so there is no second consumer needing full precision.
  const geomByIdx = new Map<number, number[]>();
  for (const row of db
    .prepare("SELECT idx, coords FROM geometries")
    .iterate()) {
    const r = row as { coords: string; idx: number };
    geomByIdx.set(r.idx, wireGeometry(r.coords));
  }

  // Parent-station variant grouping AND express-skip detection — both derived from each pattern's
  // (parent-collapsed) station sequence, so computed together in one pass over a representative trip per
  // pattern. groupByPattern is the variant-merge key (platform-only variants collapse; trams/buses have
  // no parents so stay per-pattern). skipsByPattern flags express/limited patterns and drives BOTH the
  // metro geometry selection below and each shape's `skips` metadata.
  // Route "group key" — the identity the filter groups route_ids by. Victorian GTFS splits one route
  // across several operator/contract route_ids ("1 Moe - Traralgon" under 64/65/66-L01); parentGroup
  // below is keyed by THIS, not route_id, so a route's duplicate route_ids sharing a stop sequence
  // collapse to one variant everywhere (filter list + map). Different routes keep distinct keys, so they
  // never merge. The rule lives in app/lib/route-group.ts, shared with the client's groupKey.
  const routeGroupKey = routeGroupKeys(
    (
      db
        .prepare("SELECT route_id, route_type, short_name, json FROM routes")
        .all() as {
        json: string;
        route_id: string;
        route_type: number;
        short_name: string | null;
      }[]
    ).map((r) => {
      let feed = String(r.route_type);
      let longName = "";
      try {
        const j = JSON.parse(r.json) as {
          feed?: string;
          route_long_name?: string;
        };
        feed = j.feed ?? feed;
        longName = j.route_long_name ?? "";
      } catch {
        /* keep defaults */
      }
      return {
        routeId: r.route_id,
        feed,
        shortName: r.short_name ?? "",
        longName,
      };
    }),
  );
  const gkOf = (routeId: string) => routeGroupKey.get(routeId) ?? routeId;

  const patternRep = db
    .prepare(
      "SELECT route_id, direction, pattern, MIN(trip_id) AS tid FROM shapes WHERE kind IS NOT NULL AND trip_id IS NOT NULL GROUP BY route_id, direction, pattern",
    )
    .all() as Array<{
    direction: number;
    pattern: number;
    route_id: string;
    tid: string;
  }>;
  const nodeSeqStmt = db.prepare(
    "SELECT COALESCE(s.parent_station, st.stop_id) AS node FROM stop_times st JOIN stops s ON s.stop_id = st.stop_id WHERE st.trip_id = ? ORDER BY st.stop_sequence",
  );
  // Express "skip" edges per route+direction (from build-skips): a from→to station pair a pattern runs
  // as a shortcut, passing the stations between without stopping. A pattern SKIPS if any consecutive
  // pair of its stations is such an edge.
  const skipEdges = new Map<string, Set<string>>(); // "route|dir" → {"from|to"}
  for (const row of db
    .prepare("SELECT route_id, direction, from_stop, to_stop FROM skips")
    .iterate()) {
    const r = row as {
      direction: number;
      from_stop: string;
      route_id: string;
      to_stop: string;
    };
    const key = `${r.route_id}|${r.direction}`;
    let set = skipEdges.get(key);
    if (!set) skipEdges.set(key, (set = new Set()));
    set.add(`${r.from_stop}|${r.to_stop}`);
  }
  const groupByFingerprint = new Map<string, number>();
  const groupByPattern = new Map<string, number>();
  const skipsByPattern = new Map<string, boolean>();
  const groupStations = new Map<number, Set<string>>(); // parentGroup gid → its station set
  const groupEnds = new Map<number, [string, string]>(); // gid → [first, last] station
  let nextParentGroup = 1;
  for (const r of patternRep) {
    const nodes = (nodeSeqStmt.all(r.tid) as Array<{ node: string }>).map(
      (x) => x.node,
    );
    const fp = `${gkOf(r.route_id)}|${r.direction}|${nodes.join(",")}`;
    let gid = groupByFingerprint.get(fp);
    if (gid == null) {
      groupByFingerprint.set(fp, (gid = nextParentGroup++));
      groupStations.set(gid, new Set(nodes));
      if (nodes.length) groupEnds.set(gid, [nodes[0], nodes[nodes.length - 1]]);
    }
    groupByPattern.set(`${r.route_id}|${r.direction}|${r.pattern}`, gid);

    const edges = skipEdges.get(`${r.route_id}|${r.direction}`);
    let skips = false;
    if (edges)
      for (let i = 1; i < nodes.length; i++)
        if (edges.has(`${nodes[i - 1]}|${nodes[i]}`)) {
          skips = true;
          break;
        }
    skipsByPattern.set(`${r.route_id}|${r.direction}|${r.pattern}`, skips);
  }

  const shapeRows = db
    .prepare(
      "SELECT sh.shape_id AS shape_id, sh.geom_idx AS geom_idx, sh.route_id AS route_id, sh.direction AS direction, sh.pattern AS pattern, sh.is_main AS is_main, sh.pat_trips AS pat_trips, sh.headsign AS headsign, r.route_type AS route_type FROM shapes sh JOIN routes r ON r.route_id = sh.route_id WHERE sh.kind IS NOT NULL",
    )
    .all() as Array<{
    direction: number;
    geom_idx: number;
    headsign: string | null;
    is_main: number;
    pat_trips: number | null;
    pattern: number;
    route_id: string;
    route_type: number;
    shape_id: string;
  }>;

  // "Canonical line" shapes — the maximal stopping patterns that match a line map (full branch + City
  // Loop for metro; every genuinely-distinct routing for buses) without the short-workings, express
  // variants and reissue duplicates that made a line like Craigieburn render 13 polylines. Per
  // route+direction: take the non-skipping parent-station groups, drop any whose station SET is a subset
  // of another (a "shorter version" — short-working or express, whose stops are all contained in a fuller
  // run), and keep ONE representative geometry per surviving group (the most-served). Applied to metro +
  // all road modes (bus, regional bus, coach, replacement bus): metro's two CBD routings (via-loop /
  // via-Southern Cross) are each maximal so both survive (the loop ring draws); a road route keeps each
  // branch/deviation that stops somewhere the others don't. Road modes have no parent stations (so
  // grouping is by stop sequence) and no skip edges (so nothing is filtered as express) — the same code
  // handles all of them. Trams keep their own is_main + a/d-variant system.
  const CANONICAL_LINE_MODES = new Set<number>([
    RouteType.UrbanRail,
    RouteType.Bus,
    RouteType.RegionalBus,
    RouteType.RegionalCoach,
    RouteType.ReplacementBus,
  ]);
  // Road modes: use the canonical set as the sole main-line source (no is_main re-add) and get the
  // "effectively same" headsign+endpoints merge. Metro is canonical too but keeps is_main and no merge.
  const ROAD_MODES = new Set<number>([
    RouteType.Bus,
    RouteType.RegionalBus,
    RouteType.RegionalCoach,
    RouteType.ReplacementBus,
  ]);
  const canonicalLine = new Set<string>(); // representative shape_ids
  {
    type Group = {
      bestGeom: number;
      bestShape: string;
      bestTrips: number;
      gid: number;
      headsign: string;
      set: Set<string>;
    };
    const byRouteDir = new Map<
      string,
      { gids: Map<number, Group>; routeType: number }
    >();
    for (const r of shapeRows) {
      if (!CANONICAL_LINE_MODES.has(r.route_type)) continue;
      const pkey = `${r.route_id}|${r.direction}|${r.pattern}`;
      if (skipsByPattern.get(pkey)) continue; // all-stops (non-skipping) only
      const gid = groupByPattern.get(pkey);
      const set = gid != null ? groupStations.get(gid) : undefined;
      if (gid == null || !set) continue;
      // Scope by route group (not route_id) so a route's split route_ids share one canonical set — the
      // rep is picked across them, collapsing cross-route_id copies (identical or not) to one geometry.
      const rd = `${gkOf(r.route_id)}|${r.direction}`;
      let entry = byRouteDir.get(rd);
      if (!entry)
        byRouteDir.set(
          rd,
          (entry = { routeType: r.route_type, gids: new Map() }),
        );
      const trips = r.pat_trips ?? 0;
      const g = entry.gids.get(gid);
      if (!g)
        entry.gids.set(gid, {
          gid,
          set,
          bestShape: r.shape_id,
          bestGeom: r.geom_idx,
          bestTrips: trips,
          headsign: r.headsign ?? "",
        });
      else if (trips > g.bestTrips) {
        g.bestShape = r.shape_id;
        g.bestGeom = r.geom_idx;
        g.bestTrips = trips;
        g.headsign = r.headsign ?? "";
      }
    }
    for (const { routeType, gids } of byRouteDir.values()) {
      const all = [...gids.values()];
      // Drop "shorter versions": a group whose stations are a subset of another's AND whose path lies on
      // that other's path (pathCoveredBy) — a short working or a run that simply stops less often, with
      // no track of its own to draw.
      //
      // The subset half alone drops too much, and the Werribee line is why: its direct run calls at a
      // subset of the via-Altona-Loop stations, so every non-loop shape was dropped and the direct line
      // never drew. It is not a shorter version of the loop run — it leaves the corridor at Newport and
      // rejoins at Laverton, track the loop run never touches. The geometry half keeps it, while still
      // dropping the same-rails cases (the Craigieburn run that omits Southern Cross, the Belgrave run
      // that omits East Richmond), which would otherwise lay a second polyline over the first.
      const gridCache = new Map<number, SegmentGrid>();
      const gridFor = (g: Group) => {
        let grid = gridCache.get(g.bestGeom);
        if (!grid)
          gridCache.set(
            g.bestGeom,
            (grid = segmentGrid(geomByIdx.get(g.bestGeom) ?? [])),
          );
        return grid;
      };
      let kept = all.filter(
        (g) =>
          !all.some(
            (o) =>
              o !== g &&
              g.set.size < o.set.size &&
              [...g.set].every((station) => o.set.has(station)) &&
              pathCoveredBy(
                geomByIdx.get(g.bestGeom) ?? [],
                geomByIdx.get(o.bestGeom) ?? [],
                gridFor(o),
              ),
          ),
      );
      // Road modes only: merge variants that are "effectively the same" — same headsign AND same
      // endpoints (first & last stop) is the same origin→destination service with minor mid-route
      // deviations, so keep the fullest (most stops). NOT applied to metro, whose via-loop and
      // via-Southern-Cross routings share endpoints yet must both draw (the loop ring). merge_group can't
      // do this (it needs an identical physical path); these road deviations differ by real stops.
      if (ROAD_MODES.has(routeType)) {
        const byEnds = new Map<string, Group>();
        for (const g of kept) {
          const [first, last] = groupEnds.get(g.gid) ?? ["", ""];
          const key = `${g.headsign}${first}${last}`;
          const cur = byEnds.get(key);
          if (!cur || g.set.size > cur.set.size) byEnds.set(key, g);
        }
        kept = [...byEnds.values()];
      }
      for (const g of kept) canonicalLine.add(g.bestShape);
    }
  }

  // A shape is drawn on the default map ("main line"). Road modes use the canonical set ONLY (the pure
  // subset rule) — deliberately NOT is_main, because a road route's most-served pattern is often itself a
  // short-working, and re-adding it would contradict "don't render shorter versions" (the fuller run we
  // keep already covers its stops). Metro keeps is_main OR canonical (unchanged); every other mode is
  // is_main only (not a canonical-line mode, so canonicalLine.has is false → is_main).
  const isMainLine = (r: {
    is_main: number;
    route_type: number;
    shape_id: string;
  }) =>
    ROAD_MODES.has(r.route_type)
      ? canonicalLine.has(r.shape_id)
      : r.is_main === 1 || canonicalLine.has(r.shape_id);
  const mainRows = shapeRows.filter(isMainLine);
  const mainLineShapes = new Set(mainRows.map((r) => r.shape_id));
  // Share the drawn-shape set with the route-ticks layer (see getMainLineShapeIds).
  cache.put(MAIN_LINE_SHAPE_IDS_KEY, mainLineShapes, ONE_DAY);
  const used = [...new Set(mainRows.map((r) => r.geom_idx))].sort(
    (a, b) => a - b,
  );
  const remap = new Map<number, number>();
  const g: number[][] = [];
  for (const old of used) {
    remap.set(old, g.length);
    g.push(geomByIdx.get(old)!);
  }
  const s: Record<string, number> = {};
  for (const r of mainRows) s[r.shape_id] = remap.get(r.geom_idx)!;

  // Representative trip's scheduled span (first→last stop, seconds), so the client can estimate a
  // vehicle's journey end (start time + duration) — used to hide vehicles once their run is long over.
  // Indexed by trip_id, so each lookup is a fast index scan; times are zero-padded HH:MM:SS.
  const tripSpan = db.prepare(
    "SELECT MIN(COALESCE(departure_time, arrival_time)) mn, MAX(COALESCE(departure_time, arrival_time)) mx FROM stop_times WHERE trip_id = ?",
  );
  const durationOf = (tripId: string): number => {
    const span = tripSpan.get(tripId) as
      { mn: string | null; mx: string | null } | undefined;
    const mn = span?.mn ? gtfsTimeToSec(span.mn) : null;
    const mx = span?.mx ? gtfsTimeToSec(span.mx) : null;
    return mn != null && mx != null && mx > mn ? mx - mn : 0;
  };

  const m: Record<
    string,
    {
      days: number;
      direction: number;
      duration: number;
      geom: number;
      headsign: string;
      isMain: boolean;
      kind: string;
      mainLine: boolean;
      mergeGroup: number | null;
      parentGroup: number | null;
      pattern: number;
      route_id: string;
      skips: boolean;
      trip_id: string;
      trips: number;
      validFrom: string | null;
      validTo: string | null;
    }
  > = {};
  for (const row of db
    .prepare(
      "SELECT shape_id, route_id, trip_id, headsign, direction, kind, pattern, pat_trips, pat_days, is_main, geom_idx, merge_group FROM shapes WHERE kind IS NOT NULL",
    )
    .iterate()) {
    const r = row as {
      direction: number | null;
      geom_idx: number;
      headsign: string | null;
      is_main: number | null;
      kind: string;
      merge_group: number | null;
      pat_days: number | null;
      pat_trips: number | null;
      pattern: number | null;
      route_id: string | null;
      shape_id: string;
      trip_id: string | null;
    };
    m[r.shape_id] = {
      route_id: r.route_id ?? "",
      trip_id: r.trip_id ?? "",
      headsign: r.headsign ?? "",
      direction: r.direction ?? 0,
      kind: r.kind,
      pattern: r.pattern ?? -1,
      trips: r.pat_trips ?? 0,
      days: r.pat_days ?? 0, // all-time weekday footprint (ingest)
      validFrom: null, // service validity window (earliest start … latest end) — filled below
      validTo: null,
      duration: r.trip_id ? durationOf(r.trip_id) : 0,
      isMain: !!r.is_main,
      skips: false, // filled below (per pattern)
      mainLine: mainLineShapes.has(r.shape_id),
      geom: r.geom_idx, // DB geometry id — the stable key matching route-ticks' `geom` (reissues share it)
      mergeGroup: r.merge_group ?? null,
      parentGroup: null, // filled below
    };
  }

  // Assign each shape's variant-merge group + skip flag from the per-pattern maps computed above.
  for (const meta of Object.values(m)) {
    const key = `${meta.route_id}|${meta.direction}|${meta.pattern}`;
    meta.parentGroup = groupByPattern.get(key) ?? null;
    meta.skips = skipsByPattern.get(key) ?? false;
  }

  // Drawable shapes = one representative shape per (variant-group, geometry) for EVERY classified shape —
  // not just the browse-drawn ones. Clicking any route/variant/vehicle fans out to its group
  // (mergeGroupShapeIds) and draws its geometries, so ticks must exist for all of them (incl. the
  // "hidden until selected" express/short-working variants). Keyed by parentGroup (fallback: shape_id)
  // so it matches the client's variant grouping; deduped by geometry so reissues don't pile up; prefers
  // a main-line shape as each geometry's rep so its tick carries main_line=true (drives the browse
  // filter). ≈ old payload (~4.1k shapes / 122k points). Mirrored by useSelection, which fetches+draws.
  const drawableShapes = new Set<string>();
  const seenGroupGeom = new Set<string>();
  for (const preferMainLine of [true, false])
    for (const r of shapeRows) {
      if (preferMainLine && !mainLineShapes.has(r.shape_id)) continue;
      const group = m[r.shape_id]?.parentGroup ?? `s${r.shape_id}`;
      const gg = `${group}|${r.geom_idx}`;
      if (seenGroupGeom.has(gg)) continue;
      seenGroupGeom.add(gg);
      drawableShapes.add(r.shape_id);
    }
  cache.put(DRAWABLE_SHAPE_IDS_KEY, drawableShapes, ONE_DAY);

  // Per-pattern weekly timetable: for each pattern, the sorted, deduped first-stop departure MINUTES-
  // since-SERVICE-midnight on each GTFS service weekday (Mon=0 … Sun=6). Lets the filter show a time-
  // aware status dot (upcoming / running-now / none) instead of an all-day one. A GTFS time ≥ 24:00 is
  // kept whole (e.g. 25:14 → 1514) and stays on its service day — NOT rolled to the next calendar day —
  // so a late trip reads as an upcoming service that evening; the status dot maps it back to physical
  // time via a today + yesterday-tail frame pair. PTV reissues a pattern under several service_ids, so
  // the same clock time repeats: deduped per weekday. The "running now" window reuses each `duration`.
  //
  // Date-accurate (this is the key detail): each weekday maps to an ACTUAL date in a 7-day window around
  // today, and its active services come from `activeServices` — the same helper the Services list uses,
  // honouring calendar validity windows AND calendar_dates exceptions. So a pattern whose service period
  // has expired or not yet begun (e.g. a Saturday-only service that ended last week and its replacement
  // that starts next week) no longer lights the dot on a day it doesn't actually run. The payload
  // therefore depends on the date, so the cache key does too (dateStr below).
  //
  // The window is [today-1 … today+5], NOT this calendar week (Mon–Sun): the status dot reads only
  // today and YESTERDAY (for after-midnight tails), so yesterday must always be the real previous date —
  // including at the Sun→Mon boundary, where a Mon–Sun mapping would send "yesterday=Sunday" to NEXT
  // Sunday. The other five days' exact dates are never read date-sensitively, so this-vs-next week is moot.
  const PAYLOAD_WD_COL = [
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
  ] as const;
  const todayParts = melbParts(new Date());
  const todayIdx = PAYLOAD_WD_COL.indexOf(
    todayParts.weekday as (typeof PAYLOAD_WD_COL)[number],
  ); // Mon=0 … Sun=6
  const baseUtc = Date.UTC(
    +todayParts.dateStr.slice(0, 4),
    +todayParts.dateStr.slice(4, 6) - 1,
    +todayParts.dateStr.slice(6, 8),
    12, // noon UTC anchor — day arithmetic stays clear of any DST/tz edge
  );
  const activeByDay: Set<string>[] = [];
  const activeAnyDay = new Set<string>();
  for (let d = 0; d < 7; d++) {
    // Days from today to weekday d, chosen in [-1 … +5] so yesterday (d one before today) is always the
    // real previous date, even across the Sun→Mon week boundary.
    let off = (((d - todayIdx) % 7) + 7) % 7;
    if (off === 6) off = -1;
    const dt = new Date(baseUtc + off * DAY_SECS * 1000);
    const ds = `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, "0")}${String(dt.getUTCDate()).padStart(2, "0")}`;
    const set = activeServices(ds, PAYLOAD_WD_COL[d]);
    activeByDay[d] = set;
    for (const k of set) activeAnyDay.add(k);
  }
  const departSets = new Map<number, Set<number>[]>();
  for (const row of db
    .prepare(
      `SELECT sh.pattern AS pattern, t.feed AS feed, t.service_id AS sid, st.dep AS dep
       FROM trips t
       JOIN shapes sh ON sh.shape_id = t.shape_id
       JOIN (SELECT trip_id, MIN(COALESCE(departure_time, arrival_time)) dep
             FROM stop_times GROUP BY trip_id) st ON st.trip_id = t.trip_id
       WHERE t.shape_id IS NOT NULL AND t.shape_id != '' AND sh.pattern IS NOT NULL`,
    )
    .iterate()) {
    const r = row as {
      dep: string | null;
      feed: string;
      pattern: number;
      sid: string;
    };
    const sec = gtfsTimeToSec(r.dep);
    if (sec == null) continue;
    const svcKey = `${r.feed}|${r.sid}`;
    if (!activeAnyDay.has(svcKey)) continue; // not running any day this week — skip
    // Whole minutes since SERVICE midnight (may exceed 1440 for 24:00+ trips), bucketed on the trip's
    // GTFS service day — no shift to the next physical day. So a 25:14 Saturday trip stays on Saturday
    // as 1514, and the status dot reads it as an upcoming Saturday service that evening.
    const minute = Math.floor(sec / 60);
    let byDay = departSets.get(r.pattern);
    if (!byDay)
      departSets.set(
        r.pattern,
        (byDay = Array.from({ length: 7 }, () => new Set<number>())),
      );
    for (let sd = 0; sd < 7; sd++)
      if (activeByDay[sd].has(svcKey)) byDay[sd].add(minute);
  }
  const p: Record<number, number[][]> = {};
  for (const [pattern, byDay] of departSets)
    p[pattern] = byDay.map((set) => [...set].sort((a, b) => a - b));

  // Per-pattern service validity window: earliest start_date … latest end_date across the calendar rows
  // of every service_id the pattern's trips use. Shipped so the info panel can show the period the day
  // badge applies over (e.g. "13/08 – 15/11/2026"). Dates are YYYYMMDD strings, so MIN/MAX are the
  // correct fixed-width lexicographic order. Services defined only via calendar_dates (no calendar row)
  // contribute no window (null) — rare, and the badge simply omits the period then.
  const patternValidity = new Map<number, { mn: string; mx: string }>();
  for (const row of db
    .prepare(
      `SELECT sh.pattern AS pattern, MIN(c.start_date) AS mn, MAX(c.end_date) AS mx
       FROM trips t
       JOIN shapes sh ON sh.shape_id = t.shape_id
       JOIN calendar c ON c.feed = t.feed AND c.service_id = t.service_id
       WHERE sh.pattern IS NOT NULL AND t.shape_id IS NOT NULL AND t.shape_id != ''
       GROUP BY sh.pattern`,
    )
    .iterate()) {
    const r = row as { mn: string | null; mx: string | null; pattern: number };
    if (r.mn && r.mx) patternValidity.set(r.pattern, { mn: r.mn, mx: r.mx });
  }
  for (const meta of Object.values(m)) {
    const v = patternValidity.get(meta.pattern);
    meta.validFrom = v?.mn ?? null;
    meta.validTo = v?.mx ?? null;
  }

  return { g, s, m, p };
}

// Direction-tick points for every rendered (main) polyline: at the polyline point nearest each of
// its stops, a point tagged with the bearing toward the stop and the route colour. The heavy part
// (~34M segment ops projecting ~60k stops onto ~935k geometry points) runs once and is cached, so
// the client just renders the gzipped GeoJSON FeatureCollection at /api/route-ticks.
export async function getRouteTicks(): Promise<Response> {
  const key = "route-ticks:v16"; // bump when the tick payload changes (v16: tick gained `geom` for geometry-id matching)
  const hit = cache.get(key) as Buffer | null;
  if (hit) return gzipResponse(hit);
  const db = getDb();
  // Ticks are emitted for every drawable polyline: the drawable set (main-line browse shapes + each drawn
  // variant's full selection fan-out) plus all tram/rail-replacement variants. mainLineShapes marks the
  // browse-drawn ones (`main_line` tick property). The client filters to browse (main_line) vs the
  // selected group (its fan-out) — and the selection fetches+draws those same geometries (useSelection),
  // so ticks and polylines stay in lockstep.
  const mainLineShapes = await getMainLineShapeIds();
  const drawableShapes = await getDrawableShapeIds();

  // Geometry per idx (flat [lat, lon, …], shared across shapes) and route colour per route_id.
  const geomByIdx = new Map<number, number[]>();
  for (const row of db
    .prepare("SELECT idx, coords FROM geometries")
    .iterate()) {
    const r = row as { coords: string; idx: number };
    geomByIdx.set(r.idx, JSON.parse(r.coords));
  }
  // Route colour + feed (mode) per route_id. `feed` is derived exactly as buildRoutesGeoJSON does
  // (route.feed ?? route_type) so the tick stacking key below matches the polylines'.
  const routeInfo = new Map<
    string,
    { color: string; feed: string; routeType: number }
  >();
  for (const row of db
    .prepare("SELECT route_id, route_type, json FROM routes")
    .iterate()) {
    const r = row as {
      json: string;
      route_id: string;
      route_type: number | string;
    };
    let color: string = COLORS.unknown.color;
    let feed = String(r.route_type);
    try {
      const j = JSON.parse(r.json) as {
        feed?: string | number;
        route_color?: string;
      };
      if (j.route_color)
        color = j.route_color.startsWith("#")
          ? j.route_color
          : `#${j.route_color}`;
      if (j.feed != null) feed = String(j.feed);
    } catch {
      // Unparseable route json — defaults above.
    }
    routeInfo.set(r.route_id, { color, feed, routeType: Number(r.route_type) });
  }

  // Same stacking key as the polylines (app/map/maps.tsx buildRoutesGeoJSON): mode rank dominates (scale
  // 100000 > any within-mode z-order), then route z-order; negated because MapLibre draws higher
  // sort keys on top. Carried on each tick so overlapping ticks stack like — and under — the lines.
  const modeRank = new Map<string, number>(MODES.map((m, i) => [m.feed, i]));
  const routeZ = new Map<string, number>(
    Object.values(RouteId).map((id, i) => [id as string, i]),
  );

  // Each shape's stops, in sequence, via its trip.
  const stopsForTrip = db.prepare(
    `SELECT s.stop_id AS stop_id, s.json AS json FROM stop_times st JOIN stops s ON s.stop_id = st.stop_id
     WHERE st.trip_id = ? ORDER BY st.stop_sequence`,
  );
  // Every classified shape with a trip — filtered below to the drawable set (one per variant-group +
  // geometry, ALL variants). So ticks — including per-variant terminus caps — exist for each
  // rendered/selectable polyline independently; the client filters to the browse/selected ones.
  const shapes = db
    .prepare(
      "SELECT shape_id, geom_idx, route_id, trip_id, is_main FROM shapes WHERE kind IS NOT NULL AND trip_id IS NOT NULL",
    )
    .all() as Array<{
    geom_idx: number;
    is_main: number;
    route_id: string | null;
    shape_id: string;
    trip_id: string | null;
  }>;

  const features: object[] = [];
  // Per-stop label direction: the cardinal the name label is placed (away from the line, toward the
  // stop) so it sits opposite the tick — PTV MSG p.162. Keyed by stop_id, taken from the top-priority
  // (visible, highest sortKey) route's tick at that stop so it matches the tick actually drawn.
  const stopDir = new Map<string, { bearing: number; sortKey: number }>();
  for (const sh of shapes) {
    if (!sh.trip_id) continue;
    const info = sh.route_id ? routeInfo.get(sh.route_id) : undefined;
    // Keep every drawable shape — one representative per variant-group + geometry, across ALL variants
    // (browse main-line + every selectable variant's fan-out). Everything else is a reissue duplicate of
    // a geometry already covered.
    if (!drawableShapes.has(sh.shape_id)) continue;
    const coords = geomByIdx.get(sh.geom_idx);
    if (!coords || coords.length < 4) continue;
    const path: { latitude: number; longitude: number }[] = [];
    for (let i = 0; i < coords.length; i += 2)
      path.push({ latitude: coords[i], longitude: coords[i + 1] });
    const color = info?.color ?? COLORS.unknown.color;
    const sortKey = -(
      (modeRank.get(info?.feed ?? "") ?? MODES.length) * 100000 +
      (routeZ.get(sh.route_id ?? "") ?? routeZ.size)
    );
    const stopRows = stopsForTrip.all(sh.trip_id) as Array<{
      json: string;
      stop_id: string;
    }>;
    for (let idx = 0; idx < stopRows.length; idx++) {
      const stop = JSON.parse(stopRows[idx].json) as {
        stop_lat?: number;
        stop_lon?: number;
      };
      if (stop.stop_lat == null || stop.stop_lon == null) continue;
      const s = { latitude: stop.stop_lat, longitude: stop.stop_lon };
      const foot = closestPointOnShape(s, path);
      if (!foot) continue;
      // First/last stop of the pattern → terminus (a flat cap crossing the line, like the stop-timeline
      // terminus), otherwise a normal direction tick.
      const terminus = idx === 0 || idx === stopRows.length - 1;

      // Direction from the line toward the stop: where the name label is placed (opposite the tick).
      // Record it per stop against this shape's sortKey so the top (visible) route decides the label side.
      // Only browse-drawn shapes (the main-line set) drive it — tram/rail-replacement variants shown only
      // on selection emit tick features but must not flip a stop's label side.
      const towardBearing = bearing(foot, s);
      const prevDir = stopDir.get(stopRows[idx].stop_id);
      if (
        mainLineShapes.has(sh.shape_id) &&
        (!prevDir || sortKey > prevDir.sortKey)
      )
        stopDir.set(stopRows[idx].stop_id, { sortKey, bearing: towardBearing });

      // A normal tick sits at the polyline point nearest the stop, pointing toward the stop. A terminus
      // cap instead sits at the polyline END nearest the stop, oriented across the line (perpendicular
      // to the end segment) so it caps the tip.
      let markPt = foot;
      let markBearing = towardBearing;
      if (terminus) {
        const start = path[0];
        const end = path[path.length - 1];
        const atStart = haversine(s, start) <= haversine(s, end);
        markPt = atStart ? start : end;
        const adj = atStart ? path[1] : path[path.length - 2];
        markBearing = bearing(markPt, adj) + 90; // perpendicular to the end segment (symmetric cap → sign moot)
      }

      // Round to keep the payload small: 6 dp ≈ 0.1 m, 0.1° bearing is well under a pixel of rotation.
      // `feed` recolours ticks in the service-network view; `route_id` gates them by route visibility
      // (a hidden route hides its ticks); `shape_id` selects the exact variant's ticks on selection.
      features.push({
        type: "Feature",
        properties: {
          bearing: Math.round(((markBearing + 360) % 360) * 10) / 10,
          color,
          sortKey,
          feed: info?.feed ?? "",
          route_id: sh.route_id ?? "",
          shape_id: sh.shape_id,
          // Geometry id (DB geom_idx) — the stable key the client matches a selection's drawn shapes to
          // (via shapeMetaMap[shape].geom), so reissues sharing a geometry all resolve to this tick.
          geom: sh.geom_idx,
          is_main: !!sh.is_main,
          // Browse-drawn (main-line) shape → its ticks show in browse; other ticks show only on selection.
          main_line: mainLineShapes.has(sh.shape_id),
          terminus,
        },
        geometry: {
          type: "Point",
          coordinates: [
            roundCoord(markPt.longitude),
            roundCoord(markPt.latitude),
          ],
        },
      });
    }
  }

  // Snap each stop's label bearing to a cardinal letter (N/E/S/W) — the same 4-way snap the vehicle
  // markers use (toCardinal) — for a compact stop_id → side map the client bakes onto the labels.
  const stopDirs: Record<string, string> = {};
  for (const [id, v] of stopDir)
    stopDirs[id] = CARDINAL_LETTER[toCardinal(v.bearing)];

  const buf = await gzip(
    JSON.stringify({ type: "FeatureCollection", features, stopDirs }),
  );
  cache.put(key, buf, ONE_DAY);
  return gzipResponse(buf);
}

// Cardinal → single-letter code, for the compact per-stop label-direction map in getRouteTicks.
const CARDINAL_LETTER: Record<string, string> = {
  [Bearing.North]: "N",
  [Bearing.East]: "E",
  [Bearing.South]: "S",
  [Bearing.West]: "W",
};

/** A shape's polyline as points, with cumulative distances — for placing a vehicle ALONG its line
 *  instead of across the gap between two stops (see placeAlongPath, and writePosition in tram-sweep).
 *
 *  Cached per shape because the geometry is static and the sweep asks for the same handful of shapes
 *  every refresh: the tram fleet runs ~100 distinct shapes, so this settles at a few MB and the DB is
 *  touched once per shape per process. `null` is cached too — a shape_id with no geometry will not grow
 *  one, and the sweep must not re-query it 120 times an hour.
 *
 *  `coords` is the geometries table's flat [lat, lon, lat, lon, …], the same decode the route ticks do. */
const shapePathCache = new Map<
  string,
  { cum: number[]; path: GeoPoint[] } | null
>();

export function shapePath(
  shapeId: string,
): { cum: number[]; path: GeoPoint[] } | null {
  const hit = shapePathCache.get(shapeId);
  if (hit !== undefined) return hit;
  const row = getDb()
    .prepare(
      "SELECT g.coords AS coords FROM shapes sh JOIN geometries g ON g.idx = sh.geom_idx WHERE sh.shape_id = ?",
    )
    .get(shapeId) as { coords: string } | undefined;
  let value: { cum: number[]; path: GeoPoint[] } | null = null;
  if (row) {
    const coords = JSON.parse(row.coords) as number[];
    const path: GeoPoint[] = [];
    for (let index = 0; index + 1 < coords.length; index += 2)
      path.push({ latitude: coords[index], longitude: coords[index + 1] });
    if (path.length >= 2) value = { path, cum: pathDistances(path) };
  }
  shapePathCache.set(shapeId, value);
  return value;
}

// Single shape geometry, on demand — indexed lookup, no full table in memory.
export async function getShapeByIdData(shapeId: string): Promise<Response> {
  const row = getDb()
    .prepare(
      "SELECT g.coords AS coords FROM shapes sh JOIN geometries g ON g.idx = sh.geom_idx WHERE sh.shape_id = ?",
    )
    .get(shapeId) as { coords: string } | undefined;
  if (!row) return notFound();
  const coords = wireGeometry(row.coords);
  return gzipResponse(
    await gzip(JSON.stringify({ g: [coords], s: { [shapeId]: 0 } })),
  );
}

// Geometry for a batch of shape_ids as the deduped {g,s} structure. Used to
// resolve headings/bounds for live vehicles running non-main shape variants,
// whose geometry isn't in the main-shapes payload.
export async function getShapesByIdsData(
  shapeIds: string[],
): Promise<Response> {
  if (shapeIds.length === 0) return gzipResponse(await gzip('{"g":[],"s":{}}'));
  const placeholders = shapeIds.map(() => "?").join(",");
  const rows = getDb()
    .prepare(
      `SELECT sh.shape_id AS shape_id, sh.geom_idx AS geom_idx, gm.coords AS coords
       FROM shapes sh JOIN geometries gm ON gm.idx = sh.geom_idx
       WHERE sh.shape_id IN (${placeholders})`,
    )
    .all(...shapeIds) as Array<{
    coords: string;
    geom_idx: number;
    shape_id: string;
  }>;
  const g: number[][] = [];
  const posByGeom = new Map<number, number>();
  const s: Record<string, number> = {};
  for (const r of rows) {
    let pos = posByGeom.get(r.geom_idx);
    if (pos === undefined) {
      pos = g.length;
      g.push(wireGeometry(r.coords));
      posByGeom.set(r.geom_idx, pos);
    }
    s[r.shape_id] = pos;
  }
  return gzipResponse(await gzip(JSON.stringify({ g, s })));
}

// One or more trips by id — returns the same Trip[] shape as the full endpoint.
export async function getFilteredTripData(
  tripIds: string[],
): Promise<Response> {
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
  if (!tripId)
    return new Response("[]", {
      headers: { "Content-Type": "application/json" },
    });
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
  return new Response(JSON.stringify(rows), {
    headers: { "Content-Type": "application/json" },
  });
}

/** The shape a trip runs on, and nothing else. One indexed lookup, for callers that want the GEOMETRY
 *  and not the timetable — getTripSchedule reads every stop_time of the trip to answer the same
 *  question, which is not what a per-vehicle per-poll check can afford. Null for a trip we don't hold,
 *  or one filed without a shape. */
export function tripShapeId(tripId: string): string | null {
  const row = getDb()
    .prepare("SELECT shape_id FROM trips WHERE trip_id = ?")
    .get(tripId) as { shape_id: string | null } | undefined;
  return row?.shape_id ?? null;
}

/** A trip's timetable and the shape it runs on — everything needed to work out where a vehicle SHOULD
 *  be, for the modes with no TramTracker (see app/lib/scheduled-position.ts).
 *
 *  One query rather than a stop_times read plus a stops read per stop: the join is what makes this
 *  affordable at ~900 vehicles a cycle, and the result is static for the trip's life so the caller caches
 *  it. Stops with no coordinate are dropped — a leg cannot be placed from a stop that has no place.
 *
 *  Null when the trip is unknown here, which is the normal case for an archived or mis-stamped trip id. */
export function getTripSchedule(tripId: string): {
  routeId: string | null;
  shapeId: string | null;
  stops: {
    arrival_time: string | null;
    departure_time: string | null;
    latitude: number;
    longitude: number;
    stop_id: string;
    stop_sequence: number;
  }[];
} | null {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT st.stop_id, st.stop_sequence, st.arrival_time, st.departure_time,
              s.stop_lat AS latitude, s.stop_lon AS longitude
       FROM stop_times st JOIN stops s ON s.stop_id = st.stop_id
       WHERE st.trip_id = ? ORDER BY st.stop_sequence`,
    )
    .all(tripId) as {
    arrival_time: string | null;
    departure_time: string | null;
    latitude: number | null;
    longitude: number | null;
    stop_id: string;
    stop_sequence: number;
  }[];
  const stops = rows.filter(
    (row): row is typeof row & { latitude: number; longitude: number } =>
      row.latitude != null && row.longitude != null,
  );
  if (stops.length < 2) return null;
  const trip = db
    .prepare("SELECT json FROM trips WHERE trip_id = ?")
    .get(tripId) as { json?: string } | undefined;
  let shapeId: string | null = null;
  let routeId: string | null = null;
  if (trip?.json) {
    try {
      const parsed = JSON.parse(trip.json) as {
        route_id?: string;
        shape_id?: string;
      };
      shapeId = parsed.shape_id ?? null;
      // The route is what lets a caller COLOUR a marker for this trip. A synthesised vehicle carrying
      // only a trip id resolves no route on the client, and the layer draws nothing at all.
      routeId = parsed.route_id ?? null;
    } catch {
      shapeId = null;
    }
  }
  return { routeId, shapeId, stops };
}

// The UNION of stops served by a merged variant's patterns, in physical order — for the stop timeline
// of a merged selection. A single representative trip is wrong: an express skips stops that other
// members of the group stop at, so they'd show greyed. Instead, merge every group pattern's stop
// sequence into one order via a station graph (collapse platforms to parent_station, then topo-sort
// the "immediately-followed-by" edges — the same trick as build-skips), emitting one representative
// actual stop per station. All returned stops are served (no skips to grey), and times are omitted
// (a bare variant has no service date, so the timeline shows none anyway). Shaped as StopTime[] so the
// existing timeline consumes it unchanged.
export function getVariantStops(
  shapeIds: string[],
): { stop_id: string; stop_sequence: number; trip_id: string }[] {
  const db = getDb();
  const metaStmt = db.prepare(
    "SELECT route_id, direction, pattern FROM shapes WHERE shape_id = ?",
  );
  // Distinct patterns across the input shapes = the merged variant's patterns.
  const patterns = new Map<number, { direction: number; routeId: string }>();
  for (const sid of shapeIds) {
    const r = metaStmt.get(sid) as
      | {
          direction: number | null;
          pattern: number | null;
          route_id: string | null;
        }
      | undefined;
    if (
      r &&
      r.pattern != null &&
      r.pattern >= 0 &&
      r.route_id != null &&
      r.direction != null
    )
      patterns.set(r.pattern, { routeId: r.route_id, direction: r.direction });
  }
  if (patterns.size === 0) return [];

  const repTripStmt = db.prepare(
    "SELECT MIN(trip_id) t FROM shapes WHERE route_id=? AND direction=? AND pattern=?",
  );
  const stopsStmt = db.prepare(
    "SELECT stop_id FROM stop_times WHERE trip_id=? ORDER BY stop_sequence",
  );
  const parentStmt = db.prepare(
    "SELECT parent_station FROM stops WHERE stop_id=?",
  );
  const parentCache = new Map<string, string>();
  const norm = (id: string): string => {
    let p = parentCache.get(id);
    if (p === undefined) {
      const r = parentStmt.get(id) as
        { parent_station: string | null } | undefined;
      p = r?.parent_station ?? id;
      parentCache.set(id, p);
    }
    return p;
  };

  const rep = new Map<string, string>(); // station → a representative actual stop_id
  const next = new Map<string, Set<string>>();
  const nodes = new Set<string>();
  const seqs: string[][] = []; // per-pattern station sequences (cycle fallback)
  for (const [pat, ctx] of patterns) {
    const t = (
      repTripStmt.get(ctx.routeId, ctx.direction, pat) as
        { t: string | null } | undefined
    )?.t;
    if (!t) continue;
    const raw = (stopsStmt.all(t) as Array<{ stop_id: string }>).map(
      (r) => r.stop_id,
    );
    const seq: string[] = [];
    let prev: string | null = null;
    for (const actual of raw) {
      const p = norm(actual);
      if (!rep.has(p)) rep.set(p, actual);
      if (p === prev) continue; // collapse consecutive same-station (platforms)
      nodes.add(p);
      if (prev != null)
        (next.get(prev) ?? next.set(prev, new Set()).get(prev)!).add(p);
      prev = p;
      seq.push(p);
    }
    seqs.push(seq);
  }

  // Topological order = the union in physical order (a station waits for every earlier one via
  // in-degree, so an express's shortcut edge can't pull it ahead of the stops it skips). On a cycle
  // (rare loop route) fall back to the longest single pattern so the timeline still renders.
  const indeg = new Map<string, number>([...nodes].map((n) => [n, 0]));
  for (const vs of next.values())
    for (const v of vs) indeg.set(v, (indeg.get(v) ?? 0) + 1);
  const q = [...nodes].filter((n) => indeg.get(n) === 0);
  const order: string[] = [];
  while (q.length) {
    const u = q.shift()!;
    order.push(u);
    for (const v of next.get(u) ?? []) {
      indeg.set(v, indeg.get(v)! - 1);
      if (indeg.get(v) === 0) q.push(v);
    }
  }
  const union =
    order.length === nodes.size
      ? order
      : seqs.reduce((a, b) => (b.length > a.length ? b : a), [] as string[]);

  return union.map((p, i) => ({
    trip_id: "",
    stop_id: rep.get(p)!,
    stop_sequence: i,
  }));
}

// Stations a trip passes WITHOUT stopping (express/limited runs), from the precomputed `skips` table
// (scripts/build-skips.ts). Returns skipped stations grouped by where they fall in the served
// sequence — `afterStopSequence` is the served stop they come after — with names/coords ready to
// render, so the timeline can interleave "does not stop here" rows. Empty for all-stops trips.
export function getSkipsData(request: Request): Response {
  const json = (v: unknown) =>
    new Response(JSON.stringify(v), {
      headers: { "Content-Type": "application/json" },
    });
  const tripId = new URL(request.url).searchParams.get("trip_id");
  if (!tripId) return json([]);
  const db = getDb();
  const trip = db
    .prepare("SELECT route_id, direction_id FROM trips WHERE trip_id = ?")
    .get(tripId) as
    { direction_id: number | null; route_id: string } | undefined;
  if (!trip || trip.direction_id == null) return json([]);

  const served = db
    .prepare(
      "SELECT stop_id, stop_sequence FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence",
    )
    .all(tripId) as Array<{ stop_id: string; stop_sequence: number }>;
  if (served.length < 2) return json([]);

  const parentStmt = db.prepare(
    "SELECT parent_station FROM stops WHERE stop_id = ?",
  );
  const norm = (id: string): string =>
    (parentStmt.get(id) as { parent_station: string | null } | undefined)
      ?.parent_station ?? id;
  const skipStmt = db.prepare(
    "SELECT skipped FROM skips WHERE route_id = ? AND direction = ? AND from_stop = ? AND to_stop = ?",
  );
  // A skip id is the parent station itself (platforms were collapsed via parent_station when the table
  // was built), so its own record is the accurate station-level source for name/coords/accessibility —
  // no need to pick a representative platform. The raw name (e.g. "… Railway Station (Suburb)") is
  // returned as-is; the client's formatStopName normalises it like every other stop name.
  const stationStmt = db.prepare(
    "SELECT stop_name, stop_lat, stop_lon, json FROM stops WHERE stop_id = ?",
  );

  const out: Array<{
    afterStopSequence: number;
    stops: Array<{
      stop_id: string;
      stop_lat: number | null;
      stop_lon: number | null;
      stop_name: string;
      wheelchair_boarding: number | null;
    }>;
  }> = [];
  for (let i = 0; i < served.length - 1; i++) {
    const u = norm(served[i].stop_id);
    const v = norm(served[i + 1].stop_id);
    if (u === v) continue;
    const row = skipStmt.get(trip.route_id, trip.direction_id, u, v) as
      { skipped: string } | undefined;
    if (!row) continue;
    const stops = (JSON.parse(row.skipped) as string[]).map((id) => {
      const s = stationStmt.get(id) as
        | {
            json: string | null;
            stop_lat: number | null;
            stop_lon: number | null;
            stop_name: string | null;
          }
        | undefined;
      let wheelchair: number | null = null;
      try {
        wheelchair = s?.json
          ? ((JSON.parse(s.json) as { wheelchair_boarding?: number })
              .wheelchair_boarding ?? null)
          : null;
      } catch {
        wheelchair = null;
      }
      return {
        stop_id: id,
        stop_name: s?.stop_name ?? id,
        stop_lat: s?.stop_lat ?? null,
        stop_lon: s?.stop_lon ?? null,
        wheelchair_boarding: wheelchair,
      };
    });
    if (stops.length)
      out.push({ afterStopSequence: served[i].stop_sequence, stops });
  }
  return json(out);
}

// ─── Next departures at a stop (schedule) ───────────────────────────────────────
// GTFS "service day" arithmetic for a TramTracker-style board: list the next
// departures at a stop from the static timetable. Two things make this fiddly —
// (1) whether a service_id runs on a given date (calendar weekday mask + validity
// window, overridden by calendar_dates exceptions), and (2) GTFS times can exceed
// 24:00, meaning an after-midnight trip belongs to the *previous* service date. We
// therefore consider today's services plus yesterday's ≥24:00 tail.

const MELB_TZ = "Australia/Melbourne";
const DAY_SECS = 86_400;
const WEEKDAY_COL = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

type MelbParts = {
  dateStr: string;
  sec: number;
  weekday: (typeof WEEKDAY_COL)[number];
};

// Both formatters are built ONCE. `new Intl.DateTimeFormat` is the expensive part of reading a
// Melbourne wall clock — measured at 29µs per construction against 3µs for a call on a shared instance,
// a 10x difference — and these two are asked for the time thousands of times per tram sweep. Constructing
// them per call cost 2.7s of a 19s sweep, doing nothing but rebuilding the same two objects.
//
// Shared safely: a DateTimeFormat is immutable and holds no per-call state, and there is one locale/zone
// pair here, not a user-selected one.
const MELB_PARTS_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: MELB_TZ,
  hour12: false,
  weekday: "short",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const MELB_OFFSET_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: MELB_TZ,
  hour12: false,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

// Melbourne wall-clock parts for an instant: YYYYMMDD, seconds-since-midnight, and
// the calendar weekday column name.
function melbParts(d: Date): MelbParts {
  const p = Object.fromEntries(
    MELB_PARTS_FORMAT.formatToParts(d).map((x) => [x.type, x.value]),
  );
  const hour = p.hour === "24" ? 0 : Number(p.hour);
  const wd =
    { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[
      p.weekday as string
    ] ?? 0;
  return {
    dateStr: `${p.year}${p.month}${p.day}`,
    sec: hour * 3600 + Number(p.minute) * 60 + Number(p.second),
    weekday: WEEKDAY_COL[wd],
  };
}

// Melbourne minutes-ahead-of-UTC at an instant (for local → UTC without a lib).
function melbOffsetMin(d: Date): number {
  const p = Object.fromEntries(
    MELB_OFFSET_FORMAT.formatToParts(d).map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(
    +p.year,
    +p.month - 1,
    +p.day,
    p.hour === "24" ? 0 : +p.hour,
    +p.minute,
    +p.second,
  );
  return (asUtc - d.getTime()) / 60_000;
}

// (service date YYYYMMDD, seconds-since-service-midnight, possibly ≥86400) → UTC ISO.
function melbServiceTimeToUtc(dateStr: string, sec: number): string {
  const y = +dateStr.slice(0, 4);
  const mo = +dateStr.slice(4, 6);
  const d = +dateStr.slice(6, 8);
  const guess = Date.UTC(y, mo - 1, d, 0, 0, sec); // Date.UTC normalises seconds ≥ 86400 into later days
  const off = melbOffsetMin(new Date(guess));
  return new Date(guess - off * 60_000).toISOString();
}

// "HH:MM:SS" (HH may be ≥ 24) → seconds since service midnight, or null.
function gtfsTimeToSec(t: string | null | undefined): number | null {
  if (!t) return null;
  const m = /^(\d+):(\d{2}):(\d{2})$/.exec(t.trim());
  if (!m) return null;
  return +m[1] * 3600 + +m[2] * 60 + +m[3];
}

// service_ids active on a given date, keyed `feed|service_id` (service_ids repeat
// across feeds, so the feed disambiguates — matching trips.feed). Calendar weekday
// + validity window, then calendar_dates: type 1 adds, type 2 removes.
//
// Memoised per service day. The two queries below are cheap individually, but every `serviceCallsAt`
// cache miss asks for two days' worth and a tram sweep misses on hundreds of route/stop pairs — measured
// at 4.8s of a 19s sweep, re-deriving a set that only changes at midnight.
//
// The returned Set is SHARED, so treat it as read-only: mutating it corrupts the memo for the rest of
// the day (see activeTodaySet, which copies before unioning yesterday's tail in).
function activeServices(dateStr: string, weekday: string): Set<string> {
  const key = `active-services:v1:${dateStr}|${weekday}`;
  const hit = cache.get(key) as Set<string> | null;
  if (hit) return hit;
  const db = getDb();
  const active = new Set<string>();
  for (const r of db
    .prepare(
      `SELECT feed, service_id FROM calendar
       WHERE ${weekday} = 1 AND start_date <= ? AND end_date >= ?`,
    )
    .all(dateStr, dateStr) as Array<{ feed: string; service_id: string }>) {
    active.add(`${r.feed}|${r.service_id}`);
  }
  for (const r of db
    .prepare(
      `SELECT feed, service_id, exception_type FROM calendar_dates WHERE date = ?`,
    )
    .all(dateStr) as Array<{
    exception_type: number;
    feed: string;
    service_id: string;
  }>) {
    const serviceKey = `${r.feed}|${r.service_id}`;
    if (r.exception_type === 1) active.add(serviceKey);
    else if (r.exception_type === 2) active.delete(serviceKey);
  }
  cache.put(key, active, ONE_DAY);
  return active;
}

type StopTimeRow = {
  arr: string | null;
  dep: string | null;
  direction_id: number | null;
  feed: string; // GTFS feed-folder id (disambiguates service_ids across feeds) — NOT a mode Feed
  first_dep: string | null; // the trip's origin (first-stop) departure time — for the "active" flag
  last_arr: string | null; // the trip's terminus (last-stop) arrival time — bounds its running window
  max_seq: number | null; // the trip's final stop_sequence — equal ⇒ terminus (drop-off only)
  route_id: string;
  route_type: number | null;
  seq: number | null; // this call's stop_sequence
  service_id: string | null;
  sh: string | null;
  shape_id: string | null;
  short_name: string | null;
  th: string | null;
  trip_id: string;
};

/**
 * Next scheduled departures at a stop, from the GTFS static timetable, as ISO-UTC
 * `StopDeparture`s (estimated left null — the PTV layer fills it). Considers the
 * current Melbourne service day plus yesterday's after-midnight tail.
 */
/** route_ids that NEVER depart from this stop: every trip of that route calling here TERMINATES here.
 *
 *  A schedule row already knows this per trip (`dropOffOnly`, stop_sequence === the trip's last), but a
 *  TramTracker row has no trip to ask. The board used to assume TramTracker only ever reports boardable
 *  trams — true of its own stop boards, which publish nothing at a terminus — but our boards are now
 *  partly derived from the sweep's captured plans, and a plan runs to the END of the tram's run. That put
 *  arrivals in the Departures list at stop 46874 (Waterfront City/Docklands Dr, TramTracker StopNo 8008),
 *  where all 4801 GTFS calls are trip-terminal and TramTracker itself publishes no board at all.
 *
 *  Per ROUTE, not per stop: a stop can terminate one route and be a through stop for another — Flinders
 *  Street platform 1 ends every Belgrave and Glen Waverley trip that calls there while Hurstbridge and
 *  Mernda trips carry on through it.
 *
 *  Cached for the day: it's a fact about the timetable, not about now. ~25ms for a stop with 4800 calls.
 */
export function dropOffOnlyRoutes(stopId: string): Set<string> {
  const key = `drop-off-only-routes:v1:${melbParts(new Date()).dateStr}:${stopId}`;
  const hit = cache.get(key) as Set<string> | null;
  if (hit) return hit;
  const rows = getDb()
    .prepare(
      `SELECT t.route_id AS route_id,
              SUM(CASE WHEN st.stop_sequence <
                    (SELECT MAX(s2.stop_sequence) FROM stop_times s2 WHERE s2.trip_id = st.trip_id)
                  THEN 1 ELSE 0 END) AS departures
         FROM stop_times st
         JOIN trips t ON t.trip_id = st.trip_id
        WHERE st.stop_id = ?
        GROUP BY t.route_id`,
    )
    .all(stopId) as { departures: number; route_id: string }[];
  const out = new Set(
    rows.filter((row) => !row.departures).map((row) => row.route_id),
  );
  cache.put(key, out, ONE_DAY);
  return out;
}

export function getStopDepartures(
  stopId: string,
  opts: { limit?: number; now?: Date; windowMin?: number } = {},
): import("@/types/departures").StopDeparture[] {
  const now = opts.now ?? new Date();
  const windowSec = (opts.windowMin ?? 120) * 60;
  const limit = opts.limit ?? 10;

  const today = melbParts(now);
  const yesterday = melbParts(new Date(now.getTime() - DAY_SECS * 1000));
  const nowSec = today.sec;

  // The stop's platform (rail platforms are per-stop) — the scheduled platform for every row here; PTV's
  // live platform_number overrides it later. Null for non-platform stops (tram/bus).
  const platform = getStopPlatform(stopId);

  // Every trip that ever calls at this stop (indexed by stop_id) with the trip +
  // route context needed to render and to match against PTV later.
  const rows = getDb()
    .prepare(
      `SELECT st.trip_id AS trip_id, st.departure_time AS dep, st.arrival_time AS arr, st.stop_headsign AS sh,
              st.stop_sequence AS seq,
              (SELECT MAX(s2.stop_sequence) FROM stop_times s2 WHERE s2.trip_id = st.trip_id) AS max_seq,
              (SELECT COALESCE(s3.departure_time, s3.arrival_time) FROM stop_times s3
                 WHERE s3.trip_id = st.trip_id ORDER BY s3.stop_sequence LIMIT 1) AS first_dep,
              (SELECT COALESCE(s4.arrival_time, s4.departure_time) FROM stop_times s4
                 WHERE s4.trip_id = st.trip_id ORDER BY s4.stop_sequence DESC LIMIT 1) AS last_arr,
              t.route_id AS route_id, t.headsign AS th, t.service_id AS service_id, t.feed AS feed,
              t.direction_id AS direction_id, t.shape_id AS shape_id, r.route_type AS route_type, r.short_name AS short_name
       FROM stop_times st
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE st.stop_id = ?`,
    )
    .all(stopId) as StopTimeRow[];

  // Two service-day frames: today (offset 0) and yesterday's ≥24:00 tail (offset a
  // day back, so those trips land in this morning). A trip belongs to exactly one.
  const frames: Array<{
    dateStr: string;
    offsetSec: number;
    services: Set<string>;
  }> = [
    {
      dateStr: today.dateStr,
      services: activeServices(today.dateStr, today.weekday),
      offsetSec: 0,
    },
    {
      dateStr: yesterday.dateStr,
      services: activeServices(yesterday.dateStr, yesterday.weekday),
      offsetSec: DAY_SECS,
    },
  ];

  const out: import("@/types/departures").StopDeparture[] = [];
  for (const row of rows) {
    if (row.service_id == null) continue;
    const key = `${row.feed}|${row.service_id}`;
    const sec = gtfsTimeToSec(row.dep) ?? gtfsTimeToSec(row.arr);
    if (sec == null) continue;
    for (const frame of frames) {
      if (!frame.services.has(key)) continue;
      const localSec = sec - frame.offsetSec; // seconds-since-midnight of *today*
      if (localSec < nowSec || localSec > nowSec + windowSec) continue;
      // The trip's origin (first-stop) departure time. Lets the board tell whether the service is
      // currently running — now within [origin, origin + duration] — which drives the SCHEDULED dot,
      // exactly as the Services board does with a trip's start time (there d.scheduled IS the origin).
      const firstSec = gtfsTimeToSec(row.first_dep);
      const originScheduled =
        firstSec != null
          ? melbServiceTimeToUtc(frame.dateStr, firstSec)
          : undefined;
      const lastSec = gtfsTimeToSec(row.last_arr);
      const endScheduled =
        lastSec != null
          ? melbServiceTimeToUtc(frame.dateStr, lastSec)
          : undefined;
      out.push({
        tripId: row.trip_id,
        routeId: row.route_id,
        routeType: row.route_type ?? -1,
        routeNumber: row.short_name ? String(row.short_name) : "",
        destination: (row.th || row.sh || "").trim(),
        directionId: row.direction_id ?? null,
        shapeId: row.shape_id ?? null,
        scheduled: melbServiceTimeToUtc(frame.dateStr, sec),
        serviceDate: frame.dateStr, // the GTFS day this trip's stop_times anchor to
        estimated: null,
        platform,
        scheduledPlatform: platform, // GTFS scheduled; PTV may override `platform` with a live change
        originScheduled,
        endScheduled,
        // Terminus (last stop of the trip) ⇒ drop-off only → the "Arrivals" board.
        dropOffOnly:
          row.seq != null && row.max_seq != null && row.seq === row.max_seq,
      });
      break; // matched its frame
    }
  }

  out.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  return out.slice(0, limit);
}

export type ShapeTrip = {
  destination: string; // headsign
  directionId: number | null;
  // UTC ISO of the trip's first-stop departure
  end?: string; // UTC ISO of the trip's last-stop arrival — bounds its running window precisely
  /** The stop that time belongs to, so a live estimate for the SAME stop can be shown beside it — which
   *  is what makes a Services row read like a stop-timeline row. Null when the trip has no stop_times. */
  originStopId?: string | null;
  routeId?: string | null;
  /** UTC ISO of the trip's FIRST-stop departure, from the static timetable — `COALESCE(departure_time,
   *  arrival_time)` at the lowest stop_sequence, placed on the service day the trip belongs to. This is
   *  what a Services row shows. GTFS-R has no equivalent: it publishes a start_time (unreliable for trams
   *  here) and per-stop delays, not a scheduled origin. */
  scheduled: string;
  serviceDate: string; // the GTFS service day this trip anchors to (YYYYMMDD)
  // Per-trip shape + route — set for a block (per-vehicle) list, where consecutive trips can run
  // different variants AND different lines; omitted for a shape (per-variant) list.
  shapeId?: string | null;
  tripId: string;
  // A vehicle's current trip that isn't scheduled today (off-schedule / added) — Services shows it
  // UNSCHEDULED, not LIVE. Only set by getBlockTrips' current-trip fallback.
  unscheduled?: boolean;
};

// Today's scheduled trips that run a given shape (variant), from the static timetable — the "trip
// list" for a selected variant. Same service-day handling as getStopDepartures: today's active
// services plus yesterday's after-midnight (≥24:00) tail, ordered by departure. Returns the whole
// day (past + upcoming) — the client greys already-departed rows and scrolls to the next one.
export function getShapeTrips(
  shapeIdOrIds: string | string[],
  opts: { limit?: number; now?: Date } = {},
): ShapeTrip[] {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 200;

  const today = melbParts(now);
  const yesterday = melbParts(new Date(now.getTime() - DAY_SECS * 1000));

  // A "variant" spans several reissued shape_ids — PTV reissues the geometry per service period, and
  // today's service often runs on a different reissue than the representative shape passed in. Expand
  // each input shape to every shape sharing its (route, direction, pattern) — the same grouping the
  // filter uses — so the trips actually running today are included (querying the one shape alone
  // usually returns a future/past service period, which the active-service filter then drops → empty).
  // Multiple inputs arrive when a MERGED variant (express + all-stops + …) is selected — their unioned
  // shapes give one combined services list.
  const inputs = Array.isArray(shapeIdOrIds) ? shapeIdOrIds : [shapeIdOrIds];
  const metaStmt = getDb().prepare(
    "SELECT route_id, direction, pattern FROM shapes WHERE shape_id = ?",
  );
  const familyStmt = getDb().prepare(
    "SELECT shape_id FROM shapes WHERE route_id = ? AND direction = ? AND pattern = ?",
  );
  const shapeSet = new Set<string>();
  for (const sid of inputs) {
    const meta = metaStmt.get(sid) as
      | {
          direction: number | null;
          pattern: number | null;
          route_id: string | null;
        }
      | undefined;
    if (
      meta &&
      meta.pattern != null &&
      meta.pattern >= 0 &&
      meta.route_id != null &&
      meta.direction != null
    ) {
      for (const r of familyStmt.all(
        meta.route_id,
        meta.direction,
        meta.pattern,
      ) as Array<{ shape_id: string }>)
        shapeSet.add(r.shape_id);
    } else {
      shapeSet.add(sid);
    }
  }
  const shapeIds = [...shapeSet];
  if (shapeIds.length === 0) return [];

  // Every trip on any of the variant's shapes, with its first-stop departure time + service context.
  const rows = getDb()
    .prepare(
      `SELECT t.trip_id AS trip_id, t.headsign AS th, t.direction_id AS direction_id,
              t.service_id AS service_id, t.feed AS feed, t.shape_id AS shape_id,
              (SELECT COALESCE(s.departure_time, s.arrival_time) FROM stop_times s
                 WHERE s.trip_id = t.trip_id ORDER BY s.stop_sequence LIMIT 1) AS dep,
              (SELECT s3.stop_id FROM stop_times s3
                 WHERE s3.trip_id = t.trip_id ORDER BY s3.stop_sequence LIMIT 1) AS origin,
              (SELECT COALESCE(s2.arrival_time, s2.departure_time) FROM stop_times s2
                 WHERE s2.trip_id = t.trip_id ORDER BY s2.stop_sequence DESC LIMIT 1) AS arr
       FROM trips t WHERE t.shape_id IN (${shapeIds.map(() => "?").join(",")})`,
    )
    .all(...shapeIds) as Array<{
    arr: string | null;
    dep: string | null;
    direction_id: number | null;
    feed: string;
    origin: string | null;
    service_id: string | null;
    shape_id: string | null;
    th: string | null;
    trip_id: string;
  }>;

  const frames: Array<{
    dateStr: string;
    offsetSec: number;
    services: Set<string>;
  }> = [
    {
      dateStr: today.dateStr,
      services: activeServices(today.dateStr, today.weekday),
      offsetSec: 0,
    },
    {
      dateStr: yesterday.dateStr,
      services: activeServices(yesterday.dateStr, yesterday.weekday),
      offsetSec: DAY_SECS,
    },
  ];

  const out: ShapeTrip[] = [];
  for (const row of rows) {
    if (row.service_id == null) continue;
    const key = `${row.feed}|${row.service_id}`;
    const sec = gtfsTimeToSec(row.dep);
    if (sec == null) continue;
    const endSec = gtfsTimeToSec(row.arr);
    for (const frame of frames) {
      if (!frame.services.has(key)) continue;
      // Keep the whole service day (past + upcoming): localSec ≥ 0 means it belongs to today (for the
      // yesterday frame this admits only its ≥24:00 after-midnight tail). The client greys past rows
      // and scrolls to the next one.
      if (sec - frame.offsetSec < 0) continue;
      out.push({
        tripId: row.trip_id,
        destination: (row.th ?? "").trim(),
        directionId: row.direction_id ?? null,
        scheduled: melbServiceTimeToUtc(frame.dateStr, sec),
        originStopId: row.origin,
        end:
          endSec != null
            ? melbServiceTimeToUtc(frame.dateStr, endSec)
            : undefined,
        serviceDate: frame.dateStr,
        // Each trip's OWN shape, so the Services list shows the per-trip variant icon (e.g. 82 vs 82a)
        // instead of the selected variant's icon for every row.
        shapeId: row.shape_id,
      });
      break;
    }
  }
  out.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  return out.slice(0, limit);
}

// Just the TRIP IDS in the same block as `tripId` — one train's chain of consecutive services, with no
// service-day filtering and none of the per-trip subqueries getBlockTrips below needs for the panel. The
// caller is asking a membership question: which trips can no OTHER vehicle be running, because this one
// is booked to run them. Empty when the trip carries no block (trams, buses, live-only trip ids).
export function getBlockTripIds(tripId: string): string[] {
  const rows = getDb()
    .prepare(
      `SELECT t2.trip_id AS trip_id
         FROM trips t1 JOIN trips t2 ON t2.block_id = t1.block_id
        WHERE t1.trip_id = ? AND t1.block_id IS NOT NULL`,
    )
    .all(tripId) as Array<{ trip_id: string }>;
  return rows.map((row) => row.trip_id);
}

// The trips one vehicle runs across the day: the GTFS block (block_id) that `tripId` belongs to. block_id
// chains a single train's consecutive services, so this is that vehicle's own run chain — NOT the whole
// line. Only metro trains carry a block_id (it's null everywhere else), so a non-train trip returns [].
// Same service-day handling and ShapeTrip shape as getShapeTrips: today's active services plus
// yesterday's after-midnight tail, whole day (client greys past rows and scrolls to the next).
export function getBlockTrips(
  tripId: string,
  opts: { limit?: number; now?: Date } = {},
): ShapeTrip[] {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 200;

  const trip = getDb()
    .prepare("SELECT block_id AS block_id FROM trips WHERE trip_id = ?")
    .get(tripId) as { block_id: string | null } | undefined;
  const blockId = trip?.block_id;

  const today = melbParts(now);
  const yesterday = melbParts(new Date(now.getTime() - DAY_SECS * 1000));

  // Every trip in the block, with its first-stop departure + last-stop arrival + service context. Empty
  // when the trip has no block (trams/buses, or a live/added trip absent from the static feed) — the
  // current-trip fallback below then supplies the one service the vehicle is actually running.
  const rows = (
    blockId
      ? getDb()
          .prepare(
            `SELECT t.trip_id AS trip_id, t.headsign AS th, t.direction_id AS direction_id,
              t.service_id AS service_id, t.feed AS feed, t.shape_id AS shape_id,
              t.route_id AS route_id,
              (SELECT COALESCE(s.departure_time, s.arrival_time) FROM stop_times s
                 WHERE s.trip_id = t.trip_id ORDER BY s.stop_sequence LIMIT 1) AS dep,
              (SELECT s3.stop_id FROM stop_times s3
                 WHERE s3.trip_id = t.trip_id ORDER BY s3.stop_sequence LIMIT 1) AS origin,
              (SELECT COALESCE(s2.arrival_time, s2.departure_time) FROM stop_times s2
                 WHERE s2.trip_id = t.trip_id ORDER BY s2.stop_sequence DESC LIMIT 1) AS arr
       FROM trips t WHERE t.block_id = ?`,
          )
          .all(blockId)
      : []
  ) as Array<{
    arr: string | null;
    dep: string | null;
    direction_id: number | null;
    feed: string;
    origin: string | null;
    route_id: string | null;
    service_id: string | null;
    shape_id: string | null;
    th: string | null;
    trip_id: string;
  }>;

  const frames: Array<{
    dateStr: string;
    offsetSec: number;
    services: Set<string>;
  }> = [
    {
      dateStr: today.dateStr,
      services: activeServices(today.dateStr, today.weekday),
      offsetSec: 0,
    },
    {
      dateStr: yesterday.dateStr,
      services: activeServices(yesterday.dateStr, yesterday.weekday),
      offsetSec: DAY_SECS,
    },
  ];

  const out: ShapeTrip[] = [];
  for (const row of rows) {
    if (row.service_id == null) continue;
    const key = `${row.feed}|${row.service_id}`;
    const sec = gtfsTimeToSec(row.dep);
    if (sec == null) continue;
    const endSec = gtfsTimeToSec(row.arr);
    for (const frame of frames) {
      if (!frame.services.has(key)) continue;
      if (sec - frame.offsetSec < 0) continue;
      out.push({
        tripId: row.trip_id,
        destination: (row.th ?? "").trim(),
        directionId: row.direction_id ?? null,
        scheduled: melbServiceTimeToUtc(frame.dateStr, sec),
        originStopId: row.origin,
        end:
          endSec != null
            ? melbServiceTimeToUtc(frame.dateStr, endSec)
            : undefined,
        serviceDate: frame.dateStr,
        shapeId: row.shape_id,
        routeId: row.route_id,
      });
      break;
    }
  }

  // The vehicle's CURRENT trip, surfaced even when the block chain doesn't cover it: an unscheduled /
  // added run (its service isn't active today, so the frame filter above dropped it), or a mode with no
  // block at all (trams/buses). Skipped when the block already produced it (a normal scheduled train) to
  // avoid a dupe.
  //
  // Anchored to whichever SERVICE DAY actually contains the run, not to "today". The vehicle is running
  // it now, but after midnight "now" is already the next date while the run began on the previous
  // service day — so stamping it with today's date threw it a full day forward. At 00:09 tram 6016's
  // current 23:43 run came back as 2026-09-03T13:43Z, 23½ hours in the FUTURE, which sorted it below its
  // own 00:35 next run in the Services list. The block path above already picks its frame this way.
  if (!out.some((t) => t.tripId === tripId)) {
    const cur = getDb()
      .prepare(
        `SELECT t.trip_id AS trip_id, t.headsign AS th, t.direction_id AS direction_id,
                t.shape_id AS shape_id, t.route_id AS route_id,
                t.service_id AS service_id, t.feed AS feed,
                (SELECT COALESCE(s.departure_time, s.arrival_time) FROM stop_times s
                   WHERE s.trip_id = t.trip_id ORDER BY s.stop_sequence LIMIT 1) AS dep,
                (SELECT s3.stop_id FROM stop_times s3
                   WHERE s3.trip_id = t.trip_id ORDER BY s3.stop_sequence LIMIT 1) AS origin,
                (SELECT COALESCE(s2.arrival_time, s2.departure_time) FROM stop_times s2
                   WHERE s2.trip_id = t.trip_id ORDER BY s2.stop_sequence DESC LIMIT 1) AS arr
         FROM trips t WHERE t.trip_id = ?`,
      )
      .get(tripId) as
      | {
          arr: string | null;
          dep: string | null;
          direction_id: number | null;
          feed: string;
          origin: string | null;
          route_id: string | null;
          service_id: string | null;
          shape_id: string | null;
          th: string | null;
          trip_id: string;
        }
      | undefined;
    const sec = cur ? gtfsTimeToSec(cur.dep) : null;
    if (cur && sec != null) {
      const endSec = gtfsTimeToSec(cur.arr);
      // Off-schedule iff the trip's service isn't active in either frame (today / yesterday's tail). A
      // scheduled run with no metro block (V/Line, trams) is still LIVE — only a genuinely unscheduled
      // trip reads UNSCHEDULED, matching the filter's variant dot.
      const scheduled =
        cur.service_id != null &&
        frames.some((f) => f.services.has(`${cur.feed}|${cur.service_id}`));
      // Which frame to time it against: the one whose window contains now, else the nearest start. A
      // frame's `offsetSec` is how far back its service day began, so subtracting it from the clock puts
      // "now" on that day's own timeline.
      const nowSec = today.sec;
      const frame =
        frames.find((f) => {
          const start = sec - f.offsetSec;
          const end = (endSec ?? sec) - f.offsetSec;
          return nowSec >= start && nowSec <= end;
        }) ??
        frames.reduce((best, f) =>
          Math.abs(nowSec - (sec - f.offsetSec)) <
          Math.abs(nowSec - (sec - best.offsetSec))
            ? f
            : best,
        );
      out.push({
        tripId: cur.trip_id,
        destination: (cur.th ?? "").trim(),
        directionId: cur.direction_id ?? null,
        scheduled: melbServiceTimeToUtc(frame.dateStr, sec),
        originStopId: cur.origin,
        end:
          endSec != null
            ? melbServiceTimeToUtc(frame.dateStr, endSec)
            : undefined,
        serviceDate: frame.dateStr,
        shapeId: cur.shape_id,
        routeId: cur.route_id,
        unscheduled: !scheduled,
      });
    }
  }

  out.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  return out.slice(0, limit);
}

// The real GTFS origin (first-stop time on today's service day) for a batch of trip_ids, plus route/shape
// context and whether the trip is actually scheduled today. Used to place a live vehicle running an
// off-schedule trip into the Services list at its true origin — the realtime feed's start_time is
// unreliable (PTV mangles it for trams), whereas the static first-stop time is authoritative. Timed to
// today regardless of the calendar (the vehicle is running it now); unscheduled iff its service isn't
// active in either frame — matching getBlockTrips' current-trip fallback.
/** A trip's first scheduled departure, as seconds into its own service day — so a late-night trip reads
 *  25:44:00 rather than 01:44:00, which is what it is. Cached: the sweep asks about the same trips every
 *  cycle, and stop_times does not change under it. */
const firstDepartureCache = new Map<string, number | null>();
function firstDepartureSec(tripId: string): number | null {
  const hit = firstDepartureCache.get(tripId);
  if (hit !== undefined) return hit;
  const row = getDb()
    .prepare(
      `SELECT COALESCE(departure_time, arrival_time) AS t FROM stop_times
        WHERE trip_id = ? ORDER BY stop_sequence LIMIT 1`,
    )
    .get(tripId) as { t: string | null } | undefined;
  const value = gtfsTimeToSec(row?.t ?? null);
  if (firstDepartureCache.size > 50_000) firstDepartureCache.clear();
  firstDepartureCache.set(tripId, value ?? null);
  return value ?? null;
}

/**
 * Whether this trip has yet to DEPART, by more than `slackMs`, at the instant `at`.
 *
 * Compared on the local clock modulo the day rather than by resolving the trip to a service date. The
 * service-day version of this question is the harder one and it is not the one being asked: a trip
 * stated 25:44:00 belongs to yesterday's service day and departs at 01:44 tonight, and a caller asking
 * "has this started?" at 01:34 wants "no, in ten minutes" — not a date. Placing it instead would need
 * the trip's own active service frame, and getting that wrong reads a late-night trip as a whole day
 * away, which is how a first cut of this dropped 51 of 63 trams' trips instead of 4.
 *
 * False when the trip has no stop_times to date it by, so a caller's default is to keep what it has.
 */
export function tripStartsAfter(
  tripId: string,
  at: number,
  slackMs: number,
): boolean {
  const first = firstDepartureSec(tripId);
  if (first == null) return false;
  const parts = melbParts(new Date(at));
  const nowSec = parts.sec;
  // Both onto one 24-hour clock, and the difference taken the short way round: a trip 23 hours "ahead"
  // is one that departed an hour ago, which is the reading that matters here.
  const delta =
    ((((first % DAY_SECS) - nowSec + DAY_SECS / 2 + DAY_SECS) % DAY_SECS) -
      DAY_SECS / 2) *
    1000;
  return delta > slackMs;
}

export function getTripOrigins(
  tripIds: string[],
  opts: { now?: Date } = {},
): ShapeTrip[] {
  if (tripIds.length === 0) return [];
  const now = opts.now ?? new Date();
  const today = melbParts(now);
  const yesterday = melbParts(new Date(now.getTime() - DAY_SECS * 1000));
  // Two service-day frames: today (any time), and yesterday's after-midnight tail only (first-stop sec ≥
  // 24:00). Gating the yesterday frame by time is what stops a Saturday daytime service being counted as
  // "scheduled today" just because Saturday is the previous service day (see matchVariantByTramRun).
  const frames = [
    { services: activeServices(today.dateStr, today.weekday), offsetSec: 0 },
    {
      services: activeServices(yesterday.dateStr, yesterday.weekday),
      offsetSec: DAY_SECS,
    },
  ];
  const placeholders = tripIds.map(() => "?").join(",");
  const rows = getDb()
    .prepare(
      `SELECT t.trip_id AS trip_id, t.headsign AS th, t.direction_id AS direction_id,
              t.shape_id AS shape_id, t.route_id AS route_id,
              t.service_id AS service_id, t.feed AS feed,
              (SELECT COALESCE(s.departure_time, s.arrival_time) FROM stop_times s
                 WHERE s.trip_id = t.trip_id ORDER BY s.stop_sequence LIMIT 1) AS dep,
              (SELECT s3.stop_id FROM stop_times s3
                 WHERE s3.trip_id = t.trip_id ORDER BY s3.stop_sequence LIMIT 1) AS origin,
              (SELECT COALESCE(s2.arrival_time, s2.departure_time) FROM stop_times s2
                 WHERE s2.trip_id = t.trip_id ORDER BY s2.stop_sequence DESC LIMIT 1) AS arr
       FROM trips t WHERE t.trip_id IN (${placeholders})`,
    )
    .all(...tripIds) as Array<{
    arr: string | null;
    dep: string | null;
    direction_id: number | null;
    feed: string;
    origin: string | null;
    route_id: string | null;
    service_id: string | null;
    shape_id: string | null;
    th: string | null;
    trip_id: string;
  }>;

  const out: ShapeTrip[] = [];
  for (const row of rows) {
    const sec = gtfsTimeToSec(row.dep);
    if (sec == null) continue;
    const endSec = gtfsTimeToSec(row.arr);
    const scheduled =
      row.service_id != null &&
      frames.some(
        (f) =>
          f.services.has(`${row.feed}|${row.service_id}`) &&
          sec - f.offsetSec >= 0,
      );
    out.push({
      tripId: row.trip_id,
      destination: (row.th ?? "").trim(),
      directionId: row.direction_id ?? null,
      scheduled: melbServiceTimeToUtc(today.dateStr, sec),
      end:
        endSec != null
          ? melbServiceTimeToUtc(today.dateStr, endSec)
          : undefined,
      serviceDate: today.dateStr,
      shapeId: row.shape_id,
      routeId: row.route_id,
      unscheduled: !scheduled,
    });
  }
  return out;
}

// The trailing run number of a PTV trip_id ("01-TRN--4-T2-8455" → "8455"). PTV reissues the same run
// under different pattern segments ("-4-" expired vs "-9-" active), keeping this number — so it's a
// strong tie-breaker between candidates that otherwise match.
//
// A newer id shape appends the service DATE ("vic:02HBE:_:H:vpt._Hurstbridge_7755_20260829"), and the
// bare trailing-digits read would return "20260829" — the date, not the run — so strip that suffix first.
// Getting this wrong doesn't just miss a match, it invents one: every trip on a given day shares the same
// date, so the "run number" tie-break would treat them all as the same run.
const tripRunNumber = (tripId: string): string | null =>
  tripId.replace(/_\d{8}$/, "").match(/(\d+)$/)?.[1] ?? null;

// PTV's newer realtime trip_id WRAPS the static one and appends the service date:
//   "vic:60409:_:R:aus._409_60-409--1-Sat11-2579_20260829"  →  "60-409--1-Sat11-2579"
// Strip the trailing _<YYYYMMDD>, then take the segment after the last "_". This is not a heuristic — it's
// the static id the feed is handing us — so it's only accepted when it names a trip we actually have.
// Rail uses the same wrapper but puts only a RUN number there ("…_Hurstbridge_7755_20260829"), which is
// no trip_id; that case falls through to the run-number matching in resolveTripId.
function embeddedTripId(tripId: string): string | null {
  const withoutDate = tripId.replace(/_\d{8}$/, "");
  if (withoutDate === tripId) return null; // no date suffix → nothing wrapped
  const cut = withoutDate.lastIndexOf("_");
  if (cut < 0) return null;
  const inner = withoutDate.slice(cut + 1);
  return inner && tripExists(inner) ? inner : null;
}

// Re-match a mislabelled vehicle trip to the real one it's running. PTV's V/Line realtime sometimes
// stamps a vehicle with a trip_id whose static service has EXPIRED (so its schedule/stops are stale and
// wrong), while the vehicle actually runs the equivalent active service — identifiable by the live
// start_time. Returns a better trip_id when, and only when, exactly one active-today trip matches; else
// returns `tripId` unchanged (never guesses). Only meaningful for an unscheduled trip — a trip that IS
// scheduled today is returned as-is.
//
// Match (all required): same route_id (+ feed) · first-stop departure == realtime start_time · service
// active on start_date. Then, if >1 survive: prefer the reported direction_id, then the same run number.
export function resolveTripId(
  tripId: string,
  opts: {
    directionId?: number | null;
    routeId?: string | null;
    startDate?: string | null;
    startTime?: string | null;
  },
): string {
  const { routeId, startTime, startDate, directionId } = opts;
  // Before anything else: the id may simply CONTAIN the static one (see embeddedTripId). That's an exact
  // answer, so it doesn't need — and mustn't wait for — the route/time checks below. It has to come first
  // in particular because buses send routeId: "", which trips the guard on the next line.
  const embedded = embeddedTripId(tripId);
  if (embedded) return embedded;
  if (!routeId || !startTime || !startDate) return tripId;
  const db = getDb();

  const y = +startDate.slice(0, 4);
  const mo = +startDate.slice(4, 6);
  const d = +startDate.slice(6, 8);
  if (!y || !mo || !d) return tripId;
  const weekday = WEEKDAY_COL[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
  const active = activeServices(startDate, weekday);

  // If the given trip is genuinely scheduled today, keep it — this is the 99% path, untouched.
  const orig = db
    .prepare("SELECT feed, service_id FROM trips WHERE trip_id = ?")
    .get(tripId) as { feed: string; service_id: string | null } | undefined;
  if (orig?.service_id && active.has(`${orig.feed}|${orig.service_id}`))
    return tripId;

  // The feed's routeId is a real route_id for trains/trams, but buses send the bare route SHORT NAME
  // (e.g. "456"), which is no route_id — expand it to the matching route_id(s), then disambiguate by the
  // trip_id's leading "<feed>-<number>" prefix (e.g. "36-456" picks 36-456-aus-1 over 53-456-aus-1).
  let routeIds: string[];
  if (db.prepare("SELECT 1 FROM routes WHERE route_id = ?").get(routeId)) {
    routeIds = [routeId];
  } else {
    routeIds = (
      db
        .prepare("SELECT route_id FROM routes WHERE short_name = ?")
        .all(routeId) as Array<{ route_id: string }>
    ).map((r) => r.route_id);
    const prefix = tripId.match(/^(\d+-[^-]+)/)?.[1];
    if (prefix) {
      const byPrefix = routeIds.filter((r) => r.startsWith(prefix));
      if (byPrefix.length) routeIds = byPrefix;
    }
    if (routeIds.length === 0) return tripId;
  }

  // Candidate active-today trips on the resolved route(s) (+ feed, when we know it).
  const feed = orig?.feed;
  const placeholders = routeIds.map(() => "?").join(",");
  const trips = (
    feed
      ? db
          .prepare(
            `SELECT trip_id, feed, service_id, direction_id FROM trips WHERE route_id IN (${placeholders}) AND feed = ?`,
          )
          .all(...routeIds, feed)
      : db
          .prepare(
            `SELECT trip_id, feed, service_id, direction_id FROM trips WHERE route_id IN (${placeholders})`,
          )
          .all(...routeIds)
  ) as Array<{
    direction_id: number | null;
    feed: string;
    service_id: string | null;
    trip_id: string;
  }>;
  const firstDep = db.prepare(
    "SELECT COALESCE(departure_time, arrival_time) AS dep FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence LIMIT 1",
  );
  let cands = trips.filter(
    (t) =>
      t.trip_id !== tripId &&
      t.service_id != null &&
      active.has(`${t.feed}|${t.service_id}`) &&
      (firstDep.get(t.trip_id) as { dep: string | null } | undefined)?.dep ===
        startTime,
  );
  // FALLBACK — nothing matched on time + active service. That's the stale-static-feed case: the vehicle is
  // running a service whose static calendar has already expired (so it isn't "active today"), and whose
  // scheduled departure has since been retimed (so the start_time test fails too). The run number survives
  // both — PTV keeps it across reissues — so match on that alone, scoped to the same route. Accept ONLY a
  // unique hit: several patterns can share a run number, and a wrong trip means wrong stops and shape,
  // which is worse than the empty panel this replaces.
  if (cands.length === 0) {
    const run = tripRunNumber(tripId);
    if (!run) return tripId;
    const byRun = trips.filter(
      (t) => t.trip_id !== tripId && tripRunNumber(t.trip_id) === run,
    );
    return byRun.length === 1 ? byRun[0].trip_id : tripId;
  }

  // Tie-break: reported direction (only if it doesn't eliminate everything), then the run number.
  if (directionId != null && cands.some((t) => t.direction_id === directionId))
    cands = cands.filter((t) => t.direction_id === directionId);
  if (cands.length > 1) {
    const run = tripRunNumber(tripId);
    const byRun = run
      ? cands.filter((t) => tripRunNumber(t.trip_id) === run)
      : [];
    if (byRun.length >= 1) cands = byRun;
  }

  // Accept only a unique match; otherwise leave PTV's trip_id in place.
  return cands.length === 1 ? cands[0].trip_id : tripId;
}

// ─── Match a tram to its scheduled variant from its TramTracker run ──────────────
// PTV can stamp a tram with a trip_id absent from the static feed (see resolveTripId), and for trams
// its realtime start_time is often off, so time-matching fails. But TramTracker gives the tram's ACTUAL
// remaining stops (as GTFS stop_ids). The unique active-today variant on the same route+direction whose
// stop sequence contains those stops (ending at the same terminus) IS the tram's scheduled variant.
type TramVariant = {
  direction: number;
  isMain: boolean;
  pattern: number;
  shapeId: string;
  stops: string[]; // ordered GTFS stop_ids
  tripId: string; // a representative active trip of the variant (drives the timeline)
  trips: number; // active-today trip count — the tie-break when no hit is is_main (weekends)
};

// Services running on a given day — its own service day plus the previous one's after-midnight tail.
// Cached per date. `at` is the instant being asked about; a replay passes the archived one, and without
// it every variant index built for a past moment described today's timetable instead.
function activeTodaySet(at?: number): Set<string> {
  const anchor = at == null ? new Date() : new Date(at);
  const today = melbParts(anchor);
  const key = `active-set:${today.dateStr}`;
  const hit = cache.get(key) as Set<string> | null;
  if (hit) return hit;
  const yesterday = melbParts(new Date(anchor.getTime() - DAY_SECS * 1000));
  // Copied, not mutated: activeServices now hands back a memoised Set shared with every other caller.
  const s = new Set(activeServices(today.dateStr, today.weekday));
  for (const k of activeServices(yesterday.dateStr, yesterday.weekday))
    s.add(k);
  cache.put(key, s, ONE_DAY);
  return s;
}

// route_id → its active-today tram variants (one per stop-pattern, so PTV's shape reissues collapse).
// Cached per Melbourne date (rebuilt daily; a mid-day run reuses it).
// `activeOnly` false builds the same index over the WHOLE catalogue rather than today's services. Needed
// because a tram running an unscheduled short working — an event or defect run — has a stop pattern GTFS
// knows but isn't timetabled today: route 6's short workings to Moreland Rd/Holmes St exist as six
// patterns whose services all expired days ago, so the tram running one matched nothing at all. The
// geometry is still right, which is what the map needs. See matchVariantByTramRun, which prefers a
// scheduled variant and only falls back to this.
//
// `at` is the instant the index describes. The catalogue half doesn't move, but "active today" does, and
// a replay asking about last Friday was being handed this morning's services — so its trams were scored
// against variants that weren't running then and missed ones that were.
function tramVariantIndex(
  activeOnly = true,
  at?: number,
): Map<string, TramVariant[]> {
  const dateStr = melbParts(at == null ? new Date() : new Date(at)).dateStr;
  const key = activeOnly
    ? `tram-variant-index:v3:${dateStr}`
    : `tram-variant-index:all:v1:${dateStr}`;
  const hit = cache.get(key) as Map<string, TramVariant[]> | null;
  if (hit) return hit;
  const db = getDb();
  const active = activeTodaySet(at);
  const idx = new Map<string, TramVariant[]>();
  const byKey = new Map<string, TramVariant>();
  const seqStmt = db.prepare(
    "SELECT stop_id FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence",
  );
  // is_main is a per-SHAPE flag, but PTV reissues one stop-pattern under many shape_ids and flags only the
  // canonical one — so a pattern is "main" when ANY of its shapes is. Aggregate that up front (keyed like
  // vkey) so the lone-is_main tie-break in matchVariantByTramRun sees the pattern's true status, not
  // whichever reissue happened to be iterated first (which left the main route 58 flagged non-main).
  const mainKeys = new Set<string>();
  for (const row of db
    .prepare(
      `SELECT sh.route_id AS rid, sh.direction AS dir, sh.pattern AS pat
       FROM shapes sh JOIN routes r ON r.route_id = sh.route_id
       WHERE r.route_type = 0 AND sh.is_main = 1`,
    )
    .all() as Array<{ dir: number; pat: number; rid: string }>) {
    mainKeys.add(`${row.rid}|${row.dir}|${row.pat}`);
  }
  // ORDER BY is_main DESC so the representative trip/shape for a pattern is its canonical (main) shape when
  // one has an active trip — the geometry the map should draw — rather than an arbitrary reissue.
  for (const row of db
    .prepare(
      `SELECT t.trip_id AS tid, t.shape_id AS sid, t.feed AS feed, t.service_id AS svc,
              sh.direction AS dir, sh.route_id AS rid, sh.pattern AS pat
       FROM trips t JOIN shapes sh ON sh.shape_id = t.shape_id
       JOIN routes r ON r.route_id = sh.route_id
       WHERE r.route_type = 0 AND sh.kind IS NOT NULL
         AND t.shape_id IS NOT NULL AND t.shape_id != ''
       ORDER BY sh.is_main DESC`,
    )
    .iterate()) {
    const r = row as {
      dir: number;
      feed: string;
      pat: number;
      rid: string;
      sid: string;
      svc: string | null;
      tid: string;
    };
    const isActive = r.svc != null && active.has(`${r.feed}|${r.svc}`);
    if (activeOnly && !isActive) continue;
    const vkey = `${r.rid}|${r.dir}|${r.pat}`;
    // One entry per (route,direction,pattern) — collapses reissues; the first row (is_main-ordered) is the
    // representative, and every active trip of the pattern bumps `trips` for the dominant-service tie-break.
    let v = byKey.get(vkey);
    if (!v) {
      const stops = (seqStmt.all(r.tid) as Array<{ stop_id: string }>).map(
        (x) => x.stop_id,
      );
      v = {
        tripId: r.tid,
        shapeId: r.sid,
        pattern: r.pat,
        isMain: mainKeys.has(vkey),
        direction: r.dir,
        stops,
        trips: 0,
      };
      byKey.set(vkey, v);
      if (!idx.has(r.rid)) idx.set(r.rid, []);
      idx.get(r.rid)!.push(v);
    }
    v.trips++;
  }
  cache.put(key, idx, ONE_DAY);
  return idx;
}

// Whether a trip_id exists in the static feed. PTV can stamp a tram with a trip absent from GTFS (see
// matchVariantByTramRun) — the feed rematch uses this to decide when a tram needs the TramTracker match.
export function tripExists(tripId: string): boolean {
  return !!getDb()
    .prepare("SELECT 1 FROM trips WHERE trip_id = ? LIMIT 1")
    .get(tripId);
}

// Whether a route_id is a tram route (route_type 0). Cached — the route set is static per ingest.
let tramRouteSet: Set<string> | null = null;
export function isTramRoute(routeId: string): boolean {
  tramRouteSet ??= new Set(
    (
      getDb()
        .prepare("SELECT route_id FROM routes WHERE route_type = 0")
        .all() as { route_id: string }[]
    ).map((r) => r.route_id),
  );
  return tramRouteSet.has(routeId);
}

// How far from now a scheduled trip may be and still be THIS run.
//
// There was no bound at all: every trip whose service ran in either frame (today, or yesterday for the
// after-midnight tail) became a candidate however far off its time was, and the nearest won — so a tram
// whose real trip was missing got handed whatever else its pattern matched, a day away. Tram 2072 was
// assigned 03-1--7-T5-142611874, a Mon-Thu service that had ENDED the previous day, 28.8 hours out; its
// 16:34 then printed across the panel as that tram's schedule. It is also where the archive's wilder
// delta_ms values come from — a run recorded 747 minutes off its own trip.
//
// The fleet splits cleanly, so the threshold is measured rather than chosen. Over 173 matched trams:
// 137 were within 5 minutes, 12 more within 15, and then NOTHING until 6.9 hours, above which sat 24
// bogus matches (14% of the fleet) running out to 30 hours. Three hours is in that empty gap — an order
// of magnitude beyond any real delay, and well under the nearest wrong answer.
//
// A run with nothing inside the horizon keeps the representative trip below, at an infinite delta: the
// pattern is right and the times are honestly not this run's, which is the truth about it.
const MATCH_HORIZON_MS = 3 * 60 * 60 * 1000;

// Whether `hay` contains every element of `needle`, in order, allowing gaps between them.
//
// A subsequence rather than a contiguous run because TramTracker reports the stops a tram will actually
// SERVE, while a GTFS pattern lists every stop on the line — so a run that skips any of them (an express
// working, or a stop closed for works) is a subsequence of its own pattern and never a contiguous slice
// of it. Requiring contiguity rejected the pattern the tram is plainly running.
//
// Still strict in the direction that matters: every TramTracker stop must appear, in order. The pattern
// may have stops the tram skips; the tram may not have stops the pattern lacks.
//
// `needle` is a list of GROUPS rather than stops. A group holds stops TramTracker predicted for the same
// minute — between those it states no order, so they may appear in `hay` in any order, and the next group
// can't start until the whole group is consumed. Groups of one, which is nearly all of them, behave
// exactly like the plain subsequence test this replaced.
function containsInOrder(hay: string[], needle: string[][]): boolean {
  if (needle.length === 0) return false;
  let next = 0;
  let pending = new Set(needle[0]);
  for (const stop of hay) {
    if (!pending.delete(stop)) continue;
    if (pending.size > 0) continue;
    if (++next === needle.length) return true;
    pending = new Set(needle[next]);
  }
  return false;
}

// Every stop ANY variant of a route+direction serves, today's timetable and the catalogue together.
//
// The question it answers is "could this tram's run call here at all", and it is a TIMETABLE question, not
// a geometric one. Melbourne's turnbacks and terminus loops carry a separate GTFS stop record per
// direction — route 19's Brunswick Rd/Sydney Rd #19 is stop 16728 (TramTracker StopNo 2419, the outbound
// side) and stop 17327 (StopNo 1419, inbound) — and TramTracker publishes a board for each, so both name
// the tram sitting at the turnback. Only one of the two is on the run, and this set is what says which:
// the outbound record is served by no inbound variant.
//
// `direction` null unions both, for a tram whose direction TramTracker doesn't state (the City Circle).
export function tramRouteStops(
  routeId: string,
  direction: number | null,
  at?: number,
): Set<string> {
  const dateStr = melbParts(at == null ? new Date() : new Date(at)).dateStr;
  const key = `tram-route-stops:v1:${dateStr}:${routeId}|${direction ?? "both"}`;
  const hit = cache.get(key) as Set<string> | null;
  if (hit) return hit;
  const out = new Set<string>();
  for (const index of [tramVariantIndex(true, at), tramVariantIndex(false, at)])
    for (const variant of index.get(routeId) ?? [])
      if (direction == null || variant.direction === direction)
        for (const stop of variant.stops) out.add(stop);
  cache.put(key, out, ONE_DAY);
  return out;
}

// Resolve a tram's scheduled variant AND a trip to read times from, from its live TramTracker stops (each
// with a predicted arrival).
//
// The two do not always describe the same pattern. When the variant comes from the catalogue rather than
// today's timetable (see tramVariantIndex), its own trips all belong to expired service days, so the trip
// is instead taken from today's timetable for the same route+direction: the SHAPE is the one the tram is
// driving, the TIMES are ones that exist. Callers use them independently — the map takes the shape, the
// Services board and the timeline take the trip. Returns null when there's no confident match (too
// few stops, none, or several short-workings share the tail near the terminus). Guards: ≥ minStops, the
// tram's last stop must be the variant's terminus, and on multiple matches only a lone `is_main` variant
// is accepted. The trip is chosen by TIME — the variant's active trip whose scheduled arrival at the
// tram's next stop is closest to the tram's prediction there — because a variant has hundreds of trips
// across the day and any other pick would give a schedule for the wrong run (wrong times entirely).
export function matchVariantByTramRun(
  routeId: string | null | undefined,
  up: boolean,
  ttStops: { estimated: string; stopId: string }[],
  minStops = 3,
): { shapeId: string | null; tripId: string } | null {
  const match = matchTramTrip(routeId, up, ttStops, { minStops });
  const best = match?.candidates[0];
  return best ? { tripId: best.tripId, shapeId: match!.shapeId } : null;
}

/** The same match, but with the trip candidates RANKED rather than reduced to the best one.
 *
 *  Ranking matters because trips are assigned per tram independently, and nothing in a per-tram view
 *  stops two trams claiming the same one — measured live, 16 trips were each claimed by two trams, 32 of
 *  204. One tram runs one trip; the duplicate is always wrong for at least one of them. The sweep
 *  resolves that globally (see assignTramTrips), which needs each tram's second choice, not just its
 *  first. */
export function matchTramTrip(
  routeId: string | null | undefined,
  up: boolean,
  ttStops: { estimated: string; stopId: string }[],
  opts: {
    /** The instant to resolve SERVICE DAYS against. Defaults to now; a replay of an archived sweep
     *  passes the snapshot's own instant, without which every candidate is a day or more from the tram's
     *  predictions and falls outside MATCH_HORIZON_MS — measured, a replay four days back matched 0 of
     *  276 trams. See app/api/history-sweep.ts. */
    at?: number;
    minStops?: number;
    /** Every stop ANY tram of this route+direction is currently predicted at — the fleet's own evidence
     *  about which parts of the route are running at all. Used only to rank the line to DRAW (see
     *  `drawn`), never the trip. Omitted where there aren't enough trams out to say. */
    servedNow?: Set<string>;
  } = {},
): {
  candidates: {
    deltaMs: number;
    /** The GTFS service day (YYYYMMDD) this candidate's times anchor to — today's, or yesterday's for
     *  the ≥24:00 tail. The caller needs it to print a timetable: a trip id alone doesn't say WHICH
     *  running of it this is, and a replay of last Friday must not anchor to this morning. Null only for
     *  the representative-trip fallback, whose times aren't this run's anyway. */
    serviceDate: string | null;
    tripId: string;
  }[];
  // How many of the tram's stops the pattern had to contain, i.e. the evidence the match rests on.
  planStops: number;
  /** The winning variant's score, `scoreAhead + scoreBehind`. May be negative: only the ahead half
   *  rejects. Null when no variant was scored at all (nothing contained the tram's stops in order, or
   *  nothing survived). */
  score: number | null;
  /** The winning variant's score over the stops from the tram's next one onward: +1 for each TramTracker
   *  predicts, −1 for each it doesn't. Never negative — that's the rejection rule. */
  scoreAhead: number | null;
  /** The same over the stops behind the tram, from the last prediction TramTracker gave for each. Goes
   *  negative for a run we didn't watch from its start, and only ranks. */
  scoreBehind: number | null;
  /** The variant the tram's own stops scored highest — the shape to DRAW. Null when no variant survived
   *  scoring, i.e. every one of them carries stops AHEAD of the tram that TramTracker says it won't call
   *  at; callers fall back to the GTFS trip's shape and then the route's main pattern. */
  shapeId: string | null;
  // Which index the stop pattern was found in — today's timetable, or the whole catalogue (a variant that
  // exists but isn't scheduled today, whose trips are therefore from an expired service day). Surfaced so
  // the debug panel can say how strong the match behind a tram's trip actually is.
  tier: "today" | "catalogue";
} | null {
  const { minStops = 3, at, servedNow } = opts;
  if (!routeId || ttStops.length < minStops) return null;
  const dir = up ? 1 : 0;

  // Stops no variant of this route+direction serves are DROPPED before anything else looks at them.
  //
  // They exist because Melbourne's turnbacks and terminus loops carry a separate GTFS stop record per
  // direction, metres apart and identically named — route 19's Brunswick Rd/Sydney Rd #19 is stop 16728
  // AND stop 17327, nine metres apart — and each record has its own TramTracker StopNo, so the sweep
  // reads both boards and accumulates a prediction against each id. Only one of the pair is on the
  // pattern the tram is running.
  //
  // The cost was the match itself, not a cosmetic duplicate: containsInOrder requires EVERY group to be
  // consumed, so one stop the variant cannot contain rejects the variant the tram is plainly running.
  // Measured live, 35 trams carried such a stop, 22 of them entirely same-named twins, and 16 had fallen
  // back to the weaker stop+time match because of it. Dropping them loses nothing — a stop no variant
  // serves can never help containment, and the score only ever counts the variant's own stops.
  const servedByRoute = tramRouteStops(routeId, dir, at);
  if (servedByRoute.size > 0) {
    const served = ttStops.filter((stop) => servedByRoute.has(stop.stopId));
    // Only when something survives: a route whose variants we can't see at all (no served set) or a run
    // genuinely off-pattern keeps its original stops, so this can't turn a match into nothing.
    if (served.length >= minStops) ttStops = served;
  }
  const stopIds = ttStops.map((s) => s.stopId);

  // TramTracker predicts to the minute, so consecutive stops sharing a time carry no order at all — and
  // on four pairs network-wide the order it happens to list them in is WRONG, because its stop names are
  // transposed against its own coordinates (StopNo 2071 "St Kilda Town Hall" sits 6 m from GTFS's Chapel
  // St and 128 m from the town hall; 2072 is the mirror of it — affecting routes 3 and 16, with the same
  // defect on 67 and 72). Its StopSequence follows the names, so the predictions come back reversed there
  // and a strict subsequence rejected every pattern the tram was plainly running, leaving those trams with
  // no trip. Matching equal-time stops as an unordered group keeps us strict wherever TramTracker does
  // state an order, and declines to read one where it doesn't.
  // Grouped by the MINUTE they fall in, not by an identical timestamp. The reasoning above is that
  // TramTracker predicts to the minute — but its ISO strings carry seconds, so two stops it placed three
  // seconds apart compared as ordered and one inversion rejected the pattern. Tram 2119 on route 57a was
  // exactly that: pattern 1722 contained all fifteen of its stops, and was thrown out because Flemington
  // Racecourse (13:48:00) and Smithfield Rd (13:48:03) came back the wrong way round. With no pattern and
  // no trip, the panel had no direction to show and the map drew the route's representative line instead.
  //
  // Each group spans at most one quantum from its OWN first stop, so a run of stops a few seconds apart
  // can't chain into one unordered blob — the bound is absolute, not relative to the previous stop.
  const groups: string[][] = [];
  let previousAt = -Infinity;
  for (const stop of ttStops) {
    const at = Date.parse(stop.estimated);
    if (groups.length > 0 && at - previousAt < ETA_QUANTUM_MS)
      groups[groups.length - 1].push(stop.stopId);
    else groups.push([stop.stopId]);
    previousAt = at;
  }
  // The run must END where the variant does. Under a tie that's "somewhere in the final group", since
  // which of those stops comes last is precisely what TramTracker isn't telling us.
  const lastGroup = new Set(groups[groups.length - 1]);

  // The variant whose stop pattern the tram is running: it must contain every TramTracker stop in order
  // AND end where the tram ends, so a short working can't match the full-length pattern it's a subset of.
  // Every variant of this route+direction the tram's stops fit: contained in order, and ending where the
  // tram ends. The two callers differ only in what they do with more than one hit.
  const hitsFor = (index: Map<string, TramVariant[]>): TramVariant[] =>
    (index.get(routeId) ?? [])
      .filter((v) => v.direction === dir)
      .filter(
        (v) =>
          containsInOrder(v.stops, groups) &&
          lastGroup.has(v.stops[v.stops.length - 1]),
      );

  const choose = (index: Map<string, TramVariant[]>): TramVariant | null => {
    const hits = hitsFor(index);
    if (hits.length === 0) return null;
    if (hits.length === 1) return hits[0];
    const mains = hits.filter((h) => h.isMain);
    if (mains.length === 1) return mains[0];
    // No single canonical variant among the hits — is_main marks only the WEEKDAY pattern, so on weekends
    // the running main isn't flagged. Fall back to the dominant service: the hit with by far the most
    // trips (≥2× the runner-up), so genuinely comparable variants still decline.
    const sorted = [...hits].sort((a, b) => b.trips - a.trips);
    return sorted[0].trips >= 2 * (sorted[1]?.trips ?? 0) ? sorted[0] : null;
  };

  // Today's services first — a variant actually running now is the better answer, and its trip carries
  // usable scheduled times. Only when nothing scheduled fits does the whole catalogue get a look, which
  // is what recovers an unscheduled short working (see tramVariantIndex).
  //
  // One exception, and only when the run's start is known: a variant that begins EXACTLY where the tram
  // began beats a scheduled one that merely contains it. Works patterns are why. During the Peel St
  // closure route 58's inbound trams run a pattern GTFS holds only in expired service periods (1823,
  // Flemington Rd/Peel St → Glenferrie Rd), so today's index offers nothing better than a full-length
  // pattern from West Coburg — and drawing that puts the tram over 20 stops of route it isn't running.
  // A catalogue pick keeps the right shape and takes its times from a trip that runs today, which is
  // exactly the trade this needs.
  //
  // The variants are SCORED: +1 for each of the variant's stops TramTracker mentioned, −1 for each it
  // didn't. Containment alone can't separate a truncated working from the full-length pattern that
  // contains it — every stop of the short one is on the long one and both end in the same place — but the
  // penalty can, because the long one carries stops the tram never calls at. Route 58's inbound works
  // pattern scores 30 (30 hit, 0 unmentioned) against 7 for the full route (30 hit, 23 unmentioned).
  //
  // Scored across today AND the catalogue together, since a works pattern often exists only in an expired
  // service period; a catalogue winner keeps its shape and takes its times from a trip running today.
  //
  // The two halves of the run are NOT equally good evidence, so they're scored apart, split at the stop
  // the tram is heading for:
  //
  //  · AHEAD — the stops TramTracker still has predictions for. This is a complete list: the per-tram
  //    endpoint returns every stop left in the run, so a stop the variant has ahead of the tram and
  //    TramTracker doesn't is a stop the tram is NOT going to call at. Being complete, it can disqualify:
  //    a variant scoring below zero ahead carries more unserved stops in front of the tram than served
  //    ones, and cannot be the pattern it's running.
  //  · BEHIND — the stops we watched it pass, kept from the last prediction TramTracker gave for each.
  //    This is only as complete as our own watching, which is why this half only ranks and never
  //    rejects, and why it starts where our watching does: scoring runs from the variant's first stop we
  //    hold anything for, not from its origin. Before that point nobody was listening, so an unmentioned
  //    stop is ignorance rather than a skip, and counting it made longer variants lose by their length
  //    alone (see `watchedFrom`). Tram 6093 during the Peel St works was drawn over 23 stops from West
  //    Coburg it could not have run, and no rule keyed on the stops behind it could tell that from a
  //    genuine short working. `TramSighting.runStartKnown` reports which case a tram is in.
  //
  // The TOTAL is what ranks the survivors, and it is allowed to go negative — for a tram picked up near
  // the end of its run every variant scores badly behind, and the least-bad of them is still the answer.
  // Containment alone can't separate a truncated working from the full-length pattern that contains it —
  // every stop of the short one is on the long one and both end in the same place — but the penalty can,
  // because the long one carries stops the tram never calls at. Route 58's inbound works pattern scores
  // 30 (30 hit, 0 unmentioned) against 7 for the full route (30 hit, 23 unmentioned).
  //
  // Scored across today AND the catalogue together, since a works pattern often exists only in an expired
  // service period; a catalogue winner keeps its shape and takes its times from a trip running today.
  // Split at the instant being ASKED about, not the wall clock. A replay of a past moment has every
  // prediction in the past by definition, so reading the clock here put every stop behind the tram:
  // measured on 11 Sep 20:01, tram 6015 scored 0 ahead and 37 behind, and the ahead half — the only
  // one that can REJECT a variant — was silently switched off for the whole replayed fleet.
  const nowMs = at ?? Date.now();
  const ahead = new Set(
    ttStops
      .filter((stop) => Date.parse(stop.estimated) >= nowMs)
      .map((stop) => stop.stopId),
  );
  const scoreOf = (variant: TramVariant) => {
    const mentioned = new Set(stopIds);
    // Where the tram is on THIS variant: its first stop TramTracker still predicts for. Everything from
    // there on is the ahead half. A variant with none of the tram's remaining stops (or a tram with no
    // remaining stops at all) is scored entirely as behind, and so can't be rejected on nothing.
    let boundary = variant.stops.findIndex((stop) => ahead.has(stop));
    if (boundary < 0) boundary = variant.stops.length;
    // ...and where our own watching starts on it: the first stop we hold anything for. Nothing before
    // that is scored, in either direction — see the BEHIND bullet above.
    //
    // Tram 3008 is the case. It held eight stops, Spencer St to Beacon Cove, which are the last nine of
    // BOTH route 109's 29-stop short working and its 56-stop main pattern, so the two had identical
    // ahead halves; the short one won by 27 points of stops nobody had watched, and took a trip 95
    // minutes from the tram's own prediction with it where the main pattern had one 5.5 minutes away.
    // A works pattern is untouched by this, diverging in the MIDDLE of a run: the full route's extra
    // stops there are interleaved with ones we did watch, and still count against it.
    const watchedFrom = variant.stops.findIndex((stop) => mentioned.has(stop));
    let scoreAhead = 0;
    let scoreBehind = 0;
    // Stops this variant runs BEFORE we started watching that no tram of this route+direction is
    // predicted at — see `drawn` for what they mean and `servedNow` for where they come from.
    let deadHead = 0;
    variant.stops.forEach((stop, index) => {
      const delta = mentioned.has(stop) ? 1 : -1;
      if (index >= boundary) scoreAhead += delta;
      else if (watchedFrom >= 0 && index >= watchedFrom) scoreBehind += delta;
      else if (servedNow && !servedNow.has(stop)) deadHead += 1;
    });
    return {
      deadHead,
      scoreAhead,
      scoreBehind,
      total: scoreAhead + scoreBehind,
    };
  };
  const survivors = [
    ...hitsFor(tramVariantIndex(true, at)).map((v) => ({ v, today: true })),
    ...hitsFor(tramVariantIndex(false, at)).map((v) => ({ v, today: false })),
  ]
    .map((hit) => ({ ...hit, ...scoreOf(hit.v) }))
    .filter((hit) => hit.scoreAhead >= 0);
  const rank = (
    by: (hit: (typeof survivors)[number]) => number,
  ): (typeof survivors)[number] | undefined =>
    [...survivors].sort(
      (a, b) =>
        by(b) - by(a) ||
        Number(b.today) - Number(a.today) ||
        Number(b.v.isMain) - Number(a.v.isMain) ||
        b.v.trips - a.v.trips,
    )[0];
  // The variant whose TRIPS this tram's times come from.
  const scored = rank((hit) => hit.total);
  // ...and the variant to DRAW, which is not always the same one, because the two questions rest on
  // different evidence.
  //
  // A trip is a claim about which SERVICE this is, and there the stops before our first prediction say
  // nothing (see the BEHIND bullet). A shape is a claim about where the tram GOES, and there they can
  // say something — but only through the rest of the fleet. On its own, "this tram was never predicted
  // at West Coburg" is just as true of a tram that started there before we looked; what separates the
  // cases is whether ANY tram on this leg is predicted there. `servedNow` is that question, and a stop
  // it does not contain is one no tram is running to.
  //
  // So the line is ranked on the trip score less its DEAD head. Two live examples, identical in this
  // tram's own stops and opposite in the fleet's:
  //
  //  · Route 58 inbound under the Peel St works. Tram 6089's 19 held stops fit today's 53-stop main,
  //    today's 33- and 26-stop workings, and three catalogue patterns. The main's head carries 24 stops
  //    from Bell St/Melville Rd to Flemington Rd/Peel St that NO inbound 58 is predicted at — the
  //    stretch the replacement buses are covering — so it loses to the 26-stop working, which has none.
  //    Its TRIP still comes from the main, whose trips run today and fit to 6 seconds, where the
  //    working's are from expired service days and land 80-90 minutes out.
  //  · Route 96 outbound. Tram 6073's 19 held stops likewise fit a 38-stop main and 21- and 24-stop
  //    workings, and its own stops cannot tell them apart either — but all 19 of the main's head stops
  //    ARE served, by the other six 96s out on that leg. Nothing is penalised, the main wins on
  //    is_main, and the tram is drawn over the full run it is in fact making from St Kilda.
  //
  // With no `servedNow` there is no penalty and the line follows the trip, which is the honest default
  // for a leg too thinly run to say anything.
  const drawn = rank((hit) => hit.total - hit.deadHead);
  const scheduledPick = scored
    ? scored.today
      ? scored.v
      : null
    : choose(tramVariantIndex(true, at));
  const pick =
    scored?.v ?? scheduledPick ?? choose(tramVariantIndex(false, at));
  if (!pick) return null;
  // A catalogue pick describes the right STOPS but is, by definition, not running today — none of its
  // trips are. Its times are therefore from whatever service day it last ran (one route 58 tram matched a
  // trip departing 05:22 on a Friday nine days earlier, shown against a tram running at 17:32). So for
  // those, widen the trip search past the matched pattern to anything on this route+direction that runs
  // TODAY: the shape stays the one the tram is actually driving, while the times come from a service that
  // exists. Trip and shape then deliberately describe different patterns.
  const fromCatalogue = scored ? !scored.today : !scheduledPick;
  // No variant survived the ahead half — every one of them has more stops in front of the tram that
  // TramTracker says it won't serve than stops it will. None of them is the pattern being run, so rather
  // than draw the least-wrong of a set we've just ruled out, no shape is returned and the caller falls
  // back: the GTFS trip's own shape, then the route's main pattern. The TRIP still stands — it's matched
  // on times at a stop we're sure of, and having no shape doesn't weaken that.
  const shapeId = scored ? (drawn ?? scored).v.shapeId : null;

  // Pick the variant's active trip whose scheduled arrival at the tram's NEXT stop is closest — in
  // ABSOLUTE time — to the tram's prediction there. Absolute (not minute-of-day) is essential: the
  // service day includes yesterday's after-midnight tail, so a Saturday 13:08 trip shares the exact
  // minute-of-day with the correct Sunday 13:08 trip. Each candidate's scheduled seconds are mapped to a
  // real instant via the frame its service belongs to (today, or yesterday for the ≥24:00 tail), so the
  // Saturday run resolves to ~24h ago and loses cleanly to today's. Falls back to the index rep — which
  // is what a fallback-tier pick always gets, since by definition none of its trips run today: the SHAPE
  // is then correct but the scheduled times come from an expired service day. Acceptable because the
  // timeline overlays TramTracker's live times over them and truncates at its last stop.
  const db = getDb();
  const frames = serviceDayFrames(at);
  const refStop = stopIds[0];
  const refInstant = new Date(ttStops[0].estimated).getTime();
  const trips = db
    .prepare(
      // Joined, not a correlated subquery: as a subquery SQLite seeks stop_times by STOP — thousands of
      // rows at a busy stop — once per trip in the pattern, which cost seconds on the busier routes. As a
      // join it seeks by trip_id instead (idx_stop_times_trip), one row each.
      //
      `SELECT t.trip_id AS tid, t.feed AS feed, t.service_id AS svc,
              COALESCE(s.departure_time, s.arrival_time) AS sched
       FROM trips t
       JOIN shapes sh ON sh.shape_id = t.shape_id
       JOIN stop_times s ON s.trip_id = t.trip_id AND s.stop_id = ?
       WHERE sh.route_id = ? AND sh.direction = ?${
         fromCatalogue ? "" : " AND sh.pattern = ?"
       }`,
    )
    .all(
      ...(fromCatalogue
        ? [refStop, routeId, dir]
        : [refStop, routeId, dir, pick.pattern]),
    ) as Array<{
    feed: string;
    sched: string | null;
    svc: string | null;
    tid: string;
  }>;
  const candidates: {
    deltaMs: number;
    serviceDate: string | null;
    tripId: string;
  }[] = [];
  for (const t of trips) {
    if (t.svc == null) continue;
    const sec = gtfsTimeToSec(t.sched);
    if (sec == null) continue;
    const key = `${t.feed}|${t.svc}`;
    let best = Infinity;
    let bestDate: string | null = null;
    for (const frame of frames) {
      if (!frame.services.has(key)) continue;
      const inst = new Date(melbServiceTimeToUtc(frame.dateStr, sec)).getTime();
      const delta = Math.abs(inst - refInstant);
      if (delta >= best) continue;
      best = delta;
      // The frame that WON, not the trip's nominal day: a 24:30 service belongs to yesterday.
      bestDate = frame.dateStr;
    }
    if (best <= MATCH_HORIZON_MS)
      candidates.push({ tripId: t.tid, deltaMs: best, serviceDate: bestDate });
  }
  candidates.sort((a, b) => a.deltaMs - b.deltaMs);
  // Nothing scheduled fits, so fall back to the index's representative trip — the pattern is right even
  // though its times aren't this run's.
  if (candidates.length === 0)
    candidates.push({
      tripId: pick.tripId,
      deltaMs: Infinity,
      serviceDate: null,
    });
  return {
    shapeId,
    score: scored?.total ?? null,
    scoreAhead: scored?.scoreAhead ?? null,
    scoreBehind: scored?.scoreBehind ?? null,
    candidates,
    tier: fromCatalogue ? "catalogue" : "today",
    planStops: stopIds.length,
  };
}

type ServiceTripRow = {
  dir: number | null;
  feed: string;
  sched: string | null;
  sid: string | null;
  svc: string | null;
  tid: string;
};

/**
 * The two GTFS service days an instant can belong to: its own, and the previous one — whose ≥24:00 tail
 * is still physically running. Every "which scheduled trip is this?" question resolves through these.
 *
 * Takes an anchor rather than reading the clock so an archived sweep can be matched against the service
 * days IT ran on. Defaults to now, which is every live caller.
 */
function serviceDayFrames(
  at?: number,
): { dateStr: string; services: Set<string> }[] {
  const now = at != null ? new Date(at) : new Date();
  const today = melbParts(now);
  const yesterday = melbParts(new Date(now.getTime() - DAY_SECS * 1000));
  return [
    {
      dateStr: today.dateStr,
      services: activeServices(today.dateStr, today.weekday),
    },
    {
      dateStr: yesterday.dateStr,
      services: activeServices(yesterday.dateStr, yesterday.weekday),
    },
  ];
}

type ServiceCall = {
  directionId: number | null;
  instant: number;
  serviceDate: string;
  shapeId: string | null;
  tripId: string;
};

// Every call a route makes at a stop today, as real instants: each active trip's scheduled time there,
// resolved through the service-day frame it belongs to (today, or yesterday for the ≥24:00 tail).
//
// Cached for the day because none of it moves — the schedule is static and the two frames are fixed once
// the date is. Resolving it per query was the whole cost of a stop board: matching one vehicle-less
// prediction walks every trip on the route, and a busy stop has ~20 predictions over a handful of routes,
// so the same few hundred date conversions ran twenty times over (780ms a board, now ~1ms).
function serviceCallsAt(
  routeId: string,
  gtfsStopId: string,
  at?: number,
): ServiceCall[] {
  // The anchor is part of the key: a replay's frames are a different pair of service days, and caching
  // them under today's date would hand the live board a past day's calls.
  const anchor = melbParts(at != null ? new Date(at) : new Date()).dateStr;
  const key = `tram-service-calls:v1:${anchor}:${routeId}|${gtfsStopId}`;
  const hit = cache.get(key) as ServiceCall[] | null;
  if (hit) return hit;
  const frames = serviceDayFrames(at);
  const rows = getDb()
    .prepare(
      `SELECT t.trip_id AS tid, t.shape_id AS sid, t.direction_id AS dir,
              t.feed AS feed, t.service_id AS svc,
              COALESCE(s.departure_time, s.arrival_time) AS sched
         FROM trips t
         JOIN stop_times s ON s.trip_id = t.trip_id AND s.stop_id = ?
        WHERE t.route_id = ?`,
    )
    .all(gtfsStopId, routeId) as ServiceTripRow[];
  const calls: ServiceCall[] = [];
  for (const row of rows) {
    if (row.svc == null) continue;
    const sec = gtfsTimeToSec(row.sched);
    if (sec == null) continue;
    const serviceKey = `${row.feed}|${row.svc}`;
    for (const frame of frames) {
      if (!frame.services.has(serviceKey)) continue;
      calls.push({
        tripId: row.tid,
        shapeId: row.sid,
        directionId: row.dir,
        serviceDate: frame.dateStr,
        instant: new Date(melbServiceTimeToUtc(frame.dateStr, sec)).getTime(),
      });
    }
  }
  cache.put(key, calls, ONE_DAY);
  return calls;
}

/** Each tram route's MAIN shape per direction — the pattern the map draws by default (see is_main).
 *  Debug-only caller today: the sweep-stop overlay numbers each stop by its place on this pattern, which
 *  is the sequence a rider sees in the info panel, rather than by its index in TramTracker's own stop
 *  list. The two agree for 36 of 48 route-directions and differ for the rest — 8 by length, 4 in order. */
export function getMainTramShapes(): {
  direction: number;
  shapeId: string;
  shortName: string;
}[] {
  const key = "main-tram-shapes:v1";
  const hit = cache.get(key) as
    { direction: number; shapeId: string; shortName: string }[] | null;
  if (hit) return hit;
  const rows = getDb()
    .prepare(
      `SELECT sh.shape_id AS shapeId, r.short_name AS shortName, sh.direction AS direction
         FROM shapes sh JOIN routes r ON r.route_id = sh.route_id
        WHERE sh.is_main = 1 AND r.route_type = 0 AND sh.direction IS NOT NULL`,
    )
    .all() as { direction: number; shapeId: string; shortName: string }[];
  cache.put(key, rows, ONE_DAY);
  return rows;
}

/** Every stopping pattern a route runs in one direction, one row per pattern with the shape that has the
 *  most trips standing for it. The variant list the filters show, plus the classification behind the
 *  letter on the icon — for the debug view that plots trams against the trips they were assigned.
 *
 *  Cached for the day: it's a fact about the timetable. */
export function getRouteVariants(
  routeId: string,
  direction: number,
): {
  headsign: string;
  isMain: boolean;
  kind: string;
  pattern: number;
  patTrips: number;
  shapeId: string;
  tripId: string;
}[] {
  const key = `route-variants:v1:${melbParts(new Date()).dateStr}:${routeId}|${direction}`;
  const hit = cache.get(key) as ReturnType<typeof getRouteVariants> | null;
  if (hit) return hit;
  const rows = getDb()
    .prepare(
      `SELECT pattern, shape_id AS shapeId, trip_id AS tripId, headsign, kind,
              is_main AS isMain, pat_trips AS patTrips
         FROM shapes
        WHERE route_id = ? AND direction = ? AND pattern >= 0
        ORDER BY pattern, pat_trips DESC`,
    )
    .all(routeId, direction) as {
    headsign: string | null;
    isMain: number;
    kind: string | null;
    pattern: number;
    patTrips: number;
    shapeId: string;
    tripId: string;
  }[];
  // One entry per pattern — the reissues share a stopping pattern, so the busiest stands for the rest.
  //
  // `isMain` is ORed across the pattern's reissues, not taken from whichever one stood for it. The flag
  // sits on a single shape (the current period's), while `pat_trips` is a per-PATTERN total and so is
  // equal for every reissue — which left the ORDER BY to pick arbitrarily among them and the dedupe to
  // read the flag off a row that didn't carry it. Route 86 came back with NO main variant at all that
  // way, though its main pattern is the full 69-stop route, and anything asking "which is the main one"
  // fell back to whatever sorted first: a 28-stop short working.
  const out: ReturnType<typeof getRouteVariants> = [];
  const index = new Map<number, number>();
  for (const row of rows) {
    const at = index.get(row.pattern);
    if (at != null) {
      // The main reissue also becomes the pattern's representative, so callers reading its shape or trip
      // get the CURRENT period's rather than whichever reissue happened to sort first.
      if (row.isMain && !out[at].isMain) {
        out[at].isMain = true;
        out[at].shapeId = row.shapeId;
        out[at].tripId = row.tripId;
        out[at].headsign = (row.headsign ?? "").trim();
      }
      continue;
    }
    index.set(row.pattern, out.length);
    out.push({
      pattern: row.pattern,
      shapeId: row.shapeId,
      tripId: row.tripId,
      headsign: (row.headsign ?? "").trim(),
      kind: row.kind ?? "other",
      isMain: !!row.isMain,
      patTrips: row.patTrips,
    });
  }
  cache.put(key, out, ONE_DAY);
  return out;
}

/** A trip's stops in order with their GTFS local departure times ("HH:MM:SS", which can exceed 24h).
 *  Static, cached for the day — the sweep asks it of every upcoming run it has resolved to a trip.
 *
 *  Times, unlike stopOrderForTrip's positions, because the caller is projecting a run the tram has not
 *  started: TramTracker names the vehicle and predicts ONE stop, and the schedule supplies the shape of
 *  the rest. */
export function stopTimesForTrip(
  tripId: string,
): { stopId: string; time: string }[] {
  const key = `trip-stop-times:v1:${melbParts(new Date()).dateStr}:${tripId}`;
  const hit = cache.get(key) as { stopId: string; time: string }[] | null;
  if (hit) return hit;
  const rows = getDb()
    .prepare(
      `SELECT stop_id, COALESCE(departure_time, arrival_time) AS t
         FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence`,
    )
    .all(tripId) as { stop_id: string; t: string | null }[];
  const out = rows.flatMap((row) =>
    row.t ? [{ stopId: row.stop_id, time: row.t }] : [],
  );
  cache.put(key, out, ONE_DAY);
  return out;
}

/**
 * The stop-pattern a trip belongs to, via its shape. Null when the trip or its shape is unknown.
 *
 * Used to check that a tram's assigned trip and the shape drawn for it describe the SAME variant. They
 * can disagree: a catalogue-tier match scores a variant that isn't in today's timetable, and then takes
 * its candidate trips from the whole route+direction rather than from that pattern — so the tram ends up
 * filed under one variant and running another's trip. See matchTramTrip's catalogue branch.
 */
export function patternForTrip(tripId: string): number | null {
  const key = `trip-pattern:v1:${melbParts(new Date()).dateStr}:${tripId}`;
  const hit = cache.get(key) as { pattern: number | null } | null;
  if (hit) return hit.pattern;
  const row = getDb()
    .prepare(
      `SELECT sh.pattern AS pattern, sh.shape_id AS shape_id
         FROM trips t JOIN shapes sh ON sh.shape_id = t.shape_id
        WHERE t.trip_id = ?`,
    )
    .get(tripId) as { pattern: number | null; shape_id: string } | undefined;
  const pattern = row?.pattern ?? null;
  cache.put(key, { pattern }, ONE_DAY);
  return pattern;
}

/** The shape_id a trip runs, or null when the trip is unknown. Cached for the day (static GTFS). */
export function shapeIdForTrip(tripId: string): string | null {
  const key = `trip-shape:v1:${melbParts(new Date()).dateStr}:${tripId}`;
  const hit = cache.get(key) as { shapeId: string | null } | null;
  if (hit) return hit.shapeId;
  const row = getDb()
    .prepare("SELECT shape_id FROM trips WHERE trip_id = ?")
    .get(tripId) as { shape_id: string | null } | undefined;
  const shapeId = row?.shape_id ?? null;
  cache.put(key, { shapeId }, ONE_DAY);
  return shapeId;
}

/**
 * The shape for a tram that has been ASSIGNED a trip: the trip's own.
 *
 * The stop-pattern match scores a variant from the tram's own stops, which is the right answer while the
 * trip is unknown. Once a trip is settled the trip states the variant outright, so the scored shape only
 * survives where the trip carries none. The `stop + time` tier already worked this way — its shape comes
 * off the matched trip — so this makes the two tiers say the same kind of thing.
 *
 * It fixes two visible problems, one per kind of disagreement. Measured over a full snapshot of 226
 * trams with a trip:
 *
 *  · A DIFFERENT PATTERN (10, every one of them catalogue-tier). Route 67a at 20:01 on 11/09: tram 2006
 *    was filed under a Sunday-only variant whose service period had not begun, while running a normal
 *    Friday 67 trip that fitted it to two minutes. Its variant's dot read UNSCHEDULED — that variant has
 *    no Friday service — and its Services row read 19:44, the trip's real scheduled origin. One tram
 *    described as two things at once.
 *  · THE SAME PATTERN under a reissued shape_id (110). PTV files one variant under many shape_ids across
 *    service periods, and the scored shape and the trip's are then different names for one thing — but
 *    only one of them is shown at a time. Selecting tram 6063 from the map gave 3-30-vpt-9.2.H and
 *    selecting its service gave 3-30-vpt-8.2.H: same pattern (1702), same geometry (657), two readouts.
 *
 * Taking the trip's shape is safe for what is DRAWN: in none of those 110 did the geometry differ. It
 * can in principle — 165 of 3846 patterns carry more than one geometry — but not for any tram the sweep
 * has placed, and where it did, the trip's own line is the more truthful one to draw anyway.
 *
 * WHICH IS WHY IT IS SCOPED TO ONE PATTERN. The 110 are a naming difference and nothing else, and that
 * is the disagreement worth settling. Where the two name different patterns the trip is no longer
 * stating the tram's variant: matchTramTrip now picks the line and the clock separately on purpose, so
 * a tram on a works pattern can take its times from a full-length trip that actually runs today (see
 * `drawn` there). Handing the shape to the trip in that case undid the choice — route 58's tram 6089
 * was drawn 23 stops on to West Coburg, over the stretch the replacement buses are covering. The line
 * scored against the tram's own stops is the one that was measured, so it stands.
 */
export function coherentShapeForTrip(
  scoredShapeId: string | null,
  tripId: string,
): string | null {
  const tripShapeId = shapeIdForTrip(tripId);
  const samePattern =
    !!scoredShapeId &&
    !!tripShapeId &&
    patternForShape(scoredShapeId) === patternForShape(tripShapeId);
  return pickCoherentShape(scoredShapeId, tripShapeId, samePattern);
}

/** The rule itself, without the lookups — see coherentShapeForTrip. */
export function pickCoherentShape(
  scoredShapeId: string | null,
  tripShapeId: string | null,
  samePattern: boolean,
): string | null {
  if (!scoredShapeId) return tripShapeId;
  return samePattern && tripShapeId ? tripShapeId : scoredShapeId;
}

/** A shape's stop-pattern id. Null when the shape is unknown or unclassified. */
export function patternForShape(shapeId: string): number | null {
  const key = `shape-pattern:v1:${melbParts(new Date()).dateStr}:${shapeId}`;
  const hit = cache.get(key) as { pattern: number | null } | null;
  if (hit) return hit.pattern;
  const row = getDb()
    .prepare("SELECT pattern FROM shapes WHERE shape_id = ?")
    .get(shapeId) as { pattern: number | null } | undefined;
  const pattern = row?.pattern ?? null;
  cache.put(key, { pattern }, ONE_DAY);
  return pattern;
}

// A trip's stops as stop_id → 0-based position along it. Static GTFS, cached for the day: the sweep asks
// this of every tram it placed, every 30s, to tell one lap of a loop route from the next.
export function stopOrderForTrip(tripId: string): Map<string, number> {
  const key = `trip-stop-order:v1:${melbParts(new Date()).dateStr}:${tripId}`;
  const hit = cache.get(key) as Map<string, number> | null;
  if (hit) return hit;
  const order = new Map<string, number>();
  const rows = getDb()
    .prepare(
      "SELECT stop_id FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence",
    )
    .all(tripId) as { stop_id: string }[];
  // First occurrence wins: a loop that calls at a stop twice is ordered by where it first gets there.
  rows.forEach((row, index) => {
    if (!order.has(row.stop_id)) order.set(row.stop_id, index);
  });
  cache.put(key, order, ONE_DAY);
  return order;
}

/** Every GTFS stop's coordinates, by stop_id. Cached for the day — static data, and the tram sweep asks
 *  for the whole map once per directory build. */
/** stop_id → stop_name for every stop, day-cached. Used where two stop RECORDS have to be recognised as
 *  one place — the debug chart's axis, where a route's two directions carry different ids for the same
 *  stop and a return leg would otherwise have nothing to plot against. */
export function getStopNames(): Map<string, string> {
  const key = `stop-names:v1:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as Map<string, string> | null;
  if (hit) return hit;
  const out = new Map<string, string>();
  for (const row of getDb()
    .prepare("SELECT stop_id, stop_name FROM stops")
    .iterate()) {
    const { stop_id, stop_name } = row as {
      stop_id: string;
      stop_name: string | null;
    };
    if (stop_name) out.set(stop_id, stop_name);
  }
  cache.put(key, out, ONE_DAY);
  return out;
}

export function getStopCoords(): Map<string, { lat: number; lon: number }> {
  const key = `stop-coords:v1:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as Map<
    string,
    { lat: number; lon: number }
  > | null;
  if (hit) return hit;
  const out = new Map<string, { lat: number; lon: number }>();
  for (const row of getDb()
    .prepare("SELECT stop_id, json FROM stops")
    .iterate()) {
    const { stop_id, json } = row as { json: string; stop_id: string };
    const parsed = JSON.parse(json) as { stop_lat?: number; stop_lon?: number };
    if (parsed.stop_lat != null && parsed.stop_lon != null)
      out.set(stop_id, { lat: parsed.stop_lat, lon: parsed.stop_lon });
  }
  cache.put(key, out, ONE_DAY);
  return out;
}

/** The GTFS trip behind a sighted future service: the tram is named on a board at `gtfsStopId` due at
 *  `atIso`, so the trip is today's service on that route calling there at that time.
 *
 *  A board sighting carries no trip id — only route, destination and time — so this is what turns an
 *  upcoming service into something selectable, with a real stopping pattern and schedule behind it.
 *  Matching is on the STOP and the CLOCK, which together are specific: one route calls at one stop once
 *  per run. `toleranceMs` rejects a lone distant candidate rather than accepting whatever is nearest.
 */
export function matchTramServiceTrip(
  routeId: string,
  gtfsStopId: string,
  atIso: string,
  {
    toleranceMs = 10 * 60 * 1000,
    at,
  }: { at?: number; toleranceMs?: number } = {},
): {
  // How far the trip's scheduled call is from the asked-for time. Lets a caller resolving MANY runs at
  // once settle the closest fits first and hand out each trip only once (see the sweep's later runs).
  deltaMs: number;
  directionId: number | null;
  serviceDate: string;
  shapeId: string | null;
  tripId: string;
} | null {
  return (
    matchTramServiceTrips(routeId, gtfsStopId, atIso, { toleranceMs, at })[0] ??
    null
  );
}

/** The same match, RANKED — every trip within tolerance, closest first.
 *
 *  A caller settling many runs at once needs each tram's second choice, not just its first. With one
 *  candidate a tram that loses its best trip to a closer fit gets nothing at all, and for the City Circle
 *  that is the whole tier: those trams have no stop pattern to fall back on, so an unlucky tram ends up
 *  with no trip, and with no trip there is no shape, no timeline, no Services list, and no lap boundary
 *  to cut its estimates at. Measured live, 2 of 5 City Circle trams were losing their trip this way —
 *  tram 1010 lost 03-35--88-T5-142606600 to tram 959, which fitted it 72s better.
 *
 *  Mirrors matchTramTrip, whose candidate list exists for exactly this reason. */
export function matchTramServiceTrips(
  routeId: string,
  gtfsStopId: string,
  atIso: string,
  {
    toleranceMs = 10 * 60 * 1000,
    limit = 4,
    at,
  }: { at?: number; limit?: number; toleranceMs?: number } = {},
): {
  deltaMs: number;
  directionId: number | null;
  serviceDate: string;
  shapeId: string | null;
  tripId: string;
}[] {
  const target = Date.parse(atIso);
  if (!Number.isFinite(target)) return [];
  const within: { call: ServiceCall; deltaMs: number }[] = [];
  for (const call of serviceCallsAt(routeId, gtfsStopId, at)) {
    const deltaMs = Math.abs(call.instant - target);
    if (deltaMs < toleranceMs) within.push({ call, deltaMs });
  }
  return within
    .sort((a, b) => a.deltaMs - b.deltaMs)
    .slice(0, limit)
    .map(({ call, deltaMs }) => ({
      tripId: call.tripId,
      shapeId: call.shapeId,
      directionId: call.directionId,
      serviceDate: call.serviceDate,
      deltaMs,
    }));
}

// A GTFS stop's PTV Timetable stop_id, parsed from its stop_url (…/stop/{id}/…).
// This is the static id bridge the departures board uses to fetch live estimates;
// null when the stop carries no PTV url (→ schedule-only for that stop).
export function getStopPtvId(stopId: string): number | null {
  const row = getDb()
    .prepare("SELECT json FROM stops WHERE stop_id = ?")
    .get(stopId) as { json: string } | undefined;
  if (!row) return null;
  const url = String(
    (JSON.parse(row.json) as { stop_url?: string }).stop_url ?? "",
  );
  const m = /\/stop\/(\d+)\//.exec(url);
  return m ? Number(m[1]) : null;
}

// A GTFS stop's platform_code (rail platform number, e.g. "1"), or null. Each metro platform is its own
// stop, so this is the SCHEDULED platform for every service departing that stop — the base the departures
// board shows (PTV's live platform_number overrides it when present). Only numeric-ish codes qualify, so
// placeholders like "Replacement bus" are ignored.
export function getStopPlatform(stopId: string): string | null {
  const row = getDb()
    .prepare("SELECT json FROM stops WHERE stop_id = ?")
    .get(stopId) as { json: string } | undefined;
  if (!row) return null;
  const code = String(
    (JSON.parse(row.json) as { platform_code?: string }).platform_code ?? "",
  ).trim();
  return /^\d+[A-Za-z]?$/.test(code) ? code : null;
}

// The numeric-platform sibling stops of a rail platform stop — every child of the same parent station that
// carries a real (numeric-ish) platform_code, including the stop itself. Empty when the stop isn't a coded
// platform or has no parent. A whole station's platforms share ONE PTV id, so the live platform_number is
// what actually distinguishes them; the per-platform departures board unions these siblings and then
// re-buckets by that live platform (a train scheduled at P1 but live-reassigned to P2 belongs on P2).
export function getPlatformSiblings(stopId: string): string[] {
  if (getStopPlatform(stopId) == null) return [];
  const parent = (
    getDb()
      .prepare("SELECT parent_station FROM stops WHERE stop_id = ?")
      .get(stopId) as { parent_station: string | null } | undefined
  )?.parent_station;
  if (!parent) return [stopId];
  const rows = getDb()
    .prepare("SELECT stop_id, json FROM stops WHERE parent_station = ?")
    .all(parent) as { json: string; stop_id: string }[];
  const siblings = rows
    .filter((r) => {
      const code = String(
        (JSON.parse(r.json) as { platform_code?: string }).platform_code ?? "",
      ).trim();
      return /^\d+[A-Za-z]?$/.test(code);
    })
    .map((r) => r.stop_id);
  return siblings.length > 0 ? siblings : [stopId];
}

// Dominant travel direction per platform stop, from the direction_id of the trips that call there. GTFS
// puts no direction on a stop, but a rail platform is served by essentially one direction — so this maps
// a platform to its GTFS direction_id (0 Outbound / 1 Inbound) when it's a clear majority, else null
// (ambiguous: a terminus turnaround or single-track platform used both ways). Runtime lookup for the
// station Platforms list.
// Routes excluded from every direction vote: loops that traverse their stops in both directions, so
// their trips never indicate a travel direction. The tram City Circle (short_name "35") and the metro
// City Circle Line (route_id aus:vic:vic-02-CCL, short_name "City Circle" — no trips yet, excluded
// ahead of its introduction).
const DIRECTION_LOOP_ROUTES = ["35", "City Circle"];
// Per-stop route exclusions from the direction vote. Moonee Ponds Junction #32 (its two stop records)
// is a junction, not a terminus: route 82 runs opposite to the through route (59) there and would
// deadlock an otherwise-unanimous vote, so drop route 82's vote at those stops.
const DIRECTION_ROUTE_EXCLUSIONS: Record<string, string> = {
  "19269": "82",
  "19608": "82",
};
// Mode priority for a multimodal stop's "primary" mode — the vote uses only that mode's routes, because
// direction_id conventions aren't comparable across modes (a tram and a bus sharing a stop can label
// the same physical direction oppositely). Lower rank wins; rail/tram outrank road modes.
const DIRECTION_MODE_PRIORITY: Record<number, number> = {
  [RouteType.Tram]: 0,
  [RouteType.UrbanRail]: 1,
  [RouteType.Rail]: 2,
  [RouteType.LongDistanceRail]: 3,
  [RouteType.RegionalCoach]: 4,
  [RouteType.RegionalBus]: 5,
  [RouteType.Bus]: 6,
  [RouteType.ReplacementBus]: 7,
};

type StopDirectionRow = {
  dir: number;
  n: number;
  pos: string; // 'T' through | 'O' origin | 'D' destination
  route_id: string;
  route_type: number;
};

// A stop's single travel direction (GTFS direction_id 0 Outbound / 1 Inbound), or null when it has
// none. Each route serving the stop's primary mode casts ONE vote: its physical direction from THROUGH
// trips (a trip passing through a stop record goes one way), or — when the route only starts/ends here
// (a terminus for it) — its DEPARTURES direction (trips originating here), which is what a boarding
// passenger cares about. A direction is returned only when every voting route agrees; any disagreement,
// any route that runs both ways through/from the stop (a single-platform or loop stop), or no votes →
// null. Loop routes (City Circle) and non-main tram shapes (the a/d depot variants — only trams carry
// meaningful shape kinds for this) never vote, and a per-stop exclusion drops a nominated route. This is
// frequency-independent (a busier route can't tip it) and threshold-free.
function getStopDirection(stopId: string): 0 | 1 | null {
  const excludeRoute = DIRECTION_ROUTE_EXCLUSIONS[stopId] ?? "";
  const loopPlaceholders = DIRECTION_LOOP_ROUTES.map(() => "?").join(",");
  const rows = getDb()
    .prepare(
      `WITH tr AS (SELECT trip_id FROM stop_times WHERE stop_id = ?),
            ends AS (SELECT s.trip_id AS trip_id,
                            MIN(s.stop_sequence) AS mn, MAX(s.stop_sequence) AS mx
                     FROM stop_times s JOIN tr ON tr.trip_id = s.trip_id
                     GROUP BY s.trip_id)
       SELECT r.route_id AS route_id, r.route_type AS route_type, t.direction_id AS dir,
              CASE WHEN st.stop_sequence > e.mn AND st.stop_sequence < e.mx THEN 'T'
                   WHEN st.stop_sequence = e.mn THEN 'O' ELSE 'D' END AS pos,
              COUNT(*) AS n
       FROM stop_times st
       JOIN ends e ON e.trip_id = st.trip_id
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       LEFT JOIN shapes sh ON sh.shape_id = t.shape_id
       WHERE st.stop_id = ?
         AND t.direction_id IN (0, 1)
         AND r.short_name NOT IN (${loopPlaceholders})
         AND NOT (r.route_type = ${RouteType.Tram} AND (sh.kind IS NULL OR sh.kind != 'main'))
         AND r.short_name != ?
       GROUP BY r.route_id, t.direction_id, pos`,
    )
    .all(
      stopId,
      stopId,
      ...DIRECTION_LOOP_ROUTES,
      excludeRoute,
    ) as StopDirectionRow[];
  if (rows.length === 0) return null;

  // Primary mode = the highest-priority route_type present; only its routes vote.
  let primaryRank = Infinity;
  for (const row of rows) {
    const rank = DIRECTION_MODE_PRIORITY[row.route_type] ?? 99;
    if (rank < primaryRank) primaryRank = rank;
  }

  // Per route: the set of directions it runs THROUGH the stop, and ORIGINATES from it.
  const perRoute = new Map<
    string,
    { origin: Set<0 | 1>; through: Set<0 | 1> }
  >();
  for (const row of rows) {
    if ((DIRECTION_MODE_PRIORITY[row.route_type] ?? 99) !== primaryRank)
      continue;
    let r = perRoute.get(row.route_id);
    if (!r) {
      r = { through: new Set(), origin: new Set() };
      perRoute.set(row.route_id, r);
    }
    if (row.pos === "T") r.through.add(row.dir as 0 | 1);
    else if (row.pos === "O") r.origin.add(row.dir as 0 | 1);
  }

  const votes = new Set<0 | 1>();
  for (const { through, origin } of perRoute.values()) {
    // Through trips define the stop's physical direction; with none, the route terminates here, so its
    // departures do. A route running both ways (either set holding both) makes the stop ambiguous.
    const src = through.size ? through : origin;
    if (src.size === 2) return null;
    if (src.size === 1) votes.add([...src][0]);
    // src.size === 0 → this route only ever terminates here (never departs) → abstain
  }
  return votes.size === 1 ? [...votes][0] : null;
}

export function getPlatformDirections(
  stopIds: string[],
): Record<string, 0 | 1 | null> {
  const out: Record<string, 0 | 1 | null> = {};
  for (const id of stopIds) out[id] = getStopDirection(id);
  return out;
}

// Resolves a GTFS trip_id to the params resolveRunPattern needs (PTV bridge).
export async function getGtfsTripContext(tripId: string): Promise<{
  headsign: string;
  originPtvId: number | null;
  routeNumber: string;
  routeType: number;
  schedule: Map<number, string>;
  startTime: string;
} | null> {
  const trip = getDb()
    .prepare("SELECT route_id, headsign FROM trips WHERE trip_id = ?")
    .get(tripId) as
    { headsign: string | null; route_id: string | null } | undefined;
  if (!trip || !trip.route_id) return null;
  const route = getDb()
    .prepare("SELECT route_type, short_name FROM routes WHERE route_id = ?")
    .get(trip.route_id) as
    { route_type: number | null; short_name: string | null } | undefined;
  const routeNumber = route?.short_name ? String(route.short_name) : "";
  if (!routeNumber) return null;
  const firstStop = getDb()
    .prepare(
      "SELECT stop_id, departure_time, arrival_time FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence LIMIT 1",
    )
    .get(tripId) as
    | {
        arrival_time: string | null;
        departure_time: string | null;
        stop_id: string | null;
      }
    | undefined;
  const startTime = firstStop?.departure_time ?? firstStop?.arrival_time ?? "";
  if (!startTime) return null;
  return {
    routeNumber,
    headsign: trip.headsign ?? "",
    startTime,
    routeType: route?.route_type ?? 3,
    // The trip's own origin, as a PTV stop id — the run departs it at `startTime`. Used to bridge to the
    // PTV run: a City Loop metro run's PTV "direction origin" (e.g. Southern Cross) differs from where the
    // GTFS trip starts (Flinders St), so matching there by start time missed ~half of metro runs.
    originPtvId: firstStop?.stop_id ? getStopPtvId(firstStop.stop_id) : null,
    // The whole timetable in the same currency, so resolveRunPattern's coherence guard can measure the
    // run PTV hands back against the one we already hold. Stops with no PTV url simply don't take part.
    schedule: ptvScheduleForTrip(tripId),
  };
}

/** A trip's scheduled times (GTFS local, may exceed 24h) keyed by PTV Timetable stop id. Cached for the
 *  day with the stop times it reads. A loop service visits a stop twice and keeps the later time, which
 *  the one caller — a median over the whole pattern — is built to tolerate. */
function ptvScheduleForTrip(tripId: string): Map<number, string> {
  const key = `trip-ptv-schedule:v1:${melbParts(new Date()).dateStr}:${tripId}`;
  const hit = cache.get(key) as Map<number, string> | null;
  if (hit) return hit;
  const schedule = new Map<number, string>();
  for (const { stopId, time } of stopTimesForTrip(tripId)) {
    const ptvId = getStopPtvId(stopId);
    if (ptvId != null) schedule.set(ptvId, time);
  }
  cache.put(key, schedule, ONE_DAY);
  return schedule;
}

// Fallback PTV-run context from a route_id + run start time, for live trips absent
// from the static feed (V/Line regional). The realtime feed supplies both, so we
// only need the route's number/type here; headsign is optional (resolveRunPattern
// scans all directions and matches on the origin departure time when it's blank).
export function getRouteRunContext(
  routeId: string,
  startTime: string,
  headsign = "",
): {
  headsign: string;
  originPtvId: number | null;
  routeNumber: string;
  routeType: number;
  schedule: Map<number, string>;
  startTime: string;
} | null {
  const route = getDb()
    .prepare("SELECT route_type, short_name FROM routes WHERE route_id = ?")
    .get(routeId) as
    { route_type: number | null; short_name: string | null } | undefined;
  const routeNumber = route?.short_name ? String(route.short_name) : "";
  if (!routeNumber || !startTime) return null;
  return {
    routeNumber,
    headsign,
    startTime,
    routeType: route?.route_type ?? 3,
    // No static trip (V/Line live-only), so no GTFS origin stop — resolveRunPattern falls back to PTV's
    // canonical direction origin, and has no timetable of ours to check the run it finds against.
    originPtvId: null,
    schedule: new Map(),
  };
}
