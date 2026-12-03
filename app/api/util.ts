import { lruGet, lruSet } from "@/app/lib/lru";
import { processShared } from "@/app/lib/process-shared";
import { registerCache, registerMap } from "@/app/api/memory-report";
import { RouteType, type Route as GtfsRoute } from "@/types/gtfs";
import { Feed } from "@/types/feed";
import type { ShapeDetail, ShapePath } from "@/types/shape";
import { ShapeKind } from "@/types/shape";
import type { StopTime } from "@/types/stop-time";
import type { Trip } from "@/types/trip";
import { RouteId } from "@/generated/route-ids";
import type { Route, RouteSchedule } from "@/types/route";
import type { Stop, StopDetail } from "@/types/stop";
import { cache, untilDayEnds } from "@/app/api/shared-cache";
import { putBounded } from "./bounded-cache";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { ETA_QUANTUM_MS } from "@/app/lib/tram-progress";
import { pathDistances } from "../lib/along-shape";
import { type Point as GeoPoint, roundCoord } from "../lib/geo";
import { routeGroupKeys } from "../lib/route-group";
import {
  computeMainShapeIds,
  variantKeys,
  type VariantKind,
} from "../lib/variants";
import { getTimestamp } from "../lib/timestamp";
import { getDb, onFeedChange } from "./db";
import { parseAt } from "./debug-time";

// ─── Runtime GTFS store ────────────────────────────────────────────────────────
// scripts/ingest-gtfs.ts parses the GTFS zip offline into SQLite; at runtime every endpoint is a query.

const gzip = promisify(zlib.gzip);
const ONE_DAY = 86_400_000;

// The SQLite handle itself lives in ./db so node:sqlite stays out of this module.

// Railway stations (GTFS location_type 1, so not the bus stops on a "Station St"), named by suburb, for
// labelling synthetic lines such as the SRL phases' termini.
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
    const s = JSON.parse((row as { json: string }).json) as Stop;
    if (!s.name || s.lat == null || s.lon == null) continue;
    if (String(s.locationType) !== "1") continue;
    const name = s.name.replace(/\s+Railway Station.*$/i, "").trim();
    out.push({ name: name || s.name, lat: s.lat, lon: s.lon });
  }
  cache.put(key, out, ONE_DAY);
  return out;
}

// Route number → route_id, for TramTracker numbers ("3a" resolves via "3") and connecting bus numbers.
// The first route_id wins when variants share a number.
export function getRouteIdByNumber(routeType: number): Map<string, string> {
  const key = `route-by-number:${routeType}`;
  const hit = cache.get(key) as Map<string, string> | null;
  if (hit) return hit;
  const map = new Map<string, string>();
  for (const row of getDb()
    .prepare(
      `SELECT route_id, json_extract(json, '$.route_short_name') AS short_name
         FROM routes WHERE route_type = ? AND json_extract(json, '$.route_short_name') != ''`,
    )
    .iterate(routeType)) {
    const r = row as { route_id: string; short_name: string };
    if (!map.has(r.short_name)) map.set(r.short_name, r.route_id);
  }
  cache.put(key, map, ONE_DAY);
  return map;
}

export function getTramRouteIdByNumber(): Map<string, string> {
  return getRouteIdByNumber(0);
}

// Middle segment of a bus route_id ("G53" in "67-G53-aus-1") → every route_id carrying it, since one route
// is duplicated across operator feeds. PTV names regional buses by this code ("4-G53"); matching the bare
// number instead crosses towns, as Bendigo has a 53 too.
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

// Public route number → every route_id carrying it, but only where the id's middle segment agrees with the
// short_name. Either field alone matches the wrong town: Mildura's "6-M40-vpt-1" has short_name "400", and
// Albury's "6-901-vpt-2" has segment "901". A route whose number is in only one of the two isn't matched.
export function getRouteIdsByNumber(routeType: number): Map<string, string[]> {
  const key = `route-ids-by-number:corroborated:${routeType}`;
  const hit = cache.get(key) as Map<string, string[]> | null;
  if (hit) return hit;
  const map = new Map<string, string[]>();
  for (const row of getDb()
    .prepare(
      `SELECT route_id, json_extract(json, '$.route_short_name') AS short_name
         FROM routes WHERE route_type = ? AND json_extract(json, '$.route_short_name') != ''`,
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

// For checking an id built from another source: PTV's old-format ids ("3-006", "2-ALM") convert correctly
// for rail and tram but not for buses, so a converted id has to be checked.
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

// PTV stop_id → GTFS stop ids, collapsed to the parent station (a station's platforms share its PTV id),
// matching GTFS-R alerts' convention. Still one-to-many: one PTV id can name unrelated stops.
export function getStopIdsByPtvId(): Map<number, string[]> {
  const key = "stop-ids-by-ptv-id:v2"; // bump when the collapsing below changes
  const hit = cache.get(key) as Map<number, string[]> | null;
  if (hit) return hit;
  const map = new Map<number, string[]>();
  for (const row of getDb()
    .prepare("SELECT stop_id, json FROM stops")
    .iterate()) {
    const r = row as { json: string; stop_id: string };
    const stop = JSON.parse(r.json) as Stop;
    const ptvId = stop.ptvId;
    if (ptvId == null) continue;
    const id = stop.parentStation?.trim() || r.stop_id;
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

/** Response.json(), gzipped, for bodies built per request (the tram sweep was 3.35 MB a poll uncompressed).
 *  Level 1: the body changes every time, so there is nothing to cache and CPU is the cost that matters. */
export async function gzipJson(value: unknown): Promise<Response> {
  return gzipResponse(await gzip(JSON.stringify(value), { level: 1 }));
}

const notFound = () =>
  new Response("null", {
    status: 404,
    headers: { "Content-Type": "application/json" },
  });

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

// Query params that narrow a table to matching rows (comma-separated: OR within a column, AND across them).
// Column names are a fixed whitelist, so safe to interpolate; values are always bound.
const TABLE_FILTER_COLUMNS: Record<string, readonly string[]> = {
  routes: ["route_id"],
  stops: ["stop_id"],
  trips: ["trip_id", "block_id"],
  calendar: ["service_id"],
  calendar_dates: ["service_id"],
  agency: ["agency_id"],
  levels: ["level_id"],
  pathways: ["pathway_id"],
};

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

  const filters = (TABLE_FILTER_COLUMNS[table] ?? [])
    .map((column) => ({ column, raw: searchParams.get(column) }))
    .filter((filter): filter is { column: string; raw: string } =>
      Boolean(filter.raw != null),
    )
    .map((filter) => ({
      column: filter.column,
      values: filter.raw
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean),
    }));
  if (filters.length > 0) {
    // An empty param asks for nothing, not for the whole table (an 83 MB answer).
    if (filters.some((filter) => filter.values.length === 0))
      return gzipResponse(await gzip("[]"));
    const where = filters
      .map(
        (filter) =>
          `${filter.column} IN (${filter.values.map(() => "?").join(",")})`,
      )
      .join(" AND ");
    const rows = getDb()
      .prepare(`SELECT json FROM ${table} WHERE ${where}`)
      .all(...filters.flatMap((filter) => filter.values)) as Array<{
      json: string;
    }>;
    console.info(
      getTimestamp(),
      request.method,
      200,
      request.url,
      `(${rows.length} by ${filters.map((filter) => filter.column).join("+")})`,
    );
    return gzipResponse(
      await gzip("[" + rows.map((row) => row.json).join(",") + "]"),
    );
  }

  const body = await gzippedTable(table);
  console.info(getTimestamp(), request.method, 200, request.url);
  return gzipResponse(body);
}

// The vic:rail feed is station infrastructure (entrances, lifts, taxi ranks) that is never boarded, so it is
// left out of the stops payload.
const TABLE_WHERE: Record<string, string> = {
  stops: "stop_id NOT LIKE 'vic:rail:%'",
};

// Streamed from SQLite through gzip, so even the 313k-row trips table never sits in memory whole.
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

// Held back from the stops list, and all still in /api/stops?stop_id=: stop_url is 41% of the payload and
// nothing renders it, level_id is unread, and direction_id and wheelchair_boarding are only read for one
// selected stop or trip at a time.
const STOP_LIST_OMITTED = [
  "$.url",
  "$.levelId",
  "$.directionId",
  "$.wheelchairBoarding",
];

// Cached per mode set, because the client only needs the modes it shows: buses are 22,613 of 28,884 stops
// and off by default, so the default three modes are 0.39 MB against 4.88 MB. No modes means all.
async function stopListPayload(modes: string[]): Promise<Buffer> {
  const wanted = knownFeeds(modes);
  const key = `stops:list:v2:${wanted.join(",")}`;
  const hit = cache.get(key) as Buffer | null;
  if (hit) return hit;
  const where = wanted.length
    ? `${TABLE_WHERE.stops} AND EXISTS (SELECT 1 FROM json_each(stops.json, '$.modes')
         WHERE value IN (${wanted.map(() => "?").join(",")}))`
    : TABLE_WHERE.stops;
  const gz = zlib.createGzip();
  const chunks: Buffer[] = [];
  gz.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    gz.on("end", () => resolve(Buffer.concat(chunks)));
    gz.on("error", reject);
  });
  gz.write("[");
  let first = true;
  for (const row of getDb()
    .prepare(
      `SELECT json_remove(json, ${STOP_LIST_OMITTED.map(() => "?").join(", ")}) AS json
         FROM stops WHERE ${where}`,
    )
    .iterate(...STOP_LIST_OMITTED, ...wanted)) {
    if (!gz.write((first ? "" : ",") + (row as { json: string }).json))
      await new Promise((resolve) => gz.once("drain", resolve));
    first = false;
  }
  gz.end("]");
  return putBounded("stops:list", key, await done, ONE_DAY, 8);
}

const FEEDS: ReadonlySet<string> = new Set(Object.values(Feed));

/** A client's feed list, deduped, sorted and cut to real feeds, so it can key a cache. */
function knownFeeds(feeds: readonly string[]): string[] {
  return [...new Set(feeds)].filter((feed) => FEEDS.has(feed)).sort();
}

export function getAppRoutes(ids: readonly string[] = []): Route[] {
  const rows = (
    ids.length
      ? getDb()
          .prepare(
            `SELECT json FROM routes WHERE route_id IN (${ids.map(() => "?").join(",")})`,
          )
          .all(...ids)
      : getDb().prepare("SELECT json FROM routes").all()
  ) as Array<{ json: string }>;
  // A route with no shape can't be drawn or toggled, so the filter drops it.
  const shaped = new Set<string>();
  for (const row of getDb()
    .prepare("SELECT DISTINCT route_id FROM shapes WHERE route_id IS NOT NULL")
    .iterate())
    shaped.add((row as { route_id: string }).route_id);
  return rows.map((row) => {
    const raw = JSON.parse(row.json) as GtfsRoute & { feed?: Feed };
    return {
      id: raw.route_id,
      hasShape: shaped.has(raw.route_id),
      type: raw.route_type,
      color: raw.route_color,
      textColor: raw.route_text_color,
      ...(raw.route_short_name != null
        ? { shortName: raw.route_short_name }
        : {}),
      ...(raw.route_long_name != null ? { longName: raw.route_long_name } : {}),
      ...(raw.feed != null ? { feed: raw.feed } : {}),
      ...(raw.agency_id != null ? { agencyId: raw.agency_id } : {}),
    };
  });
}

/** /api/routes, or ?route_id=a,b for a subset. Mapped from the stored GTFS record per request — unlike
 *  stops, which are normalised at ingest — because 1,110 routes cost nothing to map, and server-side readers
 *  keep the GTFS-shaped record. */
export async function getRoutesData(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const idParam = searchParams.get("route_id");
  const known = getRouteIdSet();
  const ids = [
    ...new Set(
      (idParam ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter((id) => known.has(id)),
    ),
  ].sort();
  if (idParam != null && ids.length === 0)
    return gzipResponse(await gzip("[]"));

  // v2: each route states whether it has a shape.
  const key = `routes:app:v2:${ids.join(",")}`;
  const hit = cache.get(key) as Buffer | null;
  if (hit) {
    console.info(getTimestamp(), request.method, 200, request.url, "(cached)");
    return gzipResponse(hit);
  }
  const routes = getAppRoutes(ids);
  const body = putBounded(
    "routes:app",
    key,
    await gzip(JSON.stringify(routes)),
    ONE_DAY,
    32,
  );
  console.info(
    getTimestamp(),
    request.method,
    200,
    request.url,
    `(${routes.length} routes)`,
  );
  return gzipResponse(body);
}

/** List-shape records, as /api/stops serves them, so a search hit merges straight into the client's map. */
export function getStopListRecords(ids: readonly string[]): Stop[] {
  if (ids.length === 0) return [];
  const rows = getDb()
    .prepare(
      `SELECT json_remove(json, ${STOP_LIST_OMITTED.map(() => "?").join(", ")}) AS json
         FROM stops WHERE stop_id IN (${ids.map(() => "?").join(",")}) AND ${TABLE_WHERE.stops}`,
    )
    .all(...STOP_LIST_OMITTED, ...ids) as Array<{ json: string }>;
  return rows.map((row) => JSON.parse(row.json) as Stop);
}

/** Deliberately not cached: the only caller keeps the index it builds, not the 28,884 stops. */
export function getAllStopListRecords(): Stop[] {
  const rows = getDb()
    .prepare(
      `SELECT json_remove(json, ${STOP_LIST_OMITTED.map(() => "?").join(", ")}) AS json
         FROM stops WHERE ${TABLE_WHERE.stops}`,
    )
    .all(...STOP_LIST_OMITTED) as Array<{ json: string }>;
  return rows.map((row) => JSON.parse(row.json) as Stop);
}

/** TramTracker's half is attached by app/api/stops: the TramTracker client imports this module, so
 *  reaching for it here would close a cycle. */
export function getStopRecords(ids: string[]): StopDetail[] {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");
  const rows = getDb()
    .prepare(`SELECT json FROM stops WHERE stop_id IN (${placeholders})`)
    .all(...ids) as Array<{ json: string }>;
  const out = rows.map((row) => JSON.parse(row.json) as StopDetail);

  // A station comes with its boardable platforms: it is never boarded itself, and the platforms are left out
  // of the list payload. Boardable only, since most of a station's children are entrances and interior nodes
  // (Flinders Street has 58 children and 14 platforms).
  const seen = new Set(out.map((stop) => stop.id));
  const children = getDb()
    .prepare(
      `SELECT json FROM stops
        WHERE json_extract(json, '$.parentStation') IN (${placeholders})
          AND json_extract(json, '$.locationType') IS NULL
          AND ${TABLE_WHERE.stops}`,
    )
    .all(...ids) as Array<{ json: string }>;
  for (const row of children) {
    const stop = JSON.parse(row.json) as StopDetail;
    if (!seen.has(stop.id)) out.push(stop);
  }
  return out;
}

/** /api/stops: every drawable stop minus STOP_LIST_OMITTED (10.3 → 5.5 MB decoded), or ?stop_id=a,b for the
 *  complete records. Anything only needed on click shouldn't be multiplied by 29,000 stops. */
export async function getStopsData(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const idParam = searchParams.get("stop_id");
  if (idParam != null) {
    const records = getStopRecords(
      idParam
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    );
    console.info(
      getTimestamp(),
      request.method,
      200,
      request.url,
      `(${records.length} stops)`,
    );
    return gzipResponse(await gzip(JSON.stringify(records)));
  }
  const modes = (searchParams.get("modes") ?? "")
    .split(",")
    .map((mode) => mode.trim())
    .filter(Boolean);
  // Asked for modes, none real: nothing matches, as before, rather than every stop.
  if (modes.length && knownFeeds(modes).length === 0)
    return gzipResponse(await gzip("[]"));
  const body = await stopListPayload(modes);
  console.info(getTimestamp(), request.method, 200, request.url);
  return gzipResponse(body);
}

/** A stored geometry for the wire, at COORD_DP. The store keeps the feed's 8 dp — finer than GPS, never a
 *  pixel, and the least compressible part of the payload. 6 dp cut main_only from 8.0 to 6.0 MB gzipped,
 *  which mattered on mobile data, where the old payload took 20–56 s and phones aborted it. Computation,
 *  like getRouteTicks' bearings, still reads the unrounded coordinates. */
function wireGeometry(coords: string): number[] {
  return (JSON.parse(coords) as number[]).map(roundCoord);
}

/* "Runs no track of its own": station sets can't tell a short working from a separate routing. Werribee's
 *  direct run calls at a subset of the Altona Loop run's stations yet leaves the corridor at Newport, while
 *  the Craigieburn run that skips Southern Cross is the same rails. So a pattern is only a shorter version
 *  of another if its path also lies on the other's. Distances are planar metres scaled for Melbourne's
 *  latitude (~2 m error at 60 m across Victoria). */
const COVER_EPS_M = 60; // a parallel track through a station throat sits well beyond this
// Off-path metres a covered run may still have: room for a short bus deviation or a terminus stub from
// another platform group. The routings this keeps apart differ by kilometres.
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

/** Metres of `inner` further than COVER_EPS_M from `outer`, walked at SAMPLE_M so that a shortcut between
 *  two on-path vertices still counts. */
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
      if (!first)
        own += (length / steps) * ((off ? 1 : 0) + (previousOff ? 1 : 0)) * 0.5;
      previousOff = off;
      first = false;
    }
  }
  return own;
}

