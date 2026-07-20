import { Agency, Level, Route, Shape, StopTime, Trip } from "@/types/gtfs";
import { mkdir, readFile, writeFile } from "fs/promises";
import JSZip from "jszip";
import cache from "memory-cache";
import StreamZip from "node-stream-zip";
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
const GTFS_URL = process.env.PTV_GTFS_URL ?? "https://data.ptv.vic.gov.au/downloads/gtfs.zip";

const ONE_DAY = 86_400_000;

// Compact stop-times index (tram feed only).
// Each value is pipe-separated stops: "seq,stop_id,dep_time|seq,stop_id,dep_time|..."
// Stored as strings rather than StopTime objects to minimise heap (~10× smaller).
const compactTripStops: Map<string, string> | null = null;
// Fast lookups for the PTV bridge: trip_id → Trip, route_id → Route.
const tripById: Map<string, Trip> | null = null;
const routeByRouteId: Map<string, Route> | null = null;

const CACHE_DIRECTORY = join(tmpdir(), "melbourne-maps");
const GTFS_ZIP_FILE = join(CACHE_DIRECTORY, "gtfs.zip");

const FILENAMES = Object.values(Filename);

export async function getData(request: Request) {
  const url = new URL(request.url);
  const { pathname } = url;

  await initialise();

  const data = cache.get(pathname);
  const response = respond(data);
  console.info(getTimestamp(), request.method, response.status, request.url);
  return response;
}

async function initialise(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      const path = await downloadRawZip();
      await parseGtfs(path);
    })().finally(() => {
      initPromise = null;
    });
  }
  await initPromise;
}

async function downloadRawZip(): Promise<string> {
  await mkdir(CACHE_DIRECTORY, { recursive: true });
  try {
    const existing = await readFile(GTFS_ZIP_FILE);
    if (existing.length > 0) {
      console.info(getTimestamp(), "Using cached GTFS");
      return GTFS_ZIP_FILE;
    }
  } catch {}

  const response = await fetch(GTFS_URL, { cache: "no-store", method: "GET" });
  console.info(getTimestamp(), "GET", response.status, GTFS_URL);
  if (!response.ok) throw new Error("GTFS download failed: " + response.status);
  const buffer = Buffer.from(await response.arrayBuffer());
  await writeFile(GTFS_ZIP_FILE, buffer);
  console.info(getTimestamp(), `Downloaded GTFS (${(buffer.length / 1e6).toFixed(1)} MB)`);
  return GTFS_ZIP_FILE;
}

