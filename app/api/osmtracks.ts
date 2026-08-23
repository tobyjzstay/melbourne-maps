import { OsmNode, OsmWay, TrackLayout, TramTracks } from "@/types/tramtracks";
import cache from "memory-cache";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import { TRAM_TRACK_PATH } from "./gtfs-data";
import { getTimestamp } from "../lib/timestamp";

export type { TrackLayout };

const gzip = promisify(gzipCb);
const BLOB_CACHE_KEY = "tram-track";
const BLOB_CACHE_MS = 7 * 86_400_000; // the tram track network barely changes

// The gzipped GeoJSON blob served by /api/tram-track. Served from the pre-built blob (offline
// `pnpm run generate:tracks`) for an instant first response; falls back to a live Overpass build when the
// blob is missing. Cached in memory so the buffer is gzipped once. Shared by the route and the startup
// warmer (instrumentation.ts) so any client's first query is already ready.
export async function getTramTrackBlob(): Promise<Buffer> {
  const cached = cache.get(BLOB_CACHE_KEY) as Buffer | null;
  if (cached) return cached;
  let body: Buffer;
  try {
    body = await readFile(TRAM_TRACK_PATH);
  } catch {
    body = await gzip(JSON.stringify(buildTrackLayout(await getTramTracks())));
  }
  cache.put(BLOB_CACHE_KEY, body, BLOB_CACHE_MS);
  return body;
}

// Resolve node ids to GeoJSON coordinates — shared by the runtime endpoint and the offline pre-builder.
export function buildTrackLayout(tracks: TramTracks): TrackLayout {
  const features = tracks.ways
    .map((way) => {
      const coordinates: [number, number][] = [];
      for (const id of way.nodes) {
        const node = tracks.nodes.get(id);
        if (node)
          coordinates.push([node.point.longitude, node.point.latitude]); // GeoJSON: [lng, lat]
      }
      return coordinates;
    })
    .filter((coordinates) => coordinates.length >= 2)
    .map(
      (coordinates): TrackLayout["features"][number] => ({
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates },
      }),
    );

  return { type: "FeatureCollection", features };
}

// Physical tram track network from OpenStreetMap (geometry + topology: switches,
// crossovers, and per-track direction). This is what GTFS shapes can't provide.
// Tried in order — the public .de instance is frequently busy/rate-limited, so we fall back to a mirror.
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const BBOX = "-38.05,144.84,-37.66,145.18"; // Melbourne metro tram area
const QUERY = `[out:json][timeout:180];way["railway"="tram"](${BBOX});(._;>;);out;`;
// Client-side ceiling per endpoint. Node's fetch has NO default timeout, so without this a stalled
// connection (Overpass busy: socket accepted, no response) hangs forever — never resolving, never
// rejecting, so the caller's retry never fires. Aborting converts a stall into a rejection, so we move
// on to the next endpoint / retry. Kept well below the retry×endpoint budget: this bbox is tiny, so a
// healthy Overpass answers in seconds — a connection silent for 90s is stalled, not slow.
const FETCH_TIMEOUT_MS = 90_000;
const CACHE_KEY = "tram-tracks";
const CACHE_MS = 7 * 86400000; // the rail network barely changes

let pending: Promise<TramTracks> | null = null;

// One endpoint attempt, bounded by an AbortController. The timer stays armed through the body read
// (response.json()), not just the headers, so a mid-stream stall also aborts — the signal cancels the
// whole fetch + its body stream.
async function queryOverpass(
  endpoint: string,
): Promise<Parameters<typeof parse>[0]> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "melbourne-maps/0.1 (tram track routing)",
      },
      body: `data=${encodeURIComponent(QUERY)}`,
      cache: "no-store",
      signal: ac.signal,
    });
    console.info(getTimestamp(), "POST", response.status, endpoint);
    if (!response.ok) throw new Error(`Overpass ${response.status}`);
    return (await response.json()) as Parameters<typeof parse>[0];
  } finally {
    clearTimeout(timer);
  }
}

export async function getTramTracks(): Promise<TramTracks> {
  const cached = cache.get(CACHE_KEY) as TramTracks | null;
  if (cached) return cached;
  if (pending) return pending;

  pending = (async () => {
    try {
      let lastErr: unknown;
      for (const endpoint of OVERPASS_ENDPOINTS) {
        try {
          const tracks = parse(await queryOverpass(endpoint));
          cache.put(CACHE_KEY, tracks, CACHE_MS);
          return tracks;
        } catch (err) {
          lastErr = err;
          console.warn(
            getTimestamp(),
            `Overpass endpoint failed (${endpoint}): ${err}`,
          );
        }
      }
      throw lastErr ?? new Error("Overpass: all endpoints failed");
    } finally {
      pending = null;
    }
  })();

  return pending;
}

function parseOneway(value?: string): { forward: boolean; backward: boolean } {
  if (value === "yes" || value === "true" || value === "1")
    return { forward: true, backward: false };
  if (value === "-1" || value === "reverse")
    return { forward: false, backward: true };
  // absent, "no", "alternating" (single-track shared section) → bidirectional
  return { forward: true, backward: true };
}

function parseMaxspeed(value?: string): number | undefined {
  if (!value) return undefined;
  const match = value.match(/\d+/);
  return match ? parseInt(match[0], 10) : undefined;
}

function parse(json: {
  elements?: Array<{
    type: string;
    id: number;
    lat?: number;
    lon?: number;
    nodes?: number[];
    tags?: Record<string, string>;
  }>;
}): TramTracks {
  const nodes = new Map<number, OsmNode>();
  const ways: OsmWay[] = [];

  for (const el of json.elements ?? []) {
    if (el.type === "node" && el.lat != null && el.lon != null) {
      nodes.set(el.id, {
        id: el.id,
        point: { latitude: el.lat, longitude: el.lon },
        isSwitch: el.tags?.railway === "switch",
      });
    } else if (el.type === "way" && Array.isArray(el.nodes)) {
      const { forward, backward } = parseOneway(el.tags?.oneway);
      ways.push({
        id: el.id,
        nodes: el.nodes,
        forward,
        backward,
        service: el.tags?.service,
        maxspeed: parseMaxspeed(el.tags?.maxspeed),
      });
    }
  }

  return { nodes, ways };
}