function pathCoveredBy(
  inner: number[],
  outer: number[],
  outerGrid: SegmentGrid,
): boolean {
  if (inner.length < 4 || outer.length < 4) return false;
  return ownTrackMetres(inner, outer, outerGrid) <= OWN_TRACK_M;
}

export async function getAllShapesData(): Promise<Response> {
  // v2: geometry is serialised at COORD_DP (see wireGeometry), so a cached v1 buffer is stale.
  // v3: the payload keys are words (geometries / shapeIndex) rather than letters.
  const key = "shapes:all:v3";
  const hit = cache.get(key) as Buffer | null;
  if (hit) return gzipResponse(hit);
  const db = getDb();
  const geometries: number[][] = [];
  for (const row of db
    .prepare("SELECT idx, coords FROM geometries ORDER BY idx")
    .iterate()) {
    const geometry = row as { coords: string; idx: number };
    geometries[geometry.idx] = wireGeometry(geometry.coords);
  }
  const shapeIndex: Record<string, number> = {};
  for (const row of db
    .prepare("SELECT shape_id, geom_idx FROM shapes")
    .iterate()) {
    const shape = row as { geom_idx: number; shape_id: string };
    shapeIndex[shape.shape_id] = shape.geom_idx;
  }
  const buf = await gzip(JSON.stringify({ geometries, shapeIndex }));
  cache.put(key, buf, ONE_DAY);
  return gzipResponse(buf);
}

/** For the shapes the browse map doesn't draw, which aren't in its geometry index. */
function geometryOf(shapeId: string): number[] {
  const row = getDb()
    .prepare(
      "SELECT g.coords AS coords FROM shapes sh JOIN geometries g ON g.idx = sh.geom_idx WHERE sh.shape_id = ?",
    )
    .get(shapeId) as { coords: string } | undefined;
  return row ? wireGeometry(row.coords) : [];
}

function shapeDetailOf(full: MainShapes, shapeId: string): ShapeDetail | null {
  const meta = full.metadata[shapeId];
  if (!meta) return null;
  const index = full.shapeIndex[shapeId];
  return {
    id: shapeId,
    routeId: meta.route_id,
    kind: meta.kind as VariantKind,
    mainLine: meta.mainLine,
    skips: meta.skips,
    // shapeIndex only covers what the browse map draws, and a selection is often on a shape it doesn't.
    path: index === undefined ? geometryOf(shapeId) : full.geometries[index],
    days: meta.days,
    direction: meta.direction,
    duration: meta.duration,
    geom: meta.geom,
    headsign: meta.headsign,
    isMain: meta.isMain,
    mergeGroup: meta.mergeGroup,
    parentGroup: meta.parentGroup,
    stopIds: shapeStopIds().get(shapeId),
    pattern: meta.pattern,
    trips: meta.trips,
    tripId: meta.trip_id,
    schedule: full.schedules[meta.pattern],
    validity: full.validity[meta.pattern],
  };
}

/** When each route runs — first and last departure per weekday, plus the longest run — so the filter can
 *  draw a route's status dot before its shapes are fetched: 15.8 KB for the network, against 203 KB for
 *  the per-variant data. The cost is that a route with a gap (peak-only, Night Network) reads as running
 *  through it; the opened variant rows still show the truth. Per route_id; the client does the grouping. */
export async function getRouteSchedules(): Promise<
  Record<string, RouteSchedule>
