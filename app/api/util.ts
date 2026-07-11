import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Stop } from "@/types/stops";
import { Trip } from "@/types/trips";
import { mkdir, readFile, writeFile } from "fs/promises";
import JSZip from "jszip";
import cache from "memory-cache";
import { tmpdir } from "os";
import { join } from "path";
import readline from "readline";
import { promisify } from "util";
import zlib from "zlib";
import { getKey, getTimestamp } from "../util";

const gzip = promisify(zlib.gzip);

export type Full = {
  routes: Route[];
  trips: Trip[];
  // Compact lossless encoding: { [shape_id]: [lat, lon, lat, lon, ...] }
  // Pre-sorted by sequence; avoids repeating field names for every point.
  shapes: Record<string, number[]>;
  stops: Stop[];
};

// Victoria publishes a single GTFS archive structured as a zip-of-zips, one
// nested `google_transit.zip` per transport mode (folder "3" = tram). We load
// EVERY mode and combine them into single bulk tables — routes/trips/shapes/
// stops each contain every mode — so the client fetches everything once and
// treats all modes identically. Each route is tagged with its feed folder.
// shape_stops + calendar are derived from the tram feed only (schedule/stop
// features are tram-only for now).
const GTFS_URL =
  process.env.PTV_GTFS_URL ?? "https://data.ptv.vic.gov.au/downloads/gtfs.zip";
const TRAM_ROUTE_TYPE = 0;
const FILES = ["routes", "trips", "shapes", "stops", "calendar", "calendar_dates"] as const;
type FileKey = (typeof FILES)[number];
const ONE_DAY = 86_400_000;

// ─── Calendar types (server-only) ────────────────────────────────────────────

type DayKey = "sunday" | "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday";
const DAY_KEYS: DayKey[] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

type CalendarEntry = {
  service_id: string;
  monday: number; tuesday: number; wednesday: number; thursday: number;
  friday: number; saturday: number; sunday: number;
  start_date: string; // YYYYMMDD
  end_date: string;
};

type CalendarDate = {
  service_id: string;
  date: string; // YYYYMMDD
  exception_type: number; // 1=added, 2=removed
};

// In-memory calendar state — restored from disk cache on startup.
let calendarEntries: CalendarEntry[] = [];
let calendarDateEntries: CalendarDate[] = [];

// ─── Disk cache ───────────────────────────────────────────────────────────────
// Persists across dev-server restarts. Each file is stored as the same
// gzip-compressed bytes the HTTP response sends, so loading from disk is a
// single readFile with no re-processing.

const CACHE_DIR = join(tmpdir(), "ptv-gtfs-all");
const META_FILE = join(CACHE_DIR, "meta.json");

async function diskCacheFresh(): Promise<boolean> {
  try {
    const { timestamp } = JSON.parse(await readFile(META_FILE, "utf8"));
    return Date.now() - timestamp < ONE_DAY;
  } catch {
    return false;
  }
}

async function fillFromDisk(): Promise<boolean> {
  if (!(await diskCacheFresh())) return false;
  try {
    for (const name of FILES) {
      cache.put(name, await readFile(join(CACHE_DIR, `${name}.gz`)), ONE_DAY);
    }
    // shape_stops is derived; a cache predating it throws here → treated as
    // stale, forcing a re-download that recomputes it.
    cache.put("shape_stops", await readFile(join(CACHE_DIR, "shape_stops.gz")), ONE_DAY);
    // Restore calendar module vars from the cached buffers
    calendarEntries = JSON.parse(zlib.gunzipSync(cache.get("calendar") as Buffer).toString()) as CalendarEntry[];
    calendarDateEntries = JSON.parse(zlib.gunzipSync(cache.get("calendar_dates") as Buffer).toString()) as CalendarDate[];
    console.info(getTimestamp(), "Tram GTFS loaded from disk cache");
    return true;
  } catch {
    return false;
  }
}

