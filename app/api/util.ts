import { Route, Shape, Stop, StopTime, Trip } from "@/types/gtfs";
import { mkdir, readFile, unlink, writeFile } from "fs/promises";
import JSZip from "jszip";
import cache from "memory-cache";
import { tmpdir } from "os";
import { join } from "path";
import readline from "readline";
import { promisify } from "util";
import zlib from "zlib";
import { getTimestamp } from "../util";
import { Filename, parseCsvLine, parseTable } from "./parser";

const gzip = promisify(zlib.gzip);

// Victoria publishes a single GTFS archive structured as a zip-of-zips, one
// nested `google_transit.zip` per transport mode (folder "3" = tram). We load
// EVERY mode and combine them into single bulk tables — routes/trips/shapes/
// stops each contain every mode — so the client fetches everything once and
// treats all modes identically. Each route is tagged with its feed folder.
// shape_stops + calendar are derived from the tram feed only (schedule/stop
// features are tram-only for now).
const GTFS_URL = process.env.PTV_GTFS_URL ?? "https://data.ptv.vic.gov.au/downloads/gtfs.zip";
const TRAM_ROUTE_TYPE = 0;
const FILES = ["routes", "trips", "shapes", "stops", "calendar", "calendar_dates"] as const;

type FileKey = (typeof FILES)[number];
const ONE_DAY = 86_400_000;

// ─── Calendar types (server-only) ────────────────────────────────────────────

type DayKey = "sunday" | "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday";
const DAY_KEYS: DayKey[] = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