> {
  // Per Melbourne date, since the active services change by day.
  const key = `route-schedules:v1:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as Record<string, RouteSchedule> | null;
  if (hit) return hit;
  const full = await mainShapes();
  const out: Record<string, RouteSchedule> = {};
  for (const meta of Object.values(full.metadata)) {
    if (!meta.route_id) continue;
    const row = (out[meta.route_id] ??= {
      duration: 0,
      first: [-1, -1, -1, -1, -1, -1, -1],
      last: [-1, -1, -1, -1, -1, -1, -1],
    });
    row.duration = Math.max(row.duration, Math.round(meta.duration / 60));
    const week = full.schedules[meta.pattern];
    if (!week) continue;
    for (let day = 0; day < 7; day++) {
      const departures = week[day];
      // Sorted at build time, so the ends are the first and last.
      if (!departures?.length) continue;
      const earliest = departures[0];
      const latest = departures[departures.length - 1];
      row.first[day] =
        row.first[day] < 0 ? earliest : Math.min(row.first[day], earliest);
      row.last[day] = Math.max(row.last[day], latest);
    }
  }
  cache.put(key, out, untilDayEnds());
  return out;
}

/** Every route's shapes, with geometry arrays SHARED between shapes on the same path: shapeFingerprint
 *  memoises on array identity, and sharing by the store's geometry id reproduces the client's arrangement.
 *  Not cached — it is ~250 MB of live objects, and the one caller keeps only the variants it derives. */
export async function getRouteVariantInputs(): Promise<{
  detailsByRoute: Map<string, ShapeDetail[]>;
  paths: Map<string, ShapePath>;
}> {
  const full = await mainShapes();
  const detailsByRoute = new Map<string, ShapeDetail[]>();
  const paths = new Map<string, ShapePath>();
  const byGeom = new Map<number, ShapePath>();
  for (const shapeId of Object.keys(full.metadata)) {
    const detail = shapeDetailOf(full, shapeId);
    if (!detail?.routeId) continue;
    const list = detailsByRoute.get(detail.routeId);
    if (list) list.push(detail);
    else detailsByRoute.set(detail.routeId, [detail]);
    const shared = detail.geom == null ? undefined : byGeom.get(detail.geom);
    if (shared) paths.set(shapeId, shared);
    else {
      if (detail.geom != null) byGeom.set(detail.geom, detail.path);
      paths.set(shapeId, detail.path);
    }
  }
  return { detailsByRoute, paths };
}

/** /api/shapes?shape_id=a,b or ?route_id=X — exactly the shapes asked for. It used to fan out to a shape's
 *  whole merged variant, which answered one tram click with 56 shape_ids. */
export async function getShapeDetailData(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const idParam = searchParams.get("shape_id");
  const routeId = searchParams.get("route_id");
  const full = await mainShapes();

  let ids: string[];
  if (routeId != null) {
    const wanted = new Set(
      routeId
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    );
    ids = Object.keys(full.metadata).filter((shapeId) =>
      wanted.has(full.metadata[shapeId].route_id),
    );
  } else {
    const asked = (idParam ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
    ids = asked.filter((shapeId) => full.metadata[shapeId]);
  }

  const details = ids
    .map((shapeId) => shapeDetailOf(full, shapeId))
    .filter((detail): detail is ShapeDetail => detail != null);
  console.info(getTimestamp(), request.method, 200, request.url);
  return gzipResponse(await gzip(JSON.stringify(details)));
}

/** What drawing a shape needs; everything else about a shape rides in the detail half. */
const RENDER_FIELDS = [
  "routeId",
  "mainLine",
  "kind",
  "skips",
  "geom",
  "stopIds",
] as const;

const renderFieldsOf = (
  shapeId: string,
  meta: MainShapes["metadata"][string],
  stops: Map<string, string[]>,
) => ({
  routeId: meta.route_id,
  mainLine: meta.mainLine,
  kind: meta.kind,
  skips: meta.skips,
  // For the client's direction ticks (see types/shape.ts).
  geom: meta.geom,
  stopIds: stops.get(shapeId),
});

/** From each shape's representative trip, built once a day. */
function shapeStopIds(): Map<string, string[]> {
  const key = `shape-stop-ids:v1:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as Map<string, string[]> | null;
  if (hit) return hit;
  const db = getDb();
  const stops = new Map<string, string[]>();
  const forTrip = db.prepare(
    "SELECT stop_id FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence",
  );
  for (const row of db
    .prepare(
      "SELECT shape_id, trip_id FROM shapes WHERE kind IS NOT NULL AND trip_id IS NOT NULL",
    )
    .iterate()) {
    const shape = row as { shape_id: string; trip_id: string };
    stops.set(
      shape.shape_id,
      (forTrip.all(shape.trip_id) as { stop_id: string }[]).map(
        (stop) => stop.stop_id,
      ),
    );
  }
  cache.put(key, stops, untilDayEnds());
  return stops;
}

/** /api/shapes?feeds=… is what drawing needs (geometry, its index, RENDER_FIELDS); ?meta=1 is the metadata
 *  for all ~12k shapes. Split because geometry is needed for ~141 shapes and metadata for 11,936, which
 *  made 72% of the first paint's payload unusable. The metadata isn't narrowed by feed: the filter list
 *  names every mode's variants. */
export async function getShapesData(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const feedsParam = searchParams.get("feeds");
  const feeds = feedsParam
    ? knownFeeds(feedsParam.split(",").map((feed) => feed.trim()))
    : undefined;
  const scope = feeds ? [...feeds].sort().join(",") : "all";
  const key = `shapes:split:v3:${melbParts(new Date()).dateStr}:${scope}`;
  const hit = cache.get(key) as Buffer | null;
  if (hit) {
    console.info(getTimestamp(), request.method, 200, request.url, "(cached)");
    return gzipResponse(hit);
  }
  const full = await mainShapes();
  const { geometries, shapeIndex } = feeds
    ? projectFeeds(full, new Set(feeds))
    : { geometries: full.geometries, shapeIndex: full.shapeIndex };
  const stopIds = shapeStopIds();
  const metadata: Record<string, Record<string, unknown>> = {};
  for (const shapeId of Object.keys(shapeIndex)) {
    const meta = full.metadata[shapeId];
    if (!meta) continue;
    const full_ = renderFieldsOf(shapeId, meta, stopIds) as Record<
      string,
      unknown
    >;
    const slim: Record<string, unknown> = {};
    for (const field of RENDER_FIELDS)
      if (full_[field] !== undefined) slim[field] = full_[field];
    metadata[shapeId] = slim;
  }
  const payload = { geometries, shapeIndex, metadata };
  const buf = putBounded(
    "shapes:split",
    key,
    await gzip(JSON.stringify(payload)),
    untilDayEnds(),
    8,
  );
  console.info(getTimestamp(), request.method, 200, request.url);
  return gzipResponse(buf);
}

/** shape_id → the handful of facts a LIVE VEHICLE on that shape needs, resolved once a day and shared
 *  by every poll.
 *
 *  Each one used to be looked up client-side in the full shape metadata, which is why a vehicle marker
 *  could not be drawn until all ~12k shapes' metadata had arrived. They are a pure function of the
 *  static feed, so the server can answer them for everybody — see types/vehicle.ts. */
export async function shapeVehicleAttributes(): Promise<
  Map<string, ShapeVehicleAttributes>
> {
  const key = `shape-vehicle-attrs:v1:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as Map<string, ShapeVehicleAttributes> | null;
  if (hit) return hit;
  const full = await mainShapes();
  const inputs = variantInputs(full);
  // The SAME merge rule the filter list and the selection fan-out use, so a vehicle's variantKey and
  // its variant's key are the same string — computed here instead of on every client.
  const keys = variantKeys(inputs);
  // The filter rows' own main-shape rule, for the icon suffix.
  const mainShapeIds = computeMainShapeIds(inputs);
  const attributes = new Map<string, ShapeVehicleAttributes>();
  for (const [shapeId, meta] of Object.entries(full.metadata))
    attributes.set(shapeId, {
      isMain: mainShapeIds.has(shapeId),
      durationSec: meta.duration,
      days: meta.days,
      headsign: meta.headsign,
      // The ingest only writes VariantKind values; a missing kind defaults to "other" where metadata is built.
      kind: meta.kind as VariantKind,
      routeId: meta.route_id,
      variantKey: keys.get(shapeId),
    });
  cache.put(key, attributes, untilDayEnds());
  return attributes;
}

/** Stamps departure rows with the server's verdict on their shape (see StopDeparture.isMain). Shapeless rows
 *  pass through; TramTracker's carry an explicit suffix instead. */
export async function withVariantVerdict<
  T extends { isMain?: boolean; shapeId: string | null; variantKind?: VariantKind },
>(rows: T[]): Promise<T[]> {
  if (!rows.some((row) => row.shapeId)) return rows;
  const attributes = await shapeVehicleAttributes();
  return rows.map((row) => {
    const attribute = row.shapeId ? attributes.get(row.shapeId) : undefined;
    if (!attribute) return row;
    return { ...row, isMain: attribute.isMain, variantKind: attribute.kind };
  });
}

export type ShapeVehicleAttributes = {
  /** All-time weekday footprint of the shape's pattern (bit0=Mon … bit6=Sun). */
  days?: number;
  durationSec?: number;
  /** Read by the vehicle search index, not resolveVehicles: a string per vehicle cost 8.2 KB on a payload
   *  reloaded every 15 s. */
  headsign?: string;
  isMain?: boolean;
  kind?: VariantKind;
  routeId?: string;
  variantKey?: string;
};

/** The store's metadata in the app's field names (routeId, not route_id), for the variant rules shared
 *  with the client. */
function variantInputs(full: MainShapes) {
  const inputs = new Map<
    string,
    {
      direction: number;
      isMain: boolean;
      mergeGroup?: number | null;
      parentGroup?: number | null;
      pattern: number;
      routeId: string;
      trips: number;
    }
  >();
  for (const [shapeId, meta] of Object.entries(full.metadata))
    inputs.set(shapeId, {
      direction: meta.direction,
      isMain: meta.isMain,
      mergeGroup: meta.mergeGroup,
      parentGroup: meta.parentGroup,
      pattern: meta.pattern,
      routeId: meta.route_id,
      trips: meta.trips,
    });
  return inputs;
}

type MainShapes = Awaited<ReturnType<typeof buildMainShapes>>;

/** Built once a day; every feed-narrowed payload is served from it. */
async function mainShapes(): Promise<MainShapes> {
  const key = `shapes:main-object:v19:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as MainShapes | null;
  if (hit) return hit;
  const built = await buildMainShapes();
  cache.put(key, built, untilDayEnds());
  return built;
}

/** Matching the client's derivation: route.feed ?? route_type. */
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

function projectFeeds(full: MainShapes, feeds: Set<string>) {
  const feedOf = routeFeeds();
  const geometries: number[][] = [];
  const shapeIndex: Record<string, number> = {};
  const remap = new Map<number, number>();
  for (const [shapeId, index] of Object.entries(full.shapeIndex)) {
    const routeId = full.metadata[shapeId]?.route_id;
    if (!routeId || !feeds.has(feedOf.get(routeId) ?? "")) continue;
    let mapped = remap.get(index);
    if (mapped === undefined) {
      mapped = geometries.length;
      remap.set(index, mapped);
      geometries.push(full.geometries[index]);
    }
    shapeIndex[shapeId] = mapped;
  }
  return { geometries, shapeIndex };
}

/** Cached for the day: as a subquery in getRouteVariants it took each of 2,014 calls from 0.2 to 67 ms. */
function patternTripCounts(): Map<number, number> {
  const key = `pattern-trips:v1:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as Map<number, number> | null;
  if (hit) return hit;
  const out = new Map<number, number>();
  for (const row of getDb()
    .prepare(
      `SELECT sh.pattern AS pattern, COUNT(*) AS trips
         FROM trips t JOIN shapes sh ON sh.shape_id = t.shape_id
        WHERE sh.pattern IS NOT NULL GROUP BY sh.pattern`,
    )
    .iterate()) {
    const r = row as { pattern: number; trips: number };
    out.set(r.pattern, r.trips);
  }
  cache.put(key, out, untilDayEnds());
  return out;
}

/** MAX(days & n) | … because SQLite has no bitwise-OR aggregate. The `?? 0` is load-bearing: 14 patterns
 *  run only on calendar_dates (the SRL/MAR mock feed), so they drop out of this join. */
function patternDayMasks(): Map<number, number> {
  const key = `pattern-days:v1:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as Map<number, number> | null;
  if (hit) return hit;
  const out = new Map<number, number>();
  for (const row of getDb()
    .prepare(
      `SELECT sh.pattern AS pattern,
              MAX(c.days & 1) | MAX(c.days & 2) | MAX(c.days & 4) | MAX(c.days & 8)
            | MAX(c.days & 16) | MAX(c.days & 32) | MAX(c.days & 64) AS days
         FROM trips t
         JOIN shapes sh ON sh.shape_id = t.shape_id
         JOIN calendar c ON c.feed = t.feed AND c.service_id = t.service_id
        WHERE sh.pattern IS NOT NULL GROUP BY sh.pattern`,
    )
    .iterate()) {
    const r = row as { days: number | null; pattern: number };
    out.set(r.pattern, r.days ?? 0);
  }
  cache.put(key, out, untilDayEnds());
  return out;
}