async function saveToDisk(bufs: Record<FileKey, Buffer>, shapeStops: Buffer): Promise<void> {
  await mkdir(CACHE_DIR, { recursive: true });
  for (const name of FILES) {
    await writeFile(join(CACHE_DIR, `${name}.gz`), bufs[name]);
  }
  await writeFile(join(CACHE_DIR, "shape_stops.gz"), shapeStops);
  await writeFile(META_FILE, JSON.stringify({ timestamp: Date.now() }));
}

// ─── Compact + deduped shape serialiser ───────────────────────────────────────
// PTV re-issues identical geometry under many shape_ids each service period, so
// most shapes are exact duplicates (Regional Train is ~97% dupes). We send each
// unique geometry once and map every shape_id to its index — fully lossless, and
// far smaller than gzip alone can achieve (duplicates sit beyond gzip's window):
//   { g: [ [lat, lon, ...], ... ],  s: { [shape_id]: geometryIndex } }
// Takes shape_id → flat [lat, lon, ...] coords (already sequence-ordered).
export async function gzipDedupedShapes(flat: Map<string, number[]>): Promise<Buffer> {
  const g: number[][] = [];
  const s: Record<string, number> = {};
  const byKey = new Map<string, number>();
  for (const [shapeId, coords] of flat) {
    const key = coords.join(",");
    let idx = byKey.get(key);
    if (idx === undefined) {
      idx = g.length;
      g.push(coords);
      byKey.set(key, idx);
    }
    s[shapeId] = idx;
  }
  return gzip(JSON.stringify({ g, s }));
}

export function gzipCompactShapes(shapes: Shape[]): Promise<Buffer> {
  const byId = new Map<string, Shape[]>();
  for (const s of shapes) {
    if (!byId.has(s.shape_id)) byId.set(s.shape_id, []);
    byId.get(s.shape_id)!.push(s);
  }
  const flat = new Map<string, number[]>();
  for (const [id, pts] of byId) {
    pts.sort((a, b) => (a.shape_pt_sequence ?? 0) - (b.shape_pt_sequence ?? 0));
    const coords: number[] = [];
    for (const p of pts) coords.push(p.shape_pt_lat, p.shape_pt_lon);
    flat.set(id, coords);
  }
  return gzipDedupedShapes(flat);
}

// ─── Active shape computation ─────────────────────────────────────────────────
// Determines which shape_ids have at least one scheduled trip for today
// (Melbourne time), based on calendar.txt + calendar_dates.txt exceptions.
// If no calendar data is available, all shapes are treated as active.

function computeActiveShapeIds(trips: Trip[]): string[] {
  if (calendarEntries.length === 0 && calendarDateEntries.length === 0) {
    return trips.filter((t) => t.shape_id).map((t) => t.shape_id!);
  }

  const melbNow = new Date(new Date().toLocaleString("en-US", { timeZone: "Australia/Melbourne" }));
  const dateStr = [
    melbNow.getFullYear(),
    String(melbNow.getMonth() + 1).padStart(2, "0"),
    String(melbNow.getDate()).padStart(2, "0"),
  ].join("");
  const todayKey = DAY_KEYS[melbNow.getDay()];

  const activeServiceIds = new Set<string>();
  for (const entry of calendarEntries) {
    if (entry.start_date <= dateStr && dateStr <= entry.end_date && entry[todayKey]) {
      activeServiceIds.add(entry.service_id);
    }
  }
  for (const ex of calendarDateEntries) {
    if (ex.date === dateStr) {
      if (ex.exception_type === 1) activeServiceIds.add(ex.service_id);
      else if (ex.exception_type === 2) activeServiceIds.delete(ex.service_id);
    }
  }

  const activeShapeIds = new Set<string>();
  for (const trip of trips) {
    if (trip.shape_id && activeServiceIds.has(trip.service_id)) {
      activeShapeIds.add(trip.shape_id);
    }
  }
  return [...activeShapeIds];
}

