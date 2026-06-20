import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Stop } from "@/types/stops";
import { Trip } from "@/types/trips";
import JSZip from "jszip";
import cache from "memory-cache";
import { promisify } from "util";
import zlib from "zlib";
import { getKey, getTimestamp } from "../util";

const gzip = promisify(zlib.gzip);

export type Full = {
  routes: Route[];
  trips: Trip[];
  shapes: Shape[];
  stops: Stop[];
};

// Victoria publishes a single GTFS archive structured as a zip-of-zips, one
// nested `google_transit.zip` per transport mode. Metropolitan trams live in
// folder "3" (configurable). We only parse the tables we render and skip the
// enormous stop_times.txt (~320 MB) entirely.
const GTFS_URL =
  process.env.PTV_GTFS_URL ?? "https://data.ptv.vic.gov.au/downloads/gtfs.zip";
const TRAM_FEED = process.env.PTV_GTFS_TRAM_FEED ?? "3";
const TRAM_ROUTE_TYPE = 0; // GTFS route_type 0 = Tram
const FILES: (keyof Full)[] = ["routes", "trips", "shapes", "stops"];
const ONE_DAY = 86400000;

const PENDING_KEY = "tram-feed-pending";
let pending: Promise<Full> | null = null;

async function loadTramFeed(): Promise<Full> {
  if (pending) {
    await pending;
    return Object.create(null);
  }

  pending = (async () => {
    const method = "GET";
    const response = await fetch(GTFS_URL, { cache: "no-store", method });
    console.info(getTimestamp(), method, response.status, GTFS_URL);
    if (!response.ok) throw new Error(`GTFS download failed: ${response.status}`);

    const outer = await new JSZip().loadAsync(await response.arrayBuffer());

    // Pick the tram sub-feed: prefer the configured folder, but fall back to
    // scanning if it isn't actually a tram feed (guards against renumbering).
    const feedBuffer = await extractNested(outer, TRAM_FEED);
    let feed = feedBuffer ? await new JSZip().loadAsync(feedBuffer) : null;
    if (!feed || !(await isTramFeed(feed))) {
      const found = await findTramFeed(outer);
      if (!found) throw new Error("Could not locate the tram GTFS sub-feed.");
      feed = found;
    }

    const full = Object.create(null) as Full;
    for (const name of FILES) {
      const file = feed.file(`${name}.txt`);
      if (!file) {
        full[name] = [] as never;
        continue;
      }
      const rows = parseTable(name, await file.async("text"));
      full[name] = rows as never;
      cache.put(name, await gzip(JSON.stringify(rows)), ONE_DAY);
    }
    return full;
  })();

  try {
    return await pending;
  } finally {
    pending = null;
    cache.put(PENDING_KEY, true, 1000);
  }
}

async function extractNested(
  outer: JSZip,
  folder: string,
): Promise<Uint8Array | null> {
  const file = outer.file(`${folder}/google_transit.zip`);
  return file ? await file.async("uint8array") : null;
}

async function isTramFeed(feed: JSZip): Promise<boolean> {
  const routes = feed.file("routes.txt");
  if (!routes) return false;
  const text = await routes.async("text");
  const parsed = parseTable("routes", text) as Route[];
  return parsed.some((route) => route.route_type === TRAM_ROUTE_TYPE);
}

async function findTramFeed(outer: JSZip): Promise<JSZip | null> {
  const names = Object.keys(outer.files).filter((n) =>
    n.endsWith("/google_transit.zip"),
  );
  for (const name of names) {
    const buffer = await outer.file(name)!.async("uint8array");
    const feed = await new JSZip().loadAsync(buffer);
    if (await isTramFeed(feed)) return feed;
  }
  return null;
}

export async function getTramData(request: Request) {
  const key = getKey(request.url) as keyof Full;
  let data = cache.get(key);
  if (!data) {
    await loadTramFeed();
    data = cache.get(key);
  }
  const _response = response(data ?? (await gzip("[]")));
  console.info(getTimestamp(), request.method, _response.status, request.url);
  return _response;
}

const response = (body: BodyInit) =>
  new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });

function parseTable(name: keyof Full, text: string): unknown[] {
  const data: unknown[] = [];
  let headers: (string | null)[] | null = null;

  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    if (headers === null) {
      headers = parseCsvLine(line).map((header) =>
        header.replace(/^﻿/, "").trim(),
      );
      continue;
    }
    const datum = Object.create(null);
    const values = parseCsvLine(line);
    for (let i = 0; i < headers.length; i++) {
      const header = headers[i];
      if (!header) continue;
      datum[header] = coerce(name, header, values[i]);
    }
    data.push(datum);
  }
  return data;
}

function coerce(name: keyof Full, header: string, raw: string): unknown {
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
  }
  return value;
}

const int = (value: string) => (value === "" ? undefined : parseInt(value, 10));
const float = (value: string) => (value === "" ? undefined : parseFloat(value));

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let currentField = "";
  let insideQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (insideQuotes && line[i + 1] === '"') {
        currentField += '"';
        i++;
      } else insideQuotes = !insideQuotes;
    } else if (char === "," && !insideQuotes) {
      result.push(currentField.trim());
      currentField = "";
    } else currentField += char;
  }
  result.push(currentField.trim());
  return result;
}