async function buildMainShapes() {
  // Bump the cache key's version whenever the payload's shape or the rules that build it change (the history
  // of past bumps is in git log).
  const db = getDb();

  const patternTrips = patternTripCounts();
  const patternDays = patternDayMasks();

  const geomByIdx = new Map<number, number[]>();
  for (const row of db
    .prepare("SELECT idx, coords FROM geometries")
    .iterate()) {
    const r = row as { coords: string; idx: number };
    geomByIdx.set(r.idx, wireGeometry(r.coords));
  }

  // Variant grouping and express-skip detection both come from each pattern's parent-collapsed station
  // sequence, so they're computed together. Groups are keyed by route GROUP, not route_id: Victorian GTFS
  // splits one route across operator route_ids ("1 Moe - Traralgon" under 64/65/66-L01). The rule is shared
  // with the client (app/lib/route-group.ts).
  const routeGroupKey = routeGroupKeys(
    (
      db
        .prepare("SELECT route_id, route_type, json FROM routes")
        .all() as {
        json: string;
        route_id: string;
        route_type: number;
      }[]
    ).map((r) => {
      let feed = String(r.route_type);
      let longName = "";
      let shortName = "";
      try {
        const j = JSON.parse(r.json) as {
          feed?: string;
          route_long_name?: string;
          route_short_name?: string;
        };
        feed = j.feed ?? feed;
        longName = j.route_long_name ?? "";
        shortName = j.route_short_name ?? "";
      } catch {
        /* keep defaults */
      }
      return {
        routeId: r.route_id,
        feed,
        shortName,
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
  // Express skip edges per route+direction (from build-skips): station pairs a pattern runs straight through.
  // A pattern skips if any consecutive pair of its stations is one.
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
      "SELECT sh.shape_id AS shape_id, sh.geom_idx AS geom_idx, sh.route_id AS route_id, sh.direction AS direction, sh.pattern AS pattern, sh.kind AS kind, sh.headsign AS headsign, r.route_type AS route_type FROM shapes sh JOIN routes r ON r.route_id = sh.route_id WHERE sh.kind IS NOT NULL",
    )
    .all() as Array<{
    direction: number;
    geom_idx: number;
    headsign: string | null;
    kind: string;
    pattern: number;
    route_id: string;
    route_type: number;
    shape_id: string;
  }>;

  // "Canonical line" shapes: the maximal stopping patterns a line map would show, without the short workings,
  // express variants and reissues that once drew Craigieburn as 13 polylines. Per route+direction, drop groups
  // whose station set is a subset of another's, then keep one geometry per group (the most-served). Metro and
  // road modes only; trams keep their own kind=default and a/d variants.
  const CANONICAL_LINE_MODES = new Set<number>([
    RouteType.UrbanRail,
    RouteType.Bus,
    RouteType.RegionalBus,
    RouteType.RegionalCoach,
    RouteType.ReplacementBus,
  ]);
  // Road modes use the canonical set alone and get the same-headsign merge; metro keeps kind=default, no merge.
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
      if (skipsByPattern.get(pkey)) continue;
      const gid = groupByPattern.get(pkey);
      const set = gid != null ? groupStations.get(gid) : undefined;
      if (gid == null || !set) continue;
      // By route group, so a route's split route_ids share one canonical set.
      const rd = `${gkOf(r.route_id)}|${r.direction}`;
      let entry = byRouteDir.get(rd);
      if (!entry)
        byRouteDir.set(
          rd,
          (entry = { routeType: r.route_type, gids: new Map() }),
        );
      const trips = patternTrips.get(r.pattern ?? -1) ?? 0;
      const group = entry.gids.get(gid);
      if (!group)
        entry.gids.set(gid, {
          gid,
          set,
          bestShape: r.shape_id,
          bestGeom: r.geom_idx,
          bestTrips: trips,
          headsign: r.headsign ?? "",
        });
      else if (trips > group.bestTrips) {
        group.bestShape = r.shape_id;
        group.bestGeom = r.geom_idx;
        group.bestTrips = trips;
        group.headsign = r.headsign ?? "";
      }
    }
    for (const { routeType, gids } of byRouteDir.values()) {
      const all = [...gids.values()];
      // Drop "shorter versions": a station subset of another group whose path also lies on that group's (see
      // pathCoveredBy).
      const gridCache = new Map<number, SegmentGrid>();
      const gridFor = (group: Group) => {
        let grid = gridCache.get(group.bestGeom);
        if (!grid)
          gridCache.set(
            group.bestGeom,
            (grid = segmentGrid(geomByIdx.get(group.bestGeom) ?? [])),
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
      // Road modes: the same headsign and endpoints is one service with minor deviations, so keep the fullest.
      // Not metro, whose via-loop and via-Southern-Cross routings share endpoints but must both draw.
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

  // Road modes use the canonical set only: their most-served pattern is often a short working, which the
  // fuller run already covers. Metro uses kind=default or canonical; other modes kind=default.
  const isMainLine = (r: {
    kind: string;
    route_type: number;
    shape_id: string;
  }) =>
    ROAD_MODES.has(r.route_type)
      ? canonicalLine.has(r.shape_id)
      : r.kind === ShapeKind.Default || canonicalLine.has(r.shape_id);
  const mainRows = shapeRows.filter(isMainLine);
  const mainLineShapes = new Set(mainRows.map((r) => r.shape_id));
  const used = [...new Set(mainRows.map((r) => r.geom_idx))].sort(
    (a, b) => a - b,
  );
  const remap = new Map<number, number>();
  const geometries: number[][] = [];
  for (const old of used) {
    remap.set(old, geometries.length);
    geometries.push(geomByIdx.get(old)!);
  }
  const shapeIndex: Record<string, number> = {};
  for (const shape of mainRows)
    shapeIndex[shape.shape_id] = remap.get(shape.geom_idx)!;

  // The representative trip's span in seconds, so the client can hide a vehicle whose run is long over.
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

  const metadata: Record<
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
    }
  > = {};
  for (const row of db
    .prepare(
      "SELECT shape_id, route_id, trip_id, headsign, direction, kind, pattern, geom_idx, merge_group FROM shapes WHERE kind IS NOT NULL",
    )
    .iterate()) {
    const r = row as {
      direction: number | null;
      geom_idx: number;
      headsign: string | null;
      kind: string;
      merge_group: number | null;
      pattern: number | null;
      route_id: string | null;
      shape_id: string;
      trip_id: string | null;
    };
    metadata[r.shape_id] = {
      route_id: r.route_id ?? "",
      trip_id: r.trip_id ?? "",
      headsign: r.headsign ?? "",
      direction: r.direction ?? 0,
      kind: r.kind,
      pattern: r.pattern ?? -1,
      trips: patternTrips.get(r.pattern ?? -1) ?? 0,
      days: patternDays.get(r.pattern ?? -1) ?? 0, // all-time weekday footprint
      duration: r.trip_id ? durationOf(r.trip_id) : 0,
      isMain: r.kind === ShapeKind.Default,
      skips: false, // filled below (per pattern)
      mainLine: mainLineShapes.has(r.shape_id),
      geom: r.geom_idx, // DB geometry id — the stable key matching route-ticks' `geom` (reissues share it)
      mergeGroup: r.merge_group ?? null,
      parentGroup: null, // filled below
    };
  }

  for (const meta of Object.values(metadata)) {
    const key = `${meta.route_id}|${meta.direction}|${meta.pattern}`;
    meta.parentGroup = groupByPattern.get(key) ?? null;
    meta.skips = skipsByPattern.get(key) ?? false;
  }

  // One shape per (variant group, geometry) across every classified shape, not just the drawn ones: selecting
  // anything fans out to its group, so ticks must exist for all of them. A main-line shape is preferred as
  // each geometry's representative. Mirrored by useSelection.
  const drawableShapes = new Set<string>();
  const seenGroupGeom = new Set<string>();
  for (const preferMainLine of [true, false])
    for (const r of shapeRows) {
      if (preferMainLine && !mainLineShapes.has(r.shape_id)) continue;
      const group = metadata[r.shape_id]?.parentGroup ?? `s${r.shape_id}`;
      const groupGeometry = `${group}|${r.geom_idx}`;
      if (seenGroupGeom.has(groupGeometry)) continue;
      seenGroupGeom.add(groupGeometry);
      drawableShapes.add(r.shape_id);
    }

  // Per-pattern weekly timetable — sorted, deduped first-stop departure minutes since SERVICE midnight per
  // weekday (Mon=0) — for the filter's time-aware status dot. Times ≥ 24:00 stay whole on their service day
  // (25:14 → 1514). Date-accurate: each weekday maps to a real date in [today-1 … today+5] and uses
  // activeServices, so an expired or not-yet-started service doesn't light the dot. The window starts at
  // yesterday because the dot reads yesterday's after-midnight tail, which must be the real previous date.
  const todayParts = melbParts(new Date());
  const todayIdx = todayParts.weekday; // Mon=0 … Sun=6, the same basis as the loop below
  const baseUtc = Date.UTC(
    +todayParts.dateStr.slice(0, 4),
    +todayParts.dateStr.slice(4, 6) - 1,
    +todayParts.dateStr.slice(6, 8),
    12, // noon UTC anchor — day arithmetic stays clear of any DST/tz edge
  );
  const activeByDay: Set<string>[] = [];
  const activeAnyDay = new Set<string>();
  for (let d = 0; d < 7; d++) {
    let off = (((d - todayIdx) % 7) + 7) % 7;
    if (off === 6) off = -1;
    const dt = new Date(baseUtc + off * DAY_SECS * 1000);
    const ds = `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, "0")}${String(dt.getUTCDate()).padStart(2, "0")}`;
    const set = activeServices(ds, d);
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
    if (!activeAnyDay.has(svcKey)) continue;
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
  const schedules: Record<number, number[][]> = {};
  for (const [pattern, byDay] of departSets)
    schedules[pattern] = byDay.map((set) => [...set].sort((a, b) => a - b));

  // Earliest start_date … latest end_date over the pattern's service_ids, for the panel's day-badge period.
  // YYYYMMDD sorts correctly as text; services defined only by calendar_dates contribute no window.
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
  // Once per pattern rather than per shape: 3,802 patterns against 11,936 shapes, 0.66 MB smaller.
  const validity: Record<number, [string, string]> = {};
  for (const [pattern, window] of patternValidity)
    validity[pattern] = [window.mn, window.mx];

  return { geometries, shapeIndex, metadata, schedules, validity };
}

/** A shape's polyline with cumulative distances, for placing a vehicle along its line (see placeAlongPath).
 *  Cached per geometry, since PTV reissues one geometry under many shape_ids (14k shapes, 3.7k geometries),
 *  and capped: a path is ~74 KB (90 B a point), and the cache grew without bound as the day's vehicles
 *  touched new shapes. The cap is about twice the working set. */
const shapePathCache = processShared(
  "util:v1",
  "shapePathCache",
  () => new Map<number, { cum: number[]; path: GeoPoint[] } | null>(),
);
const SHAPE_PATH_CACHE_LIMIT = 1_500;
/** shape_id → geom_idx, null for a shape the store doesn't have. Small, and bounded by the feed. */
const shapeGeomCache = processShared(
  "util:v1",
  "shapeGeomCache",
  () => new Map<string, number | null>(),
);

export function shapePath(
  shapeId: string,
): { cum: number[]; path: GeoPoint[] } | null {
  let geom = shapeGeomCache.get(shapeId);
  if (geom === undefined) {
    const row = getDb()
      .prepare("SELECT geom_idx FROM shapes WHERE shape_id = ?")
      .get(shapeId) as { geom_idx: number | null } | undefined;
    geom = row?.geom_idx ?? null;
    shapeGeomCache.set(shapeId, geom);
  }
  if (geom === null) return null;
  const hit = lruGet(shapePathCache, geom);
  if (hit !== undefined) return hit;
  const row = getDb()
    .prepare("SELECT coords FROM geometries WHERE idx = ?")
    .get(geom) as { coords: string } | undefined;
  let value: { cum: number[]; path: GeoPoint[] } | null = null;
  if (row) {
    const coords = JSON.parse(row.coords) as number[];
    const path: GeoPoint[] = [];
    for (let index = 0; index + 1 < coords.length; index += 2)
      path.push({ latitude: coords[index], longitude: coords[index + 1] });
    if (path.length >= 2) value = { path, cum: pathDistances(path) };
  }
  lruSet(shapePathCache, geom, value, SHAPE_PATH_CACHE_LIMIT);
  return value;
}

export async function getShapeByIdData(shapeId: string): Promise<Response> {
  const row = getDb()
    .prepare(
      "SELECT g.coords AS coords FROM shapes sh JOIN geometries g ON g.idx = sh.geom_idx WHERE sh.shape_id = ?",
    )
    .get(shapeId) as { coords: string } | undefined;
  if (!row) return notFound();
  const coords = wireGeometry(row.coords);
  return gzipResponse(
    await gzip(
      JSON.stringify({ geometries: [coords], shapeIndex: { [shapeId]: 0 } }),
    ),
  );
}

export async function getShapesByIdsData(
  shapeIds: string[],
): Promise<Response> {
  if (shapeIds.length === 0)
    return gzipResponse(await gzip('{"geometries":[],"shapeIndex":{}}'));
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
  const geometries: number[][] = [];
  const posByGeom = new Map<number, number>();
  const shapeIndex: Record<string, number> = {};
  for (const row of rows) {
    let pos = posByGeom.get(row.geom_idx);
    if (pos === undefined) {
      pos = geometries.length;
      geometries.push(wireGeometry(row.coords));
      posByGeom.set(row.geom_idx, pos);
    }
    shapeIndex[row.shape_id] = pos;
  }
  return gzipResponse(await gzip(JSON.stringify({ geometries, shapeIndex })));
}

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

/** One indexed lookup, unlike getTripSchedule, which reads every stop_time — too much for a per-vehicle,
 *  per-poll check. */
export function tripShapeId(tripId: string): string | null {
  const row = getDb()
    .prepare("SELECT shape_id FROM trips WHERE trip_id = ?")
    .get(tripId) as { shape_id: string | null } | undefined;
  return row?.shape_id ?? null;
}

/** A trip's timetable and shape, for placing vehicles that have no TramTracker (see
 *  app/lib/scheduled-position.ts). One join, affordable at ~900 vehicles a cycle; stops without
 *  coordinates are dropped. */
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
              json_extract(s.json, '$.lat') AS latitude,
              json_extract(s.json, '$.lon') AS longitude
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
      // Without a route the client can't colour the marker, and draws nothing.
      routeId = parsed.route_id ?? null;
    } catch {
      shapeId = null;
    }
  }
  return { routeId, shapeId, stops };
}

// The union of a merged variant's stops in physical order, for its stop timeline — one representative trip
// would grey out stops an express skips but other members serve. Platforms collapse to stations, then the
// "followed-by" edges are topologically sorted (as build-skips does). No times: a bare variant has no
// service date.
export function getVariantStops(
  shapeIds: string[],
): { stop_id: string; stop_sequence: number; trip_id: string }[] {
  const db = getDb();
  const metaStmt = db.prepare(
    "SELECT route_id, direction, pattern FROM shapes WHERE shape_id = ?",
  );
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

  // In-degree order keeps an express's shortcut edge from pulling a station ahead of the stops it skips. A
  // cycle (a loop route) falls back to the longest single pattern.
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

// Stations a trip passes without stopping (from scripts/build-skips.ts), grouped by the served stop they
// follow, for the timeline's "does not stop here" rows.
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
  const stationStmt = db.prepare(
    "SELECT json FROM stops WHERE stop_id = ?",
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
      const s = stationStmt.get(id) as { json: string | null } | undefined;
      let station: StopDetail | null = null;
      try {
        station = s?.json ? (JSON.parse(s.json) as StopDetail) : null;
      } catch {
        station = null;
      }
      return {
        stop_id: id,
        stop_name: station?.name ?? id,
        stop_lat: station?.lat ?? null,
        stop_lon: station?.lon ?? null,
        wheelchair_boarding: station?.wheelchairBoarding ?? null,
      };
    });
    if (stops.length)
      out.push({ afterStopSequence: served[i].stop_sequence, stops });
  }
  return json(out);
}