// ─── Shape → ordered stops ──────────────────────────────────────────────────
// stop_times.txt links trip_id → ordered stop_ids. All trips on a shape share
// the same stops, so we keep just the first trip encountered per shape and
// stream the file (it's ~340 MB) rather than materialising it. The result is a
// pure trips+stop_ids mapping: { [shape_id]: [stop_id, …] } in stop order.
async function buildShapeStops(feed: JSZip, trips: Trip[]): Promise<Record<string, string[]>> {
  const file = feed.file("stop_times.txt");
  if (!file) return {};

  const tripToShape = new Map<string, string>();
  for (const t of trips) if (t.trip_id && t.shape_id) tripToShape.set(t.trip_id, t.shape_id);

  const chosen = new Map<string, string>(); // shape_id → representative trip_id
  const acc = new Map<string, Array<[number, string]>>(); // shape_id → [seq, stop_id]

  const rl = readline.createInterface({ input: file.nodeStream("nodebuffer"), crlfDelay: Infinity });
  let iTrip = -1;
  let iStop = -1;
  let iSeq = -1;
  for await (const line of rl) {
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (iTrip === -1) {
      const h = cols.map((c) => c.replace(/^﻿/, "").trim());
      iTrip = h.indexOf("trip_id");
      iStop = h.indexOf("stop_id");
      iSeq = h.indexOf("stop_sequence");
      continue;
    }
    const tripId = cols[iTrip];
    const shapeId = tripToShape.get(tripId);
    if (!shapeId) continue;
    let rep = chosen.get(shapeId);
    if (rep === undefined) {
      rep = tripId;
      chosen.set(shapeId, tripId);
    }
    if (tripId !== rep) continue;
    let arr = acc.get(shapeId);
    if (!arr) {
      arr = [];
      acc.set(shapeId, arr);
    }
    arr.push([parseInt(cols[iSeq] || "0", 10), cols[iStop]]);
  }

  const out: Record<string, string[]> = {};
  for (const [shapeId, arr] of acc) {
    arr.sort((a, b) => a[0] - b[0]);
    out[shapeId] = arr.map(([, stopId]) => stopId);
  }
  return out;
}

// ─── Feed loading ─────────────────────────────────────────────────────────────

let pending: Promise<void> | null = null;