async function parseGtfs(path: string): Promise<void> {
  // StreamZip reads the outer zip from disk entry-by-entry rather than loading
  // the whole file into memory — the outer zip is several hundred MB compressed.
  const outerZip = new StreamZip.async({ file: path });
  const outerEntries = await outerZip.entries();
  const folders = Object.keys(outerEntries)
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder)
    .sort((a, b) => Number(a) - Number(b));

  const parsedRows: Record<Filename, unknown[]> = {
    [Filename.Agency]: [],
    [Filename.Calendar]: [],
    [Filename.CalendarDates]: [],
    [Filename.Levels]: [],
    [Filename.Pathways]: [],
    [Filename.Routes]: [],
    [Filename.Shapes]: [],
    [Filename.Stops]: [],
    [Filename.StopTimes]: [],
    [Filename.Transfers]: [],
    [Filename.Trips]: [],
  };

  for (const folder of folders) {
    // entryData reads and decompresses only this one entry from disk.
    // innerZipBuffer goes out of scope at the end of this iteration, freeing it.
    const innerZipBuffer = await outerZip.entryData(`${folder}/google_transit.zip`);
    const zip = await new JSZip().loadAsync(innerZipBuffer);
    for (const file of zip.file(/\.txt$/)) {
      const name = file.name.slice(0, ".txt".length * -1);
      if (!FILENAMES.includes(name as Filename)) throw new Error(`Unexpected file: ${name}`);
      const filename = name as Filename;
      const lineReader = readline.createInterface({ input: file.nodeStream("nodebuffer"), crlfDelay: Infinity });
      const data = await parseTable(filename, lineReader);
      switch (filename) {
        case Filename.Agency:
          const agencyData = data as Agency[];

          const uniqueAgencyIds = new Set<string>();
          agencyData.filter((agency) => {
            const agency_id = agency.agency_id;
            if (!agency_id) return true;
            if (uniqueAgencyIds.has(agency_id)) return false;
            uniqueAgencyIds.add(agency_id);
            return true;
          });

          for (const row of agencyData) parsedRows[filename].push(row);
          break;
        case Filename.Calendar:
          for (const row of data) parsedRows[filename].push(row);
          break;
        case Filename.CalendarDates:
          for (const row of data) parsedRows[filename].push(row);
          break;
        case Filename.Levels:
          const levelData = data as Level[];

          const uniqueLevelIds = new Set<string>();
          levelData.filter((level) => {
            const level_id = level.level_id;
            if (!level_id) return true;
            if (uniqueLevelIds.has(level_id)) return false;
            uniqueLevelIds.add(level_id);
            return true;
          });

          for (const row of levelData) parsedRows[filename].push(row);
          break;
        case Filename.Pathways:
          for (const row of data) parsedRows[filename].push(row);
          break;
        case Filename.Routes:
          for (const row of data) parsedRows[filename].push(row);
          break;
        case Filename.Shapes:
          for (const row of data) parsedRows[filename].push(row);
          break;
        case Filename.Stops:
          for (const row of data) parsedRows[filename].push(row);
          break;
        case Filename.StopTimes:
          for (const row of data) parsedRows[filename].push(row);
          break;
        case Filename.Transfers:
          for (const row of data) parsedRows[filename].push(row);
          break;
        case Filename.Trips:
          for (const row of data) parsedRows[filename].push(row);
          break;
        default:
          throw new Error(`Unexpected file: ${filename}`);
      }
    }
  }

  await outerZip.close();

  const compressedBuffers = {} as Record<Filename, Buffer>;
  for (const filename of FILENAMES) {
    compressedBuffers[filename] =
      filename === Filename.Shapes
        ? await gzipCompactShapes(parsedRows[filename] as Shape[])
        : await gzip(JSON.stringify(parsedRows[filename]));
  }

  for (const filename of FILENAMES) cache.put(`/api/gtfs/${filename}`, compressedBuffers[filename], ONE_DAY);

  await saveToDisk(compressedBuffers).catch((err) =>
    console.warn(getTimestamp(), "Disk cache write failed:", err.message),
  );
  console.info(
    getTimestamp(),
    `Parsed ${folders.length} GTFS feeds — ${parsedRows[Filename.Routes].length} routes, ${parsedRows[Filename.Trips].length} trips`,
  );
}