// ─── Next departures at a stop (schedule) ───────────────────────────────────────
// A service_id runs on a date per its calendar weekday mask and validity window, overridden by
// calendar_dates; times can exceed 24:00, putting after-midnight trips on the previous service date. So a
// board considers today's services plus yesterday's ≥ 24:00 tail.

const MELB_TZ = "Australia/Melbourne";
const DAY_SECS = 86_400;
type MelbParts = {
  dateStr: string;
  sec: number;
  /** Mon=0 … Sun=6: a bit index into calendar.days, matching the client's `days & (1 << weekday)`. */
  weekday: number;
};

const dayBit = (jsDay: number): number => (jsDay + 6) % 7;

// Built once: constructing an Intl.DateTimeFormat costs 29 µs against 3 µs per call, and constructing per
// call was 2.7 s of a 19 s tram sweep.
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
    weekday: dayBit(wd),
  };
}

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

// service_ids running on a date, keyed `feed|service_id` (ids repeat across feeds): calendar weekday and
// validity window, then calendar_dates (1 adds, 2 removes). Memoised per day — re-deriving it was 4.8 s of a
// 19 s tram sweep — so the returned Set is shared and must be treated as read-only.
function activeServices(dateStr: string, weekday: number): Set<string> {
  const key = `active-services:v2:${dateStr}|${weekday}`;
  const hit = cache.get(key) as Set<string> | null;
  if (hit) return hit;
  const db = getDb();
  const active = new Set<string>();
  for (const r of db
    .prepare(
      `SELECT feed, service_id FROM calendar
       WHERE (days & ?) != 0 AND start_date <= ? AND end_date >= ?`,
    )
    .all(1 << weekday, dateStr, dateStr) as Array<{
    feed: string;
    service_id: string;
  }>) {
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
  cache.put(key, active, untilDayEnds());
  return active;
}

type StopTimeRow = {
  arr: string | null;
  dep: string | null;
  direction_id: number | null;
  feed: string; // GTFS feed-folder id (disambiguates service_ids across feeds) — NOT a mode Feed
  first_dep: string | null;
  last_arr: string | null;
  max_seq: number | null; // the trip's final stop_sequence — equal ⇒ terminus (drop-off only)
  route_id: string;
  route_type: number | null;
  seq: number | null;
  service_id: string | null;
  sh: string | null;
  shape_id: string | null;
  short_name: string | null;
  th: string | null;
  trip_id: string;
};

/** route_ids that never depart from this stop: every one of their trips calling here terminates here. A
 *  TramTracker row has no trip to ask, and boards built from the sweep's plans run to the end of a tram's
 *  run, which put arrivals under Departures at stop 46874 (Waterfront City). Per route, because a stop can
 *  end one route and be a through stop for another (Flinders Street platform 1). Cached for the day. */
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
  cache.put(key, out, untilDayEnds());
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

  // The scheduled platform for every row; PTV's live platform_number overrides it later.
  const platform = getStopPlatform(stopId);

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
              t.direction_id AS direction_id, t.shape_id AS shape_id, r.route_type AS route_type, json_extract(r.json, '$.route_short_name') AS short_name
       FROM stop_times st
       JOIN trips t ON t.trip_id = st.trip_id
       JOIN routes r ON r.route_id = t.route_id
       WHERE st.stop_id = ?`,
    )
    .all(stopId) as StopTimeRow[];

  // Two service-day frames: today, and yesterday's ≥ 24:00 tail. A trip belongs to exactly one.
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
      // The origin departure decides whether the service is running now (the SCHEDULED dot), as on Services.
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
        // A terminus call goes under Arrivals.
        dropOffOnly:
          row.seq != null && row.max_seq != null && row.seq === row.max_seq,
      });
      break;
    }
  }

  out.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  return out.slice(0, limit);
}

export type ShapeTrip = {
  destination: string; // headsign
  directionId: number | null;
  end?: string; // UTC ISO; bounds the running window
  /** The stop that time belongs to, so a live estimate for the same stop can sit beside it. */
  originStopId?: string | null;
  routeId?: string | null;
  /** UTC ISO of the first-stop departure, on the trip's own service day — what a Services row shows. GTFS-R
   *  has no equivalent: its start_time is unreliable for trams. */
  scheduled: string;
  serviceDate: string; // the GTFS service day this trip anchors to (YYYYMMDD)
  // Set for a block list, where consecutive trips can run different variants and lines.
  shapeId?: string | null;
  tripId: string;
  // Off-schedule or added: Services shows it UNSCHEDULED, not LIVE. Set by getTripOrigins.
  unscheduled?: boolean;
};

/** The service-day frame a run belongs to: the one whose window contains `nowSec`, else the nearest. Taking
 *  the first active frame stamped after-midnight trips a day ahead — block 2721's 24:03 Cranbourne leg came
 *  back as the next day while the train was running it. Only the ≥ 24:00 tail can match two frames. */
export function frameForRun<T extends { dateStr: string; offsetSec: number }>(
  candidates: readonly T[],
  sec: number,
  endSec: number | null,
  nowSec: number,
): T | undefined {
  return (
    candidates.find((frame) => {
      const start = sec - frame.offsetSec;
      const end = (endSec ?? sec) - frame.offsetSec;
      return nowSec >= start && nowSec <= end;
    }) ??
    candidates.reduce<T | undefined>(
      (best, frame) =>
        best === undefined ||
        Math.abs(nowSec - (sec - frame.offsetSec)) <
          Math.abs(nowSec - (sec - best.offsetSec))
          ? frame
          : best,
      undefined,
    )
  );
}

// Today's trips on a variant, past and upcoming (the client greys the past), with the same service-day
// handling as getStopDepartures.
export function getShapeTrips(
  shapeIdOrIds: string | string[],
  opts: { limit?: number; now?: Date } = {},
): ShapeTrip[] {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 200;

  const today = melbParts(now);
  const yesterday = melbParts(new Date(now.getTime() - DAY_SECS * 1000));

  // Each shape expands to every shape sharing its (route, direction, pattern): PTV reissues geometry per
  // service period, and today's trips often run a different reissue than the one passed in.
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
    const frame = frameForRun(
      frames.filter(
        (candidate) =>
          candidate.services.has(key) && sec - candidate.offsetSec >= 0,
      ),
      sec,
      endSec,
      today.sec,
    );
    if (frame) {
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
        // Each trip's own shape, so a row shows its own variant icon (82 vs 82a).
        shapeId: row.shape_id,
      });
    }
  }
  out.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  return out.slice(0, limit);
}

// The trips in the same block — the ones no other vehicle can be running. Empty when the trip has no block
// (trams, buses).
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

/** A trip's first departure in seconds into its own service day (25:44, not 01:44). Cached, since the sweep
 *  asks about the same trips every cycle. */
const firstDepartureCache = processShared(
  "util:v1",
  "firstDepartureCache",
  () => new Map<string, number | null>(),
);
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

/** Whether the trip departs more than `slackMs` after `at`, compared on the local clock modulo the day: a
 *  trip stated 25:44 departs at 01:44 tonight, and resolving it to a service date instead read late-night
 *  trips as a day away (dropping 51 of 63 trams' trips). False when the trip has no stop_times. */
export function tripStartsAfter(
  tripId: string,
  at: number,
  slackMs: number,
): boolean {
  const first = firstDepartureSec(tripId);
  if (first == null) return false;
  const parts = melbParts(new Date(at));
  const nowSec = parts.sec;
  // The short way round the clock: 23 hours "ahead" is an hour ago.
  const delta =
    ((((first % DAY_SECS) - nowSec + DAY_SECS / 2 + DAY_SECS) % DAY_SECS) -
      DAY_SECS / 2) *
    1000;
  return delta > slackMs;
}

/** /api/trips by trip_id, block_id (a run chain, in order), route_id or shape_id. All GET: the client
 *  chunks the ids, so a long list can't 431. Returns data rather than a Response, because the route handler
 *  folds the archive fallbacks in first. Each trip carries its own timing (origin, its stop, and end). */
export async function buildTrips(request: Request): Promise<Trip[]> {
  const { searchParams } = new URL(request.url);
  const list = (name: string) =>
    (searchParams.get(name) ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);

  let tripIds = list("trip_id");
  const blockIds = list("block_id");
  const routeIds = list("route_id");
  const shapeIds = list("shape_id");

  if (blockIds.length) {
    const rows = getDb()
      .prepare(
        `SELECT trip_id FROM trips WHERE block_id IN (${blockIds.map(() => "?").join(",")})`,
      )
      .all(...blockIds) as { trip_id: string }[];
    tripIds = [...tripIds, ...rows.map((row) => row.trip_id)];
  }
  if (routeIds.length) {
    // Bounded, unlike the others: a route's trips are its whole timetable (route 58 has 3,156), so this is
    // today's service, in departure order, capped.
    const rows = getDb()
      .prepare(
        `SELECT shape_id FROM shapes WHERE route_id IN (${routeIds.map(() => "?").join(",")})
           AND shape_id IS NOT NULL`,
      )
      .all(...routeIds) as { shape_id: string }[];
    tripIds = [
      ...tripIds,
      ...getShapeTrips(
        rows.map((row) => row.shape_id),
        { now: parseAt(searchParams.get("at")) ?? undefined },
      ).map((trip) => trip.tripId),
    ];
  }
  if (shapeIds.length)
    tripIds = [
      ...tripIds,
      ...getShapeTrips(shapeIds).map((trip) => trip.tripId),
    ];

  const ids = [...new Set(tripIds)];
  if (ids.length === 0) return [];

  const identity = new Map<
    string,
    { blockId?: string; headsign?: string; serviceId?: string }
  >();
  for (const row of getDb()
    .prepare(
      `SELECT trip_id, block_id, headsign, service_id FROM trips
        WHERE trip_id IN (${ids.map(() => "?").join(",")})`,
    )
    .all(...ids) as {
    block_id: string | null;
    headsign: string | null;
    service_id: string | null;
    trip_id: string;
  }[])
    identity.set(row.trip_id, {
      blockId: row.block_id ?? undefined,
      headsign: (row.headsign ?? "").trim() || undefined,
      serviceId: row.service_id ?? undefined,
    });

  const trips: Trip[] = getTripOrigins(ids, {
    now: parseAt(searchParams.get("at")),
  }).map((origin) => ({
    id: origin.tripId,
    routeId: (origin.routeId ?? "") as RouteId,
    shapeId: origin.shapeId ?? undefined,
    directionId: (origin.directionId ?? undefined) as Trip["directionId"],
    headsign: origin.destination || identity.get(origin.tripId)?.headsign,
    blockId: identity.get(origin.tripId)?.blockId,
    serviceId: identity.get(origin.tripId)?.serviceId,
    scheduled: origin.scheduled,
    end: origin.end,
    serviceDate: origin.serviceDate,
    originStopId: origin.originStopId,
    unscheduled: origin.unscheduled,
  }));

  return trips;
}

/** /api/stop-times?trip_id=X, or ?shape_id=a,b for one merged variant (see getVariantStops). Skipped
 *  stations ride on the call they follow. */
export function buildStopTimes(request: Request): StopTime[] {
  const tripId = new URL(request.url).searchParams.get("trip_id");
  if (!tripId) return [];
  const calls = (
    getDb()
      .prepare(
        `SELECT stop_id, stop_sequence, arrival_time, departure_time
           FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence`,
      )
      .all(tripId) as {
      arrival_time: string | null;
      departure_time: string | null;
      stop_id: string;
      stop_sequence: number;
    }[]
  ).map((row): StopTime => ({
    stopId: row.stop_id,
    sequence: row.stop_sequence,
    arrival: row.arrival_time ?? undefined,
    departure: row.departure_time ?? undefined,
  }));
  const skips = skippedStops(tripId);
  if (skips.size)
    for (const call of calls) {
      const skipped = skips.get(call.sequence);
      if (skipped?.length) call.skipped = skipped;
    }
  return calls;
}

/** stop_sequence → the stations the trip runs past right after it, from the ingest-built skips table (ids
 *  are parent stations). */
function skippedStops(tripId: string): Map<number, string[]> {
  const db = getDb();
  const trip = db
    .prepare("SELECT route_id, direction_id FROM trips WHERE trip_id = ?")
    .get(tripId) as
    { direction_id: number | null; route_id: string } | undefined;
  const out = new Map<number, string[]>();
  if (!trip || trip.direction_id == null) return out;
  const served = db
    .prepare(
      "SELECT stop_id, stop_sequence FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence",
    )
    .all(tripId) as { stop_id: string; stop_sequence: number }[];
  if (served.length < 2) return out;
  const parentStmt = db.prepare(
    "SELECT parent_station FROM stops WHERE stop_id = ?",
  );
  const station = (id: string): string =>
    (parentStmt.get(id) as { parent_station: string | null } | undefined)
      ?.parent_station ?? id;
  const skipStmt = db.prepare(
    "SELECT skipped FROM skips WHERE route_id = ? AND direction = ? AND from_stop = ? AND to_stop = ?",
  );
  for (let index = 0; index < served.length - 1; index++) {
    const from = station(served[index].stop_id);
    const to = station(served[index + 1].stop_id);
    if (from === to) continue;
    const row = skipStmt.get(trip.route_id, trip.direction_id, from, to) as
      { skipped: string } | undefined;
    if (!row) continue;
    const ids = JSON.parse(row.skipped) as string[];
    if (ids.length) out.set(served[index].stop_sequence, ids);
  }
  return out;
}

export function getTripOrigins(
  tripIds: string[],
  opts: { now?: Date } = {},
): ShapeTrip[] {
  if (tripIds.length === 0) return [];
  const now = opts.now ?? new Date();
  const today = melbParts(now);
  const yesterday = melbParts(new Date(now.getTime() - DAY_SECS * 1000));
  // Yesterday's frame only counts its after-midnight tail, so a Saturday daytime service isn't "scheduled
  // today" just because Saturday is the previous service day.
  const frames = [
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
        (candidate) =>
          candidate.services.has(`${row.feed}|${row.service_id}`) &&
          sec - candidate.offsetSec >= 0,
      );
    // The service day the run is on, not today (see frameForRun), whether or not its service is active:
    // anchoring to today put the after-midnight tail a day out.
    const frame = frameForRun(frames, sec, endSec, today.sec);
    if (!frame) continue;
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
      unscheduled: !scheduled,
    });
  }
  return out;
}

// The trailing run number of a PTV trip_id ("01-TRN--4-T2-8455" → "8455"), which survives PTV's reissues
// and so makes a strong tie-breaker. Newer ids append the service date ("…_Hurstbridge_7755_20260829"), and
// that has to be stripped first, or every trip that day shares one "run number".
const tripRunNumber = (tripId: string): string | null =>
  tripId.replace(/_\d{8}$/, "").match(/(\d+)$/)?.[1] ?? null;

// PTV's newer realtime trip_id wraps the static one and appends the date:
//   "vic:60409:_:R:aus._409_60-409--1-Sat11-2579_20260829" → "60-409--1-Sat11-2579"
// Accepted only when it names a trip we hold. Rail puts a run number there instead
// ("…_Hurstbridge_7755_20260829"), which falls through to resolveTripId's run-number match.
function embeddedTripId(tripId: string): string | null {
  const withoutDate = tripId.replace(/_\d{8}$/, "");
  if (withoutDate === tripId) return null;
  const cut = withoutDate.lastIndexOf("_");
  if (cut < 0) return null;
  const inner = withoutDate.slice(cut + 1);
  return inner && tripExists(inner) ? inner : null;
}

// Re-matches a vehicle stamped with an expired trip (PTV's V/Line realtime does this) to the active service
// it is actually running. Unscheduled trips only, and only a unique match is accepted; otherwise `tripId`
// comes back unchanged. Requires the same route (and feed), a first-stop departure equal to the realtime
// start_time, and a service active on start_date; ties go to direction, then run number.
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
  // First, and before the route guard: an embedded id is exact, and buses send routeId "".
  const embedded = embeddedTripId(tripId);
  if (embedded) return embedded;
  if (!routeId || !startTime || !startDate) return tripId;
  const db = getDb();

  const y = +startDate.slice(0, 4);
  const mo = +startDate.slice(4, 6);
  const d = +startDate.slice(6, 8);
  if (!y || !mo || !d) return tripId;
  const weekday = dayBit(new Date(Date.UTC(y, mo - 1, d)).getUTCDay());
  const active = activeServices(startDate, weekday);

  // Scheduled today: the 99% path, untouched.
  const orig = db
    .prepare("SELECT feed, service_id FROM trips WHERE trip_id = ?")
    .get(tripId) as { feed: string; service_id: string | null } | undefined;
  if (orig?.service_id && active.has(`${orig.feed}|${orig.service_id}`))
    return tripId;

  // Buses send the route short name ("456"), not a route_id; the trip_id's "<feed>-<number>" prefix picks
  // among its route_ids ("36-456" → 36-456-aus-1, not 53-456-aus-1).
  let routeIds: string[];
  if (db.prepare("SELECT 1 FROM routes WHERE route_id = ?").get(routeId)) {
    routeIds = [routeId];
  } else {
    routeIds = (
      db
        .prepare(`SELECT route_id FROM routes WHERE json_extract(json, '$.route_short_name') = ?`)
        .all(routeId) as Array<{ route_id: string }>
    ).map((r) => r.route_id);
    const prefix = tripId.match(/^(\d+-[^-]+)/)?.[1];
    if (prefix) {
      const byPrefix = routeIds.filter((r) => r.startsWith(prefix));
      if (byPrefix.length) routeIds = byPrefix;
    }
    if (routeIds.length === 0) return tripId;
  }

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
  // Nothing matched on time and service: the static calendar has expired and the departure been retimed.
  // The run number survives both, so match on it alone within the route — a unique hit only, since a wrong
  // trip (wrong stops, wrong shape) is worse than none.
  if (cands.length === 0) {
    const run = tripRunNumber(tripId);
    if (!run) return tripId;
    const byRun = trips.filter(
      (t) => t.trip_id !== tripId && tripRunNumber(t.trip_id) === run,
    );
    return byRun.length === 1 ? byRun[0].trip_id : tripId;
  }

  if (directionId != null && cands.some((t) => t.direction_id === directionId))
    cands = cands.filter((t) => t.direction_id === directionId);
  if (cands.length > 1) {
    const run = tripRunNumber(tripId);
    const byRun = run
      ? cands.filter((t) => tripRunNumber(t.trip_id) === run)
      : [];
    if (byRun.length >= 1) cands = byRun;
  }

  return cands.length === 1 ? cands[0].trip_id : tripId;
}

// ─── Match a tram to its scheduled variant from its TramTracker run ──────────────
// For a tram whose trip_id is missing from the static feed, or whose realtime start_time is off:
// TramTracker's remaining stops identify the variant whose pattern contains them and ends at the same
// terminus.
type TramVariant = {
  direction: number;
  isMain: boolean;
  pattern: number;
  shapeId: string;
  stops: string[]; // ordered GTFS stop_ids
  tripId: string; // a representative active trip of the variant (drives the timeline)
  trips: number; // active-today trip count — the tie-break when no hit is is_main (weekends)
};

// A day's services plus the previous day's after-midnight tail, cached per date. A replay passes its own
// `at`.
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
  cache.put(key, s, untilDayEnds());
  return s;
}

// route_id → its tram variants, one per stop pattern, cached per Melbourne date. `activeOnly` false indexes
// the whole catalogue instead of today's services: an unscheduled short working (route 6's to Moreland
// Rd/Holmes St, whose services had expired) has a pattern GTFS knows but no timetable today, and its
// geometry is still right. `at` matters for replays, which were otherwise scored against today's services.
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
  // A pattern is main if ANY of its shapes is kind=default — PTV flags only the canonical reissue, so
  // iteration order used to decide it, which left route 58's main pattern flagged non-main.
  const mainKeys = new Set<string>();
  for (const row of db
    .prepare(
      `SELECT sh.route_id AS rid, sh.direction AS dir, sh.pattern AS pat
       FROM shapes sh JOIN routes r ON r.route_id = sh.route_id
       WHERE r.route_type = 0 AND sh.kind = 'default'`,
    )
    .all() as Array<{ dir: number; pat: number; rid: string }>) {
    mainKeys.add(`${row.rid}|${row.dir}|${row.pat}`);
  }
  // Default shapes first, so a pattern's representative is the geometry the map should draw.
  for (const row of db
    .prepare(
      `SELECT t.trip_id AS tid, t.shape_id AS sid, t.feed AS feed, t.service_id AS svc,
              sh.direction AS dir, sh.route_id AS rid, sh.pattern AS pat
       FROM trips t JOIN shapes sh ON sh.shape_id = t.shape_id
       JOIN routes r ON r.route_id = sh.route_id
       WHERE r.route_type = 0 AND sh.kind IS NOT NULL
         AND t.shape_id IS NOT NULL AND t.shape_id != ''
       ORDER BY (sh.kind = 'default') DESC`,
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
  cache.put(key, idx, untilDayEnds());
  return idx;
}

export function tripExists(tripId: string): boolean {
  return !!getDb()
    .prepare("SELECT 1 FROM trips WHERE trip_id = ? LIMIT 1")
    .get(tripId);
}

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

// How far from now a scheduled trip may be and still be this run. Unbounded, the nearest trip won however
// far off: tram 2072 got a Mon–Thu service that had ended the day before, 28.8 hours out. Over 173 matched
// trams, 149 were within 15 minutes and the rest began at 6.9 hours, so three hours sits in that gap. With
// nothing inside it, the representative trip stands at an infinite delta.
const MATCH_HORIZON_MS = 3 * 60 * 60 * 1000;

// Whether `hay` contains every group of `needle` in order, gaps allowed. A subsequence, because TramTracker
// lists the stops a tram will serve while a GTFS pattern lists every stop on the line. A group holds stops
// predicted for the same minute, which may appear in any order among themselves.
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

// Every stop any variant of a route+direction serves, today and in the catalogue: "could this run call
// here at all". Turnbacks carry a stop record per direction (route 19's Brunswick Rd/Sydney Rd #19 is 16728
// outbound, 17327 inbound) and TramTracker boards both, so this says which one is on the run. A null
// direction (the City Circle) unions both.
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
  cache.put(key, out, untilDayEnds());
  return out;
}

// A tram's variant AND a trip to read times from, matched from its live TramTracker stops. They can
// differ: a catalogue variant's own trips have all expired, so its times come from today's trip on the
// same route+direction — the map takes the shape, Services and the timeline the trip. Null without a
// confident match. The tram's last stop must be the variant's terminus, and the trip is the one whose
// scheduled time at the tram's next stop is closest to the prediction there.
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

/** The same match with trip candidates ranked: two trams could claim one trip (16 did), and the sweep
 *  resolves that fleet-wide (see assignTramTrips), which needs each tram's second choice. */
export function matchTramTrip(
  routeId: string | null | undefined,
  up: boolean,
  ttStops: { estimated: string; stopId: string }[],
  opts: {
    /** The instant to resolve service days against. A replay passes its own; without it, one four days back
     *  matched 0 of 276 trams. */
    at?: number;
    minStops?: number;
    /** Every stop any tram of this route+direction is predicted at now. Ranks the line to draw, never the trip. */
    servedNow?: Set<string>;
  } = {},
): {
  candidates: {
    deltaMs: number;
    /** The service day (YYYYMMDD) the times anchor to; null only for the representative-trip fallback. */
    serviceDate: string | null;
    tripId: string;
  }[];
  // How many of the tram's stops the pattern had to contain, i.e. the evidence the match rests on.
  planStops: number;
  /** scoreAhead + scoreBehind. May be negative, since only the ahead half rejects; null when nothing scored. */
  score: number | null;
  /** +1 per stop from the tram's next one on that TramTracker predicts, −1 per one it doesn't. Never
   *  negative: that is the rejection rule. */
  scoreAhead: number | null;
  /** The same over the stops behind the tram, from the last prediction TramTracker gave for each. Goes
   *  negative for a run we didn't watch from its start, and only ranks. */
  scoreBehind: number | null;
  /** The highest-scoring variant's shape, the one to draw. Null when every variant has stops ahead that
   *  TramTracker says the tram won't call at. */
  shapeId: string | null;
  // Whether the pattern came from today's timetable or the whole catalogue, for the debug panel.
  tier: "today" | "catalogue";
} | null {
  const { minStops = 3, at, servedNow } = opts;
  if (!routeId || ttStops.length < minStops) return null;
  const dir = up ? 1 : 0;

  // Drop stops no variant of this route+direction serves, such as a turnback's twin record (see
  // tramRouteStops). containsInOrder needs every group consumed, so one such stop rejected the variant the
  // tram was running: 35 trams carried one, and 16 fell back to the weaker stop+time match.
  const servedByRoute = tramRouteStops(routeId, dir, at);
  if (servedByRoute.size > 0) {
    const served = ttStops.filter((stop) => servedByRoute.has(stop.stopId));
    // Only when something survives, so this can't turn a match into nothing.
    if (served.length >= minStops) ttStops = served;
  }
  const stopIds = ttStops.map((s) => s.stopId);

  // Stops TramTracker predicts for the same minute carry no order, and on four pairs its order is wrong — its
  // names are transposed against its coordinates (StopNo 2071/2072 at St Kilda, and on routes 67 and 72). So
  // equal-minute stops match as an unordered group: by minute rather than exact timestamp (tram 2119 failed on
  // two stops 3 s apart), each group spanning at most one quantum from its own first stop.
  const groups: string[][] = [];
  let previousAt = -Infinity;
  for (const stop of ttStops) {
    const at = Date.parse(stop.estimated);
    if (groups.length > 0 && at - previousAt < ETA_QUANTUM_MS)
      groups[groups.length - 1].push(stop.stopId);
    else groups.push([stop.stopId]);
    previousAt = at;
  }
  // The run must end where the variant does — under a tie, somewhere in the final group.
  const lastGroup = new Set(groups[groups.length - 1]);

  // Variants the tram's stops fit: contained in order and ending where the tram ends, so a short working
  // can't match the full pattern it is part of.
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
    // is_main marks only the weekday pattern, so on weekends fall back to the dominant service (≥ 2× the
    // runner-up's trips).
    const sorted = [...hits].sort((a, b) => b.trips - a.trips);
    return sorted[0].trips >= 2 * (sorted[1]?.trips ?? 0) ? sorted[0] : null;
  };

  // Today's services first, and the catalogue only when nothing scheduled fits — except that, when the run's
  // start is known, a variant beginning exactly where the tram began beats a scheduled one that merely
  // contains it (route 58's Peel St works pattern exists only in expired service periods).
  //
  // Variants are SCORED: +1 per variant stop TramTracker mentioned, −1 per one it didn't, which separates a
  // short working from the full pattern containing it (58's works pattern 30, the full route 7). Two halves,
  // split at the tram's next stop:
  //  · AHEAD is complete (the per-tram endpoint lists every stop left), so below zero rejects a variant.
  //  · BEHIND is only as complete as our watching, so it only ranks, and only from the first stop we hold
  //    anything for — counting unwatched stops made longer variants lose by length alone (tram 6093).
  // The total ranks the survivors and may go negative. Split at the instant asked about, not the wall clock:
  // a replay otherwise put every stop behind and switched rejection off.
  const nowMs = at ?? Date.now();
  const ahead = new Set(
    ttStops
      .filter((stop) => Date.parse(stop.estimated) >= nowMs)
      .map((stop) => stop.stopId),
  );
  const scoreOf = (variant: TramVariant) => {
    const mentioned = new Set(stopIds);
    // The ahead half starts at the variant's first stop TramTracker still predicts; with none, it is all behind
    // and can't reject.
    let boundary = variant.stops.findIndex((stop) => ahead.has(stop));
    if (boundary < 0) boundary = variant.stops.length;
    // ...and scoring starts where our watching does. Tram 3008's eight stops were the last nine of both route
    // 109's short working and its main pattern; unwatched stops gave the short one a 27-point win and a trip
    // 95 minutes off.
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
  // ...and the variant to DRAW, which can differ. Unwatched head stops say nothing about which service this is,
  // but through the rest of the fleet they can say where it goes: a head stop no tram on this leg is predicted
  // at (`servedNow`) is dead, and the line ranks on the score less its dead head. Route 58 inbound under the
  // Peel St works: the main's head had 24 stops no inbound 58 was predicted at, so the 26-stop working is drawn
  // while the trip still comes from the main. Route 96 outbound: every head stop was served by other 96s, so
  // nothing was penalised and the main won. With no `servedNow`, the line follows the trip.
  const drawn = rank((hit) => hit.total - hit.deadHead);
  const scheduledPick = scored
    ? scored.today
      ? scored.v
      : null
    : choose(tramVariantIndex(true, at));
  const pick =
    scored?.v ?? scheduledPick ?? choose(tramVariantIndex(false, at));
  if (!pick) return null;
  // A catalogue pick isn't running today, so its times come from any trip on this route+direction that is
  // (one route 58 tram otherwise got a 05:22 trip from nine days earlier). Trip and shape then describe
  // different patterns on purpose.
  const fromCatalogue = scored ? !scored.today : !scheduledPick;
  // No variant survived the ahead half, so none is the pattern being run: no shape, and the caller falls back
  // to the trip's shape, then the route's main. The trip still stands — it's matched on times at a stop we're
  // sure of.
  const shapeId = scored ? (drawn ?? scored).v.shapeId : null;

  // The variant's active trip whose scheduled arrival at the tram's next stop is closest to the prediction in
  // ABSOLUTE time: minute-of-day can't tell Saturday's 13:08 (yesterday's frame) from Sunday's. With no
  // candidate the index's representative stands — right shape, times from an expired day — which is
  // acceptable because the timeline overlays live times on it.
  const db = getDb();
  const frames = serviceDayFrames(at);
  const refStop = stopIds[0];
  const refInstant = new Date(ttStops[0].estimated).getTime();
  const trips = db
    .prepare(
      // A join, not a correlated subquery: the subquery sought stop_times by stop (thousands of rows) once per
      // trip, which took seconds on busy routes; the join seeks by trip_id.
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

/** An instant's two candidate service days: its own, and the previous one, whose ≥ 24:00 tail is still
 *  running. Takes an anchor so an archived sweep resolves against the days it ran on. */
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

// A route's calls at a stop today as real instants, cached for the day: resolving them per query made one
// stop board cost 780 ms (now ~1 ms).
function serviceCallsAt(
  routeId: string,
  gtfsStopId: string,
  at?: number,
): ServiceCall[] {
  // The anchor is in the key, so a replay's service days can't be served to the live board.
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
  cache.put(key, calls, untilDayEnds());
  return calls;
}

/** Each tram route's default shape per direction, for the debug sweep-stop overlay, which numbers stops by
 *  this pattern (what a rider sees) rather than by TramTracker's own list. */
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
        WHERE sh.kind = 'default' AND r.route_type = 0 AND sh.direction IS NOT NULL`,
    )
    .all() as { direction: number; shapeId: string; shortName: string }[];
  cache.put(key, rows, ONE_DAY);
  return rows;
}