type CalendarEntry = {
  service_id: string;
  monday: number;
  tuesday: number;
  wednesday: number;
  thursday: number;
  friday: number;
  saturday: number;
  sunday: number;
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
// Increment when the shape_stops coverage or serialisation format changes so
// stale disk caches are automatically invalidated on next startup.
const CACHE_VERSION = 12;

// Compact stop-times index (tram feed only).
// Each value is pipe-separated stops: "seq,stop_id,dep_time|seq,stop_id,dep_time|..."
// Stored as strings rather than StopTime objects to minimise heap (~10× smaller).
let compactTripStops: Map<string, string> | null = null;
// Fast lookups for the PTV bridge: trip_id → Trip, route_id → Route.
let tripById: Map<string, Trip> | null = null;
let routeByRouteId: Map<string, Route> | null = null;

async function diskCacheFresh(): Promise<boolean> {
  try {
    const { timestamp, version } = JSON.parse(await readFile(META_FILE, "utf8"));
    return Date.now() - timestamp < ONE_DAY && version === CACHE_VERSION;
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
    cache.put("shape_stops", await readFile(join(CACHE_DIR, "shape_stops.gz")), ONE_DAY);
    const compactBuf = await readFile(join(CACHE_DIR, "compact-trips.gz"));
    const compactObj = JSON.parse(zlib.gunzipSync(compactBuf).toString()) as Record<string, string>;
    compactTripStops = new Map(Object.entries(compactObj));
    const trips = JSON.parse(zlib.gunzipSync(cache.get("trips") as Buffer).toString()) as Trip[];
    tripById = new Map(trips.map((t) => [t.trip_id, t]));
    const routes = JSON.parse(zlib.gunzipSync(cache.get("routes") as Buffer).toString()) as Route[];
    routeByRouteId = new Map(routes.map((r) => [r.route_id as string, r]));
    // Restore calendar module vars from the cached buffers
    calendarEntries = JSON.parse(zlib.gunzipSync(cache.get("calendar") as Buffer).toString()) as CalendarEntry[];
    calendarDateEntries = JSON.parse(
      zlib.gunzipSync(cache.get("calendar_dates") as Buffer).toString(),
    ) as CalendarDate[];
    console.info(getTimestamp(), "Tram GTFS loaded from disk cache");
    return true;
  } catch {
    return false;
  }
}

async function saveToDisk(bufs: Record<FileKey, Buffer>, shapeStops: Buffer, compactTrips?: Buffer): Promise<void> {
  await mkdir(CACHE_DIR, { recursive: true });
  for (const name of FILES) {
    await writeFile(join(CACHE_DIR, `${name}.gz`), bufs[name]);
  }
  await writeFile(join(CACHE_DIR, "shape_stops.gz"), shapeStops);
  if (compactTrips) await writeFile(join(CACHE_DIR, "compact-trips.gz"), compactTrips);
  await writeFile(META_FILE, JSON.stringify({ timestamp: Date.now(), version: CACHE_VERSION }));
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

// ─── Feed loading (legacy) ────────────────────────────────────────────────────
// loadAll() downloads the zip into memory and parses in one step. Kept for
// reference; new code uses downloadRawZip + parseRawZip below.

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
  let iId = -1,
    iLat = -1,
    iLon = -1,
    iSeq = -1;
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
  if (pending) {
    await pending;
    return;
  }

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

    for (const folder of folders) {
      const zip = await new JSZip().loadAsync(await outer.file(`${folder}/google_transit.zip`)!.async("uint8array"));
      const routesFile = zip.file("routes.txt");
      if (!routesFile) continue;
      const routes = parseTable(Filename.Routes, await routesFile.async("text")) as Route[];
      for (const r of routes) {
        allRoutes.push(r);
      }
      if (routes.some((r) => r.route_type === TRAM_ROUTE_TYPE)) tramZip = zip;

      const tripsFile = zip.file("trips.txt");
      if (tripsFile) {
        for (const t of parseTable(Filename.Trips, await tripsFile.async("text")) as Trip[]) {
          allTrips.push(t);
        }
      }
      const stopsFile = zip.file("stops.txt");
      if (stopsFile)
        for (const st of parseTable(Filename.Stops, await stopsFile.async("text")) as Stop[]) {
          stopsById.set(st.stop_id, st);
        }

      await accumulateShapes(zip, g, s, byKey);
    }

    // Calendar comes from the tram feed.
    calendarEntries = [];
    calendarDateEntries = [];
    if (tramZip) {
      const cal = tramZip.file("calendar.txt");
      if (cal) calendarEntries = parseTable(Filename.Calendar, await cal.async("text")) as CalendarEntry[];
      const cald = tramZip.file("calendar_dates.txt");
      if (cald) calendarDateEntries = parseTable(Filename.CalendarDates, await cald.async("text")) as CalendarDate[];
    }

    const bufs = {} as Record<FileKey, Buffer>;
    bufs.routes = await gzip(JSON.stringify(allRoutes));
    bufs.trips = await gzip(JSON.stringify(allTrips));
    bufs.stops = await gzip(JSON.stringify([...stopsById.values()]));
    bufs.shapes = await gzip(JSON.stringify({ g, s }));
    bufs.calendar = await gzip(JSON.stringify(calendarEntries));
    bufs.calendar_dates = await gzip(JSON.stringify(calendarDateEntries));
    for (const name of FILES) cache.put(name, bufs[name], ONE_DAY);

    const shapeStopsBuf = await gzip("{}");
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

// ─── New: explicit download → parse pipeline ─────────────────────────────────
// Two-step replacement for loadAll():
//   1. downloadRawZip  — fetch the zip to disk once; reuse on re-parse.
//   2. parseRawZip     — read from disk, iterate every numbered folder, append
//                        each file's rows into the shared per-filename table.
// ensureInitialized gates both steps behind a single shared promise so
// concurrent API calls that arrive while the parse is running all wait on the
// same work rather than launching duplicate downloads.

const RAW_ZIP_PATH = join(CACHE_DIR, "gtfs.zip");

// Saves the raw GTFS zip to CACHE_DIR/gtfs.zip if not already present (any
// non-empty file is reused — freshness for re-download is not checked here;
// bump CACHE_VERSION to force a full re-parse from a re-downloaded zip).
async function downloadRawZip(): Promise<string> {
  await mkdir(CACHE_DIR, { recursive: true });
  try {
    const existing = await readFile(RAW_ZIP_PATH);
    if (existing.length > 0) {
      console.info(getTimestamp(), "Re-using existing GTFS raw zip");
      return RAW_ZIP_PATH;
    }
  } catch {
    /* not on disk yet */
  }

  const response = await fetch(GTFS_URL, { cache: "no-store", method: "GET" });
  console.info(getTimestamp(), "GET", response.status, GTFS_URL);
  if (!response.ok) throw new Error(`GTFS download failed: ${response.status}`);
  const buf = Buffer.from(await response.arrayBuffer());
  await writeFile(RAW_ZIP_PATH, buf);
  console.info(getTimestamp(), `Downloaded GTFS raw zip — ${(buf.length / 1e6).toFixed(1)} MB`);
  return RAW_ZIP_PATH;
}

// The most common route_type in a feed folder, as a string. Used as the folder's
// canonical stop mode so a stop's mode set stays small (one entry per folder).
function modalRouteType(routes: Route[]): string {
  const counts = new Map<string, number>();
  for (const r of routes) {
    const k = String(r.route_type);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  let best = "";
  let bestN = -1;
  for (const [k, n] of counts) {
    if (n > bestN) {
      bestN = n;
      best = k;
    }
  }
  return best;
}

// Parses stop_times.txt for one feed folder, returning:
//   shapeStops   — shape_id → ordered stop_id[] (representative trip per shape)
//   compactStops — trip_id → "seq,stop_id,dep_time|..." compact string
// Called for every non-bus folder (inline in the loop while the zip is in scope).
// Folder 4 (bus, 565 MB stop_times) is the only one skipped to avoid OOM.
async function buildShapeStopsAndTimes(
  feed: JSZip,
  trips: Trip[],
): Promise<{ shapeStops: Record<string, string[]>; compactStops: Map<string, string> }> {
  const file = feed.file("stop_times.txt");
  if (!file) return { shapeStops: {}, compactStops: new Map() };

  const stopTimes = parseTable(Filename.StopTimes, await file.async("text")) as StopTime[];

  const tripToShape = new Map<string, string>();
  for (const t of trips) if (t.trip_id && t.shape_id) tripToShape.set(t.trip_id, t.shape_id);

  const chosen = new Map<string, string>();
  const shapeAcc = new Map<string, Array<[number, string]>>();
  const tripAcc = new Map<string, Array<[number, string, string]>>();

  for (const st of stopTimes) {
    const shapeId = tripToShape.get(st.trip_id);
    if (shapeId) {
      let rep = chosen.get(shapeId);
      if (rep === undefined) { rep = st.trip_id; chosen.set(shapeId, rep); }
      if (st.trip_id === rep) {
        let arr = shapeAcc.get(shapeId);
        if (!arr) { arr = []; shapeAcc.set(shapeId, arr); }
        arr.push([st.stop_sequence, st.stop_id ?? ""]);
      }
    }
    let arr = tripAcc.get(st.trip_id);
    if (!arr) { arr = []; tripAcc.set(st.trip_id, arr); }
    arr.push([st.stop_sequence, st.stop_id ?? "", st.departure_time ?? st.arrival_time ?? ""]);
  }

  const shapeStops: Record<string, string[]> = {};
  for (const [shapeId, arr] of shapeAcc) {
    arr.sort((a, b) => a[0] - b[0]);
    shapeStops[shapeId] = arr.map(([, id]) => id);
  }

  const compactStops = new Map<string, string>();
  for (const [tripId, arr] of tripAcc) {
    arr.sort((a, b) => a[0] - b[0]);
    compactStops.set(tripId, arr.map(([seq, sid, t]) => `${seq},${sid},${t}`).join("|"));
  }

  return { shapeStops, compactStops };
}

// Reads the zip-of-zips from zipPath, iterates every numbered folder, and
// appends each folder's file rows into the matching combined table. Each table
// is then gzip-serialised into the memory cache and written to disk.
async function parseRawZip(zipPath: string): Promise<void> {
  const outer = await new JSZip().loadAsync(await readFile(zipPath));
  const folders = Object.keys(outer.files)
    .map((n) => /^([^/]+)\/google_transit\.zip$/.exec(n)?.[1])
    .filter((f): f is string => !!f)
    .sort((a, b) => Number(a) - Number(b));

  const allRoutes: Route[] = [];
  const allTrips: Trip[] = [];
  const stopsById = new Map<string, Stop>();
  // stop_id → set of canonical modes (one per feed folder the stop appears in).
  // Rail interchanges appear in the regional + metro + interstate folders and so
  // accumulate multiple modes; this drives per-mode stop visibility on the map.
  const stopModes = new Map<string, Set<string>>();
  const g: number[][] = [];
  const s: Record<string, number> = {};
  const byKey = new Map<string, number>();
  let tramZip: JSZip | null = null;
  // Accumulated shape_stops and compact_stops from every non-bus folder.
  // Tram is also processed after the loop (tramZip kept) so its calender is
  // available; everything is merged before writing to cache.
  const allShapeStops: Record<string, string[]> = {};
  const allCompactStops = new Map<string, string>();

  for (const folder of folders) {
    const zip = await new JSZip().loadAsync(await outer.file(`${folder}/google_transit.zip`)!.async("uint8array"));

    // A folder maps to a single canonical mode (its most common route_type) —
    // e.g. folder 4 mixes metro bus + a few regional bus routes, both "bus".
    let isTramFolder = false;
    let folderMode = "";
    const routesFile = zip.file("routes.txt");
    if (routesFile) {
      const routes = parseTable(Filename.Routes, await routesFile.async("text")) as Route[];
      if (routes.some((r) => r.route_type === TRAM_ROUTE_TYPE)) { tramZip = zip; isTramFolder = true; }
      // Folder 11 is SkyBus — give it a synthetic feed key so it appears as its
      // own mode even though its route_type (3) is shared with metropolitan buses.
      folderMode = folder === "11" ? "skybus" : modalRouteType(routes);
      for (const r of routes) {
        r.feed = folderMode;
        allRoutes.push(r);
      }
    }

    const folderTrips: Trip[] = [];
    const tripsFile = zip.file("trips.txt");
    if (tripsFile) {
      const parsed = parseTable(Filename.Trips, await tripsFile.async("text")) as Trip[];
      for (const t of parsed) { allTrips.push(t); folderTrips.push(t); }
    }

    const stopsFile = zip.file("stops.txt");
    if (stopsFile) {
      for (const st of parseTable(Filename.Stops, await stopsFile.async("text")) as Stop[]) {
        st.feed = folder;
        stopsById.set(st.stop_id, st);
        if (folderMode) {
          let modes = stopModes.get(st.stop_id);
          if (!modes) stopModes.set(st.stop_id, (modes = new Set()));
          modes.add(folderMode);
        }
      }
    }

    await accumulateShapes(zip, g, s, byKey);

    // Build shape_stops + compact_stops for every non-bus folder inline (zip
    // still in scope). Tram is also processed after the loop to keep tramZip
    // available for calendar parsing. Folder 4 (bus, 565 MB stop_times) is
    // skipped to avoid OOM — bus stop/timeline highlighting is not supported.
    if (!isTramFolder && folder !== "4") {
      const folderResult = await buildShapeStopsAndTimes(zip, folderTrips);
      Object.assign(allShapeStops, folderResult.shapeStops);
      folderResult.compactStops.forEach((v, k) => allCompactStops.set(k, v));
    }
  }

  // Attach the accumulated mode set to each surviving stop record.
  for (const [id, stop] of stopsById) {
    const modes = stopModes.get(id);
    if (modes) stop.modes = [...modes].sort();
  }

  calendarEntries = [];
  calendarDateEntries = [];
  if (tramZip) {
    const cal = tramZip.file("calendar.txt");
    if (cal) calendarEntries = parseTable(Filename.Calendar, await cal.async("text")) as CalendarEntry[];
    const cald = tramZip.file("calendar_dates.txt");
    if (cald) calendarDateEntries = parseTable(Filename.CalendarDates, await cald.async("text")) as CalendarDate[];
  }

  const bufs = {} as Record<FileKey, Buffer>;
  bufs.routes = await gzip(JSON.stringify(allRoutes));
  bufs.trips = await gzip(JSON.stringify(allTrips));
  bufs.stops = await gzip(JSON.stringify([...stopsById.values()]));
  bufs.shapes = await gzip(JSON.stringify({ g, s }));
  bufs.calendar = await gzip(JSON.stringify(calendarEntries));
  bufs.calendar_dates = await gzip(JSON.stringify(calendarDateEntries));
  for (const name of FILES) cache.put(name, bufs[name], ONE_DAY);

  const tramResult = tramZip
    ? await buildShapeStopsAndTimes(tramZip, allTrips)
    : { shapeStops: {}, compactStops: new Map<string, string>() };
  // Merge shape_stops and compact_stops from all feeds (non-bus inline + tram).
  const combinedShapeStops: Record<string, string[]> = { ...allShapeStops, ...tramResult.shapeStops };
  tramResult.compactStops.forEach((v, k) => allCompactStops.set(k, v));
  const shapeStopsBuf = await gzip(JSON.stringify(combinedShapeStops));
  cache.put("shape_stops", shapeStopsBuf, ONE_DAY);
  compactTripStops = allCompactStops;
  tripById = new Map(allTrips.map((t) => [t.trip_id, t]));
  routeByRouteId = new Map(allRoutes.map((r) => [r.route_id as string, r]));

  const compactObj: Record<string, string> = {};
  compactTripStops.forEach((v, k) => { compactObj[k] = v; });
  const compactBuf = await gzip(JSON.stringify(compactObj));

  await saveToDisk(bufs, shapeStopsBuf, compactBuf).catch((err) =>
    console.warn(getTimestamp(), "Disk cache write failed:", err.message),
  );
  console.info(
    getTimestamp(),
    `Parsed ${folders.length} GTFS feeds — ${allRoutes.length} routes, ${allTrips.length} trips, ${g.length} unique shapes`,
  );
}

// Single shared promise — concurrent calls that arrive while initialisation is
// in flight all await this rather than starting a second download+parse.
let initPromise: Promise<void> | null = null;

async function ensureInitialized(): Promise<void> {
  if (cache.get("trips")) {
    const ss = cache.get("shape_stops") as Buffer | null;
    if (!ss || zlib.gunzipSync(ss).toString() === "{}") {
      cache.clear();
      compactTripStops = null;
      tripById = null;
      routeByRouteId = null;
      // Invalidate disk cache too — otherwise fillFromDisk reloads the same stale data.
      await unlink(META_FILE).catch(() => {});
    } else if (compactTripStops && tripById && routeByRouteId) return;
    // Memory cache is warm but module-level vars were reset (e.g. HMR) — reload from disk.
    cache.clear();
  }
  if (await fillFromDisk()) return; // parsed disk cache hit

  if (!initPromise) {
    initPromise = (async () => {
      const zipPath = await downloadRawZip();
      await parseRawZip(zipPath);
    })().finally(() => {
      initPromise = null;
    });
  }
  await initPromise;
}

// ─── Public API ───────────────────────────────────────────────────────────────

async function ensureLoaded(): Promise<void> {
  await ensureInitialized();
}

// Extracts the cache key from the request path (strips /api/ or /api/gtfs/,
// converts kebab-case to snake_case), ensures data is loaded, and streams the
// gzipped table back to the caller.
export async function getData(request: Request) {
  const url = new URL(request.url);
  const { pathname } = url;
  const key = pathname.replace(/^\/api\/(gtfs\/)?/, "").replace(/-/g, "_");
  await ensureInitialized();
  // memory-cache returns any; explicit cast would break BodyInit assignability
  const data = cache.get(key);
  const empty = await gzip(key === "shapes" ? "{}" : "[]");
  const response = respond(data ?? empty);
  console.info(getTimestamp(), request.method, response.status, request.url);
  return response;
}

export async function getActiveShapeData(request: Request) {
  await ensureLoaded();

  const tripsData = cache.get("trips") as Buffer | null;
  const trips = tripsData ? (JSON.parse(zlib.gunzipSync(tripsData).toString()) as Trip[]) : [];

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

// Parses a compact trip entry ("seq,stop_id,time|...") into client-friendly objects.
function parseCompactStops(compact: string): Array<{ stop_id: string; stop_sequence: number; departure_time: string | null }> {
  return compact.split("|").map((entry) => {
    const i1 = entry.indexOf(",");
    const i2 = entry.indexOf(",", i1 + 1);
    return {
      stop_sequence: Number(entry.slice(0, i1)),
      stop_id: entry.slice(i1 + 1, i2),
      departure_time: entry.slice(i2 + 1) || null,
    };
  });
}

export async function getStopTimeData(request: Request): Promise<Response> {
  await ensureLoaded();
  const url = new URL(request.url);
  const tripId = url.searchParams.get("trip_id");
  if (tripId) {
    const compact = compactTripStops?.get(tripId);
    const stops = compact ? parseCompactStops(compact) : [];
    return new Response(JSON.stringify(stops), { headers: { "Content-Type": "application/json" } });
  }
  // Root endpoint: not practical to serve all stop times; return empty.
  return new Response("[]", { headers: { "Content-Type": "application/json" } });
}

// Resolves a GTFS trip_id to the params needed by resolveRunPattern.
// Returns null if the trip or its route is unknown, or if no stop times exist.
export async function getGtfsTripContext(tripId: string): Promise<{
  routeNumber: string;
  headsign: string;
  startTime: string;
  routeType: number;
} | null> {
  await ensureLoaded();
  const trip = tripById?.get(tripId);
  if (!trip) return null;
  const route = routeByRouteId?.get(trip.route_id as string);
  const routeNumber = route ? String(route.route_short_name ?? "") : "";
  if (!routeNumber) return null;
  const headsign = trip.trip_headsign ?? "";
  const compact = compactTripStops?.get(tripId);
  if (!compact) return null;
  // First stop's departure time is the run start time.
  const firstEntry = compact.slice(0, compact.indexOf("|") === -1 ? undefined : compact.indexOf("|"));
  const startTime = firstEntry.slice(firstEntry.lastIndexOf(",") + 1);
  if (!startTime) return null;
  const routeType = route?.route_type ?? 3;
  return { routeNumber, headsign, startTime, routeType };
}

const respond = (body: BodyInit) =>
  new Response(body, {
    headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
  });