async function saveToDisk(buffers: Record<Filename, Buffer>): Promise<void> {
  await mkdir(CACHE_DIRECTORY, { recursive: true });
  for (const filename of FILENAMES) {
    await writeFile(join(CACHE_DIRECTORY, `${filename}.gz`), buffers[filename]);
  }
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

  const lineReader = readline.createInterface({ input: file.nodeStream("nodebuffer"), crlfDelay: Infinity });
  const stopTimes = (await parseTable(Filename.StopTimes, lineReader)) as StopTime[];

  const tripToShape = new Map<string, string>();
  for (const t of trips) if (t.trip_id && t.shape_id) tripToShape.set(t.trip_id, t.shape_id);

  const chosen = new Map<string, string>();
  const shapeAcc = new Map<string, Array<[number, string]>>();
  const tripAcc = new Map<string, Array<[number, string, string]>>();

  for (const st of stopTimes) {
    const shapeId = tripToShape.get(st.trip_id);
    if (shapeId) {
      let rep = chosen.get(shapeId);
      if (rep === undefined) {
        rep = st.trip_id;
        chosen.set(shapeId, rep);
      }
      if (st.trip_id === rep) {
        let arr = shapeAcc.get(shapeId);
        if (!arr) {
          arr = [];
          shapeAcc.set(shapeId, arr);
        }
        arr.push([st.stop_sequence, st.stop_id ?? ""]);
      }
    }
    let arr = tripAcc.get(st.trip_id);
    if (!arr) {
      arr = [];
      tripAcc.set(st.trip_id, arr);
    }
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

// Single shared promise — concurrent calls that arrive while initialisation is
// in flight all await this rather than starting a second download+parse.
let initPromise: Promise<void> | null = null;

export async function getShapeStopsData(request: Request) {
  await initialise();
  const data = cache.get("shape_stops");
  const empty = await gzip("{}");
  console.info(getTimestamp(), request.method, 200, request.url);
  return respond(data ?? empty);
}

// Computes the most-run shape_id per (route_id, direction_id) pair.
function computeMainShapeIds(trips: Trip[]): Set<string> {
  const counts = new Map<string, Map<string, number>>();
  for (const t of trips) {
    if (!t.shape_id) continue;
    const key = `${t.route_id}:${t.direction_id ?? 0}`;
    let m = counts.get(key);
    if (!m) {
      m = new Map();
      counts.set(key, m);
    }
    m.set(t.shape_id, (m.get(t.shape_id) ?? 0) + 1);
  }
  const main = new Set<string>();
  for (const shapeCounts of counts.values()) {
    let best = "",
      bestN = 0;
    for (const [sid, n] of shapeCounts) {
      if (n > bestN) {
        bestN = n;
        best = sid;
      }
    }
    if (best) main.add(best);
  }
  return main;
}

// Depot stop IDs — copied from app/lib/variants.ts (keep in sync).
const DEPOT_STOP_IDS = new Set<string>([
  "18396",
  "19072",
  "19264",
  "19602",
  "19369",
  "19721",
  "19443",
  "19759",
  "20532",
  "20533",
  "16767",
  "16747",
  "16720",
  "17319",
  "17318",
  "18343",
  "19389",
  "19742",
  "4204",
  "6103",
]);

function isTail(sub: string[], full: string[]): boolean {
  if (sub.length === 0 || sub.length > full.length) return false;
  for (let i = 1; i <= sub.length; i++) {
    if (sub[sub.length - i] !== full[full.length - i]) return false;
  }
  return true;
}

type ShapeKind = "main" | "depot" | "other";

// Compute shape metadata (route_id, trip_id, headsign, direction, kind) for
// every unique shape_id, using the same logic as app/lib/variants.ts.
function buildShapeMeta(
  trips: Trip[],
  shapeStops: Record<string, string[]>,
): Record<string, { route_id: string; trip_id: string; headsign: string; direction: number; kind: ShapeKind }> {
  const repTrip = new Map<string, Trip>();
  const countByRouteDir = new Map<string, Map<string, number>>();
  for (const t of trips) {
    if (!t.shape_id) continue;
    if (!repTrip.has(t.shape_id)) repTrip.set(t.shape_id, t);
    const key = `${t.route_id}:${t.direction_id ?? 0}`;
    let m = countByRouteDir.get(key);
    if (!m) {
      m = new Map();
      countByRouteDir.set(key, m);
    }
    m.set(t.shape_id, (m.get(t.shape_id) ?? 0) + 1);
  }
  const mainByRouteDir = new Map<string, string>();
  for (const [key, m] of countByRouteDir) {
    let best = "",
      bestN = 0;
    for (const [sid, n] of m) {
      if (n > bestN) {
        bestN = n;
        best = sid;
      }
    }
    if (best) mainByRouteDir.set(key, best);
  }
  const result: Record<
    string,
    { route_id: string; trip_id: string; headsign: string; direction: number; kind: ShapeKind }
  > = {};
  for (const [shapeId, trip] of repTrip) {
    const mainShapeId = mainByRouteDir.get(`${trip.route_id}:${trip.direction_id ?? 0}`);
    const stops = shapeStops[shapeId] ?? [];
    const lastStop = stops[stops.length - 1];
    let kind: ShapeKind;
    if (shapeId === mainShapeId) kind = "main";
    else if (lastStop && DEPOT_STOP_IDS.has(lastStop)) kind = "depot";
    else if (mainShapeId) kind = isTail(stops, shapeStops[mainShapeId] ?? []) ? "main" : "other";
    else kind = "other";
    result[shapeId] = {
      route_id: trip.route_id,
      trip_id: trip.trip_id,
      headsign: trip.trip_headsign ?? "",
      direction: trip.direction_id ?? 0,
      kind,
    };
  }
  return result;
}

// Compacted {g, s, m} payload:
//   g — unique geometries (main shapes only)
//   s — shape_id → geometry index (main shapes only)
//   m — { [shape_id]: { route_id, trip_id, headsign, direction, kind } } for ALL shapes
// Lazily built from the 'shapes', 'trips', and 'shape_stops' cache entries.
export async function getMainShapesData() {
  await initialise();
  const hit = cache.get("shapes_main");
  if (hit) return respond(hit);

  const shapesBuf = cache.get("/api/gtfs/shapes") as Buffer | null;
  const tripsBuf = cache.get("/api/gtfs/trips") as Buffer | null;
  if (!shapesBuf || !tripsBuf) return respond(await gzip("{}"));

  const { g, s } = JSON.parse(zlib.gunzipSync(shapesBuf).toString()) as { g: number[][]; s: Record<string, number> };
  const trips = JSON.parse(zlib.gunzipSync(tripsBuf).toString()) as Trip[];
  const shapeStopsBuf = cache.get("shape_stops") as Buffer | null;
  const shapeStops: Record<string, string[]> = shapeStopsBuf
    ? (JSON.parse(zlib.gunzipSync(shapeStopsBuf).toString()) as Record<string, string[]>)
    : {};

  const mainIds = computeMainShapeIds(trips);

  const usedIndices = new Set<number>();
  const filteredS: Record<string, number> = {};
  for (const [sid, idx] of Object.entries(s)) {
    if (mainIds.has(sid)) {
      filteredS[sid] = idx;
      usedIndices.add(idx);
    }
  }
  const sortedUsed = [...usedIndices].sort((a, b) => a - b);
  const remap = new Map<number, number>();
  const mainG: number[][] = [];
  for (const old of sortedUsed) {
    remap.set(old, mainG.length);
    mainG.push(g[old]);
  }
  const remappedS: Record<string, number> = {};
  for (const [sid, idx] of Object.entries(filteredS)) remappedS[sid] = remap.get(idx)!;

  const m = buildShapeMeta(trips, shapeStops);

  const buf = await gzip(JSON.stringify({ g: mainG, s: remappedS, m }));
  cache.put("shapes_main", buf, ONE_DAY);
  console.info(
    getTimestamp(),
    "computed shapes_main:",
    Object.keys(remappedS).length,
    "main shapes,",
    Object.keys(m).length,
    "total",
  );
  return respond(cache.get("shapes_main"));
}

// Filtered trip(s) by trip_id — supports a single ID or comma-separated list.
// Returns the same Trip[] format as the full trips endpoint, just filtered.
export async function getFilteredTripData(tripIds: string[]) {
  await initialise();
  const cacheKey = `trips:${tripIds.sort().join(",")}`;
  const hit = cache.get(cacheKey);
  if (hit) return respond(hit);

  const tripsBuf = cache.get("/api/gtfs/trips") as Buffer | null;
  const trips: Trip[] = tripsBuf ? (JSON.parse(zlib.gunzipSync(tripsBuf).toString()) as Trip[]) : [];
  const ids = new Set(tripIds);
  const filtered = trips.filter((t) => ids.has(t.trip_id));
  const buf = await gzip(JSON.stringify(filtered));
  cache.put(cacheKey, buf, ONE_DAY);
  return respond(cache.get(cacheKey));
}

// Compacted {g, s} payload for a single shape_id, fetched on demand.
export async function getShapeByIdData(shapeId: string) {
  await initialise();
  const cacheKey = `shape:${shapeId}`;
  const hit = cache.get(cacheKey);
  if (hit) return respond(hit);

  const shapesBuf = cache.get("/api/gtfs/shapes") as Buffer | null;
  if (!shapesBuf) return new Response("null", { status: 404, headers: { "Content-Type": "application/json" } });

  const { g, s } = JSON.parse(zlib.gunzipSync(shapesBuf).toString()) as { g: number[][]; s: Record<string, number> };
  const idx = s[shapeId];
  if (idx === undefined) return new Response("null", { status: 404, headers: { "Content-Type": "application/json" } });

  const result = await gzip(JSON.stringify({ g: [g[idx]], s: { [shapeId]: 0 } }));
  cache.put(cacheKey, result, ONE_DAY);
  return respond(cache.get(cacheKey));
}

// Parses a compact trip entry ("seq,stop_id,time|...") into client-friendly objects.
function parseCompactStops(
  compact: string,
): Array<{ stop_id: string; stop_sequence: number; departure_time: string | null }> {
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
  await initialise();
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
  await initialise();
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