/** One row per stopping pattern in a direction, the busiest shape standing for it, for the debug
 *  trip-assignment view. Cached for the day. */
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
  const shapeRows = getDb()
    .prepare(
      `SELECT pattern, shape_id AS shapeId, trip_id AS tripId, headsign, kind,
              (kind = 'default') AS isMain
         FROM shapes
        WHERE route_id = ? AND direction = ? AND pattern >= 0
        ORDER BY pattern`,
    )
    .all(routeId, direction) as {
    headsign: string | null;
    isMain: number;
    kind: string | null;
    pattern: number;
    shapeId: string;
    tripId: string;
  }[];
  // From the day-cached map: as a LEFT JOIN this took each of 2,014 calls from 0.2 to 67 ms.
  const tripsByPattern = patternTripCounts();
  const rows = shapeRows
    .map((r) => ({ ...r, patTrips: tripsByPattern.get(r.pattern) ?? 0 }))
    .sort((a, b) => a.pattern - b.pattern || b.patTrips - a.patTrips);
  // isMain is ORed across a pattern's reissues: the flag sits on one shape, and reading it off whichever
  // reissue sorted first left route 86 with no main variant at all.
  const out: ReturnType<typeof getRouteVariants> = [];
  const index = new Map<number, number>();
  for (const row of rows) {
    const at = index.get(row.pattern);
    if (at != null) {
      // The main reissue also becomes the representative, so callers get the current period's shape and trip.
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
      kind: row.kind ?? ShapeKind.Alternative,
      isMain: !!row.isMain,
      patTrips: row.patTrips,
    });
  }
  cache.put(key, out, untilDayEnds());
  return out;
}

