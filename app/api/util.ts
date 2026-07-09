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
// nested `google_transit.zip` per transport mode. Metropolitan trams live in
// folder "3" (configurable). We parse the tables we render, plus a streamed
// pass over the enormous stop_times.txt (~340 MB) to derive each shape's
// ordered stops (one representative trip per shape — see buildShapeStops).
const GTFS_URL =
  process.env.PTV_GTFS_URL ?? "https://data.ptv.vic.gov.au/downloads/gtfs.zip";
const TRAM_FEED = process.env.PTV_GTFS_TRAM_FEED ?? "3";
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

const CACHE_DIR = join(tmpdir(), "tram-gtfs-cache");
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

// ─── Compact shape serialiser ─────────────────────────────────────────────────
// Groups shape points by shape_id, sorts by sequence, then writes each shape
// as a flat [lat, lon, lat, lon, ...] array. Avoids repeating the five field
// names per point (~5× less JSON before gzip). Fully lossless.

function gzipCompactShapes(shapes: Shape[]): Promise<Buffer> {
  const byId = new Map<string, Shape[]>();
  for (const s of shapes) {
    if (!byId.has(s.shape_id)) byId.set(s.shape_id, []);
    byId.get(s.shape_id)!.push(s);
  }
  for (const group of byId.values()) {
    group.sort((a, b) => (a.shape_pt_sequence ?? 0) - (b.shape_pt_sequence ?? 0));
  }

  return new Promise((resolve, reject) => {
    const gz = zlib.createGzip();
    const out: Buffer[] = [];
    gz.on("data", (c: Buffer) => out.push(c));
    gz.on("end", () => resolve(Buffer.concat(out)));
    gz.on("error", reject);
    gz.write("{");
    let first = true;
    for (const [shape_id, pts] of byId) {
      if (!first) gz.write(",");
      gz.write(JSON.stringify(shape_id) + ":[");
      for (let i = 0; i < pts.length; i++) {
        if (i > 0) gz.write(",");
        gz.write(`${pts[i].shape_pt_lat},${pts[i].shape_pt_lon}`);
      }
      gz.write("]");
      first = false;
    }
    gz.end("}");
  });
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

async function loadTramFeed(): Promise<void> {
  if (pending) { await pending; return; }

  pending = (async () => {
    const method = "GET";
    const response = await fetch(GTFS_URL, { cache: "no-store", method });
    console.info(getTimestamp(), method, response.status, GTFS_URL);
    if (!response.ok) throw new Error(`GTFS download failed: ${response.status}`);

    const outer = await new JSZip().loadAsync(await response.arrayBuffer());

    const feedBuffer = await extractNested(outer, TRAM_FEED);
    let feed = feedBuffer ? await new JSZip().loadAsync(feedBuffer) : null;
    if (!feed || !(await isTramFeed(feed))) {
      const found = await findTramFeed(outer);
      if (!found) throw new Error("Could not locate the tram GTFS sub-feed.");
      feed = found;
    }

    const bufs = {} as Record<FileKey, Buffer>;
    let tripsRows: Trip[] = [];

    for (const name of FILES) {
      const file = feed.file(`${name}.txt`);
      if (!file) {
        bufs[name] = await gzip(name === "shapes" ? "{}" : "[]");
        continue;
      }
      const text = await file.async("text");
      if (name === "shapes") {
        const shapes = parseTable("shapes", text) as Shape[];
        bufs.shapes = await gzipCompactShapes(shapes);
      } else {
        const rows = parseTable(name, text);
        bufs[name] = await gzip(JSON.stringify(rows));
        // Populate module-level calendar vars for active-route computation
        if (name === "trips") tripsRows = rows as Trip[];
        if (name === "calendar") calendarEntries = rows as CalendarEntry[];
        if (name === "calendar_dates") calendarDateEntries = rows as CalendarDate[];
      }
    }

    for (const name of FILES) cache.put(name, bufs[name], ONE_DAY);

    // Derive shape → ordered stops from stop_times (streamed).
    const shapeStopsBuf = await gzip(JSON.stringify(await buildShapeStops(feed, tripsRows)));
    cache.put("shape_stops", shapeStopsBuf, ONE_DAY);

    await saveToDisk(bufs, shapeStopsBuf).catch((err) =>
      console.warn(getTimestamp(), "Disk cache write failed:", err.message),
    );
  })();

  try {
    await pending;
  } finally {
    pending = null;
  }
}

async function extractNested(outer: JSZip, folder: string): Promise<Uint8Array | null> {
  const file = outer.file(`${folder}/google_transit.zip`);
  return file ? file.async("uint8array") : null;
}

async function isTramFeed(feed: JSZip): Promise<boolean> {
  const routes = feed.file("routes.txt");
  if (!routes) return false;
  const parsed = parseTable("routes", await routes.async("text")) as Route[];
  return parsed.some((r) => r.route_type === TRAM_ROUTE_TYPE);
}

async function findTramFeed(outer: JSZip): Promise<JSZip | null> {
  const names = Object.keys(outer.files).filter((n) =>
    n.endsWith("/google_transit.zip"),
  );
  for (const name of names) {
    const buf = await outer.file(name)!.async("uint8array");
    const feed = await new JSZip().loadAsync(buf);
    if (await isTramFeed(feed)) return feed;
  }
  return null;
}

// ─── Public API ───────────────────────────────────────────────────────────────

async function ensureLoaded(): Promise<void> {
  if (!cache.get("trips")) {
    if (!(await fillFromDisk())) await loadTramFeed();
  }
}

export async function getTramData(request: Request) {
  const key = getKey(request.url) as FileKey;

  let data = cache.get(key);
  if (!data && (await fillFromDisk())) data = cache.get(key);
  if (!data) {
    await loadTramFeed();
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

function parseTable(name: FileKey, text: string): unknown[] {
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

function parseCsvLine(line: string): string[] {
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