// Stream one feed's shapes.txt into a shared deduped accumulator: unique
// geometries go in `g`, and each shape_id maps to its index in `s`. shapes.txt
// is grouped by shape_id, so each shape is finalised as soon as the id changes —
// only one shape's points are held at a time (keeps memory tiny across feeds).
// No simplification here — full precision is sent to the client, which applies
// zoom-adaptive RDP at render time.
async function accumulateShapes(
  zip: JSZip,
  g: number[][],
  s: Record<string, number>,
  byKey: Map<string, number>,
): Promise<void> {
  const file = zip.file("shapes.txt");
  if (!file) return;
  const rl = readline.createInterface({ input: file.nodeStream("nodebuffer"), crlfDelay: Infinity });
  let iId = -1, iLat = -1, iLon = -1, iSeq = -1;
  let curId: string | null = null;
  let pts: Array<[number, number, number]> = []; // [seq, lat, lon] for the current shape

  const flush = () => {
    if (curId === null || pts.length === 0) return;
    pts.sort((a, b) => a[0] - b[0]);
    const coords: number[] = new Array(pts.length * 2);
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

  for await (const line of rl) {
    if (!line) continue;
    const cols = parseCsvLine(line);
    if (iId === -1) {
      const h = cols.map((c) => c.replace(/^﻿/, "").trim());
      iId = h.indexOf("shape_id");
      iLat = h.indexOf("shape_pt_lat");
      iLon = h.indexOf("shape_pt_lon");
      iSeq = h.indexOf("shape_pt_sequence");
      continue;
    }
    const id = cols[iId];
    if (!id) continue;
    if (id !== curId) {
      flush();
      curId = id;
    }
    pts.push([parseInt(cols[iSeq] || "0", 10), parseFloat(cols[iLat]), parseFloat(cols[iLon])]);
  }
  flush();
}

// Download the archive once and combine EVERY mode into single bulk tables.
async function loadAll(): Promise<void> {
  if (pending) { await pending; return; }

  pending = (async () => {
    const response = await fetch(GTFS_URL, { cache: "no-store", method: "GET" });
    console.info(getTimestamp(), "GET", response.status, GTFS_URL);
    if (!response.ok) throw new Error(`GTFS download failed: ${response.status}`);

    const outer = await new JSZip().loadAsync(await response.arrayBuffer());
    const folders = Object.keys(outer.files)
      .map((n) => /^([^/]+)\/google_transit\.zip$/.exec(n)?.[1])
      .filter((f): f is string => !!f)
      .sort((a, b) => Number(a) - Number(b));

    const allRoutes: Route[] = [];
    const allTrips: Trip[] = [];
    const stopsById = new Map<string, Stop>();
    const g: number[][] = [];
    const s: Record<string, number> = {};
    const byKey = new Map<string, number>();
    let tramZip: JSZip | null = null;
    // Feeds with a small enough route count to warrant building shape→stops.
    // Mirrors the client's AUTO_ENABLE_MAX_ROUTES threshold so every auto-
    // enabled mode's stop list is available (large bus feeds are excluded).
    const STOP_BUILD_MAX_ROUTES = 150;
    const smallFeedZips: JSZip[] = [];

    for (const folder of folders) {
      const zip = await new JSZip().loadAsync(await outer.file(`${folder}/google_transit.zip`)!.async("uint8array"));
      const routesFile = zip.file("routes.txt");
      if (!routesFile) continue;
      const routes = parseTable("routes", await routesFile.async("text")) as Route[];
      for (const r of routes) {
        r.feed = folder; // tag each route with its mode
        allRoutes.push(r);
      }
      if (routes.some((r) => r.route_type === TRAM_ROUTE_TYPE)) tramZip = zip;
      if (routes.length <= STOP_BUILD_MAX_ROUTES) smallFeedZips.push(zip);

      const tripsFile = zip.file("trips.txt");
      if (tripsFile) for (const t of parseTable("trips", await tripsFile.async("text")) as Trip[]) allTrips.push(t);
      const stopsFile = zip.file("stops.txt");
      if (stopsFile) for (const st of parseTable("stops", await stopsFile.async("text")) as Stop[]) {
        st.feed = folder;
        stopsById.set(st.stop_id, st);
      }

      await accumulateShapes(zip, g, s, byKey);
    }

    // Calendar comes from the tram feed.
    calendarEntries = [];
    calendarDateEntries = [];
    if (tramZip) {
      const cal = tramZip.file("calendar.txt");
      if (cal) calendarEntries = parseTable("calendar", await cal.async("text")) as CalendarEntry[];
      const cald = tramZip.file("calendar_dates.txt");
      if (cald) calendarDateEntries = parseTable("calendar_dates", await cald.async("text")) as CalendarDate[];
    }

    const bufs = {} as Record<FileKey, Buffer>;
    bufs.routes = await gzip(JSON.stringify(allRoutes));
    bufs.trips = await gzip(JSON.stringify(allTrips));
    bufs.stops = await gzip(JSON.stringify([...stopsById.values()]));
    bufs.shapes = await gzip(JSON.stringify({ g, s }));
    bufs.calendar = await gzip(JSON.stringify(calendarEntries));
    bufs.calendar_dates = await gzip(JSON.stringify(calendarDateEntries));
    for (const name of FILES) cache.put(name, bufs[name], ONE_DAY);

    // Shape → ordered stops for all auto-enabled feeds (≤ STOP_BUILD_MAX_ROUTES
    // routes). Streamed from stop_times.txt so memory stays flat across all feeds.
    const shapeStopsParts = await Promise.all(
      smallFeedZips.map((zip) => buildShapeStops(zip, allTrips))
    );
    const shapeStops = Object.assign({}, ...shapeStopsParts);
    const shapeStopsBuf = await gzip(JSON.stringify(shapeStops));
    cache.put("shape_stops", shapeStopsBuf, ONE_DAY);

    await saveToDisk(bufs, shapeStopsBuf).catch((err) =>
      console.warn(getTimestamp(), "Disk cache write failed:", err.message),
    );
    console.info(
      getTimestamp(),
      `Loaded ${folders.length} GTFS feeds — ${allRoutes.length} routes, ${allTrips.length} trips, ${g.length} unique shapes`,
    );
  })();

  try {
    await pending;
  } finally {
    pending = null;
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

async function ensureLoaded(): Promise<void> {
  if (!cache.get("trips")) {
    if (!(await fillFromDisk())) await loadAll();
  }
}

export async function getTramData(request: Request) {
  const key = getKey(request.url) as FileKey;

  let data = cache.get(key);
  if (!data && (await fillFromDisk())) data = cache.get(key);
  if (!data) {
    await loadAll();
    data = cache.get(key);
  }

  const empty = await gzip(key === "shapes" ? "{}" : "[]");
  const _response = respond(data ?? empty);
  console.info(getTimestamp(), request.method, _response.status, request.url);
  return _response;
}

export async function getActiveShapeData(request: Request) {
  await ensureLoaded();

  const tripsData = cache.get("trips") as Buffer | null;
  const trips = tripsData
    ? (JSON.parse(zlib.gunzipSync(tripsData).toString()) as Trip[])
    : [];

  const activeShapeIds = computeActiveShapeIds(trips);
  const body = await gzip(JSON.stringify(activeShapeIds));
  console.info(getTimestamp(), request.method, 200, request.url, `(${activeShapeIds.length} active shapes)`);
  return respond(body);
}

// { [shape_id]: [stop_id, …] } in stop order — each variant's stops, purely
// from trips + stop_times. Served gzipped like the other tables.
export async function getShapeStopsData(request: Request) {
  await ensureLoaded();
  const data = cache.get("shape_stops");
  const empty = await gzip("{}");
  console.info(getTimestamp(), request.method, 200, request.url);
  return respond(data ?? empty);
}

const respond = (body: BodyInit) =>
  new Response(body, {
    headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
  });

// ─── GTFS CSV parser ─────────────────────────────────────────────────────────

export function parseTable(name: FileKey, text: string): unknown[] {
  const data: unknown[] = [];
  let headers: (string | null)[] | null = null;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (headers === null) {
      headers = parseCsvLine(line).map((h) => h.replace(/^﻿/, "").trim());
      continue;
    }
    const datum = Object.create(null);
    const values = parseCsvLine(line);
    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (!h) continue;
      datum[h] = coerce(name, h, values[i]);
    }
    data.push(datum);
  }
  return data;
}

function coerce(name: FileKey, header: string, raw: string): unknown {
  const value = raw ?? "";
  switch (name) {
    case "routes":
      if (header === "route_type") return int(value);
      break;
    case "trips":
      if (header === "direction_id" || header === "wheelchair_accessible")
        return int(value);
      break;
    case "shapes":
      if (header === "shape_pt_lat" || header === "shape_pt_lon")
        return parseFloat(value);
      if (header === "shape_pt_sequence") return int(value);
      if (header === "shape_dist_traveled") return float(value);
      break;
    case "stops":
      if (header === "stop_lat" || header === "stop_lon") return float(value);
      if (header === "location_type" || header === "wheelchair_boarding")
        return int(value);
      break;
    case "calendar":
      if (["monday","tuesday","wednesday","thursday","friday","saturday","sunday"].includes(header))
        return int(value);
      break;
    case "calendar_dates":
      if (header === "exception_type") return int(value);
      break;
  }
  return value;
}

const int = (v: string) => (v === "" ? undefined : parseInt(v, 10));
const float = (v: string) => (v === "" ? undefined : parseFloat(v));

export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (c === "," && !quoted) {
      result.push(field.trim());
      field = "";
    } else field += c;
  }
  result.push(field.trim());
  return result;
}