/** A trip's stops with GTFS local departure times ("HH:MM:SS", may exceed 24 h), cached for the day — for
 *  projecting a run the tram hasn't started from the one stop TramTracker predicts. */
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
  cache.put(key, out, untilDayEnds());
  return out;
}

/** The stop pattern a trip belongs to, via its shape — to check that a tram's trip and drawn shape describe
 *  the same variant, which a catalogue match can leave disagreeing. */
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
  cache.put(key, { pattern }, untilDayEnds());
  return pattern;
}

export function shapeIdForTrip(tripId: string): string | null {
  const key = `trip-shape:v1:${melbParts(new Date()).dateStr}:${tripId}`;
  const hit = cache.get(key) as { shapeId: string | null } | null;
  if (hit) return hit.shapeId;
  const row = getDb()
    .prepare("SELECT shape_id FROM trips WHERE trip_id = ?")
    .get(tripId) as { shape_id: string | null } | undefined;
  const shapeId = row?.shape_id ?? null;
  cache.put(key, { shapeId }, untilDayEnds());
  return shapeId;
}

/** The shape for a tram assigned a trip: the trip's own, when it names the same pattern as the scored shape.
 *  That settles the reissue case — PTV files one variant under many shape_ids, so tram 6063 read
 *  3-30-vpt-9.2.H from the map and 3-30-vpt-8.2.H from its service (110 trams, never a geometry change).
 *  Where the two name different patterns the scored line stands: matchTramTrip picks line and clock
 *  separately on purpose, and handing the shape to the trip drew route 58's tram 6089 over 23 stops the
 *  replacement buses were covering. */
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

export function pickCoherentShape(
  scoredShapeId: string | null,
  tripShapeId: string | null,
  samePattern: boolean,
): string | null {
  if (!scoredShapeId) return tripShapeId;
  return samePattern && tripShapeId ? tripShapeId : scoredShapeId;
}

export function patternForShape(shapeId: string): number | null {
  const key = `shape-pattern:v1:${melbParts(new Date()).dateStr}:${shapeId}`;
  const hit = cache.get(key) as { pattern: number | null } | null;
  if (hit) return hit.pattern;
  const row = getDb()
    .prepare("SELECT pattern FROM shapes WHERE shape_id = ?")
    .get(shapeId) as { pattern: number | null } | undefined;
  const pattern = row?.pattern ?? null;
  cache.put(key, { pattern }, untilDayEnds());
  return pattern;
}

// stop_id → 0-based position, cached for the day: the sweep asks it of every placed tram, to tell one lap of
// a loop from the next.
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
  cache.put(key, order, untilDayEnds());
  return order;
}

/** stop_id → stop_name, day-cached, for recognising two stop records as one place (the debug chart's axis). */
export function getStopNames(): Map<string, string> {
  const key = `stop-names:v1:${melbParts(new Date()).dateStr}`;
  const hit = cache.get(key) as Map<string, string> | null;
  if (hit) return hit;
  const out = new Map<string, string>();
  for (const row of getDb()
    .prepare("SELECT stop_id, json FROM stops")
    .iterate()) {
    const { stop_id, json } = row as { json: string; stop_id: string };
    const { name } = JSON.parse(json) as Stop;
    if (name) out.set(stop_id, name);
  }
  cache.put(key, out, untilDayEnds());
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
    const parsed = JSON.parse(json) as Stop;
    if (parsed.lat != null && parsed.lon != null)
      out.set(stop_id, { lat: parsed.lat, lon: parsed.lon });
  }
  cache.put(key, out, untilDayEnds());
  return out;
}

/** The GTFS trip behind a sighted future service: today's trip on that route calling at `gtfsStopId` near
 *  `atIso`. A board sighting carries no trip id, so this is what makes an upcoming service selectable.
 *  `toleranceMs` rejects a lone distant candidate. */
export function matchTramServiceTrip(
  routeId: string,
  gtfsStopId: string,
  atIso: string,
  {
    toleranceMs = 10 * 60 * 1000,
    at,
  }: { at?: number; toleranceMs?: number } = {},
): {
  // Lets a caller resolving many runs settle the closest fits first and hand out each trip once.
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

/** The same match ranked, closest first: a tram that loses its best trip needs its second choice. 2 of 5
 *  City Circle trams were ending up with none (tram 1010 lost its trip to 959, a 72 s better fit). */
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

// The id the departures board fetches PTV estimates by; null means schedule-only. Derived at ingest
// (scripts/build-stop-fields.ts).
export function getStopPtvId(stopId: string): number | null {
  const row = getDb()
    .prepare(
      "SELECT json_extract(json, '$.ptvId') AS ptv_id FROM stops WHERE stop_id = ?",
    )
    .get(stopId) as { ptv_id: number | null } | undefined;
  return row?.ptv_id ?? null;
}

// The scheduled platform for every service from this stop (each metro platform is its own stop); PTV's live
// platform_number overrides it. Non-numeric codes such as "Replacement bus" are ignored.
export function getStopPlatform(stopId: string): string | null {
  const row = getDb()
    .prepare("SELECT json FROM stops WHERE stop_id = ?")
    .get(stopId) as { json: string } | undefined;
  if (!row) return null;
  const code = String((JSON.parse(row.json) as Stop).platformCode ?? "").trim();
  return /^\d+[A-Za-z]?$/.test(code) ? code : null;
}

// A rail platform's numeric-platform siblings under the same parent station, itself included. A station's
// platforms share one PTV id, so the per-platform board unions these and re-buckets by PTV's live platform
// (a train scheduled at P1 but moved to P2 belongs on P2).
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
        (JSON.parse(r.json) as Stop).platformCode ?? "",
      ).trim();
      return /^\d+[A-Za-z]?$/.test(code);
    })
    .map((r) => r.stop_id);
  return siblings.length > 0 ? siblings : [stopId];
}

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
    .prepare(`SELECT route_type, json_extract(json, '$.route_short_name') AS short_name FROM routes WHERE route_id = ?`)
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
    // The PTV run is bridged from the trip's own origin: a City Loop run's PTV "direction origin" (Southern
    // Cross) differs from where the GTFS trip starts (Flinders St), and matching there missed half of metro runs.
    originPtvId: firstStop?.stop_id ? getStopPtvId(firstStop.stop_id) : null,
    // For resolveRunPattern's coherence guard; stops with no PTV id don't take part.
    schedule: ptvScheduleForTrip(tripId),
  };
}

/** GTFS local times (may exceed 24 h) by PTV stop id, cached for the day. A loop visits a stop twice and
 *  keeps the later time, which the one caller, a median over the pattern, tolerates. */
function ptvScheduleForTrip(tripId: string): Map<number, string> {
  const key = `trip-ptv-schedule:v1:${melbParts(new Date()).dateStr}:${tripId}`;
  const hit = cache.get(key) as Map<number, string> | null;
  if (hit) return hit;
  const schedule = new Map<number, string>();
  for (const { stopId, time } of stopTimesForTrip(tripId)) {
    const ptvId = getStopPtvId(stopId);
    if (ptvId != null) schedule.set(ptvId, time);
  }
  cache.put(key, schedule, untilDayEnds());
  return schedule;
}

// PTV-run context from a route_id and run start time, for live trips absent from the static feed (V/Line
// regional). With no headsign, resolveRunPattern scans every direction and matches on the origin time.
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
    .prepare(`SELECT route_type, json_extract(json, '$.route_short_name') AS short_name FROM routes WHERE route_id = ?`)
    .get(routeId) as
    { route_type: number | null; short_name: string | null } | undefined;
  const routeNumber = route?.short_name ? String(route.short_name) : "";
  if (!routeNumber || !startTime) return null;
  return {
    routeNumber,
    headsign,
    startTime,
    routeType: route?.route_type ?? 3,
    // No static trip, so resolveRunPattern falls back to PTV's direction origin, with no timetable to check
    // the run against.
    originPtvId: null,
    schedule: new Map(),
  };
}

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  cache.clear();
  shapePathCache.clear();
  shapeGeomCache.clear();
  firstDepartureCache.clear();
});

// Sizes for /api/debug/memory.
registerCache("util", cache);
registerMap("util.shapePathCache", shapePathCache);
registerMap("util.shapeGeomCache", shapeGeomCache);
registerMap("util.firstDepartureCache", firstDepartureCache);
