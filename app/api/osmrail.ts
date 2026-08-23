import { OsmNode, OsmWay, RailLayout, TramTracks } from "@/types/tramtracks";
import cache from "memory-cache";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import { gaugeBucket } from "../lib/rail";
import { getTimestamp } from "../lib/timestamp";
import { RAIL_TRACK_PATH } from "./gtfs-data";

const gzip = promisify(gzipCb);
const BLOB_CACHE_KEY = "rail-track";
const BLOB_CACHE_MS = 7 * 86_400_000; // the rail network barely changes

// Resolve the raw OSM rail network to drawable GeoJSON — one LineString per way, carrying the fields the
// client filters on (gauge bucket, usage, service so sidings/yards style apart, and status so future
// construction/proposed lines can be isolated). Shared by the runtime endpoint and the offline pre-builder.
export function buildRailLayout(tracks: TramTracks): RailLayout {
  const features = tracks.ways
    .map((way): RailLayout["features"][number] | null => {
      const coordinates: [number, number][] = [];
      for (const id of way.nodes) {
        const node = tracks.nodes.get(id);
        if (node) coordinates.push([node.point.longitude, node.point.latitude]); // GeoJSON: [lng, lat]
      }
      if (coordinates.length < 2) return null;
      // "existing" for operational rail; otherwise the raw railway tag
      // ("construction"/"proposed") so the client can isolate the future SRL.
      const railway = way.railway ?? "rail";
      const status = railway === "rail" ? "existing" : railway;
      return {
        type: "Feature",
        properties: {
          service: way.service ?? null,
          gauge: gaugeBucket(way.gauge),
          usage: way.usage ?? "",
          status,
          name: way.name ?? "",
        },
        geometry: { type: "LineString", coordinates },
      };
    })
    .filter((f): f is RailLayout["features"][number] => f !== null);

  return { type: "FeatureCollection", features };
}

// The gzipped GeoJSON blob served by /api/rail-track. Served from the pre-built blob (offline
// `pnpm run generate:rail-tracks`) for an instant first response; falls back to a live Overpass build
// when the blob is missing. Cached in memory so the buffer is gzipped once. Shared by the route and the
// startup warmer (instrumentation.ts) so any client's first query is already ready.
export async function getRailTrackBlob(): Promise<Buffer> {
  const cached = cache.get(BLOB_CACHE_KEY) as Buffer | null;
  if (cached) return cached;
  let body: Buffer;
  try {
    body = await readFile(RAIL_TRACK_PATH);
  } catch {
    body = await gzip(JSON.stringify(buildRailLayout(await getRailNetwork())));
  }
  cache.put(BLOB_CACHE_KEY, body, BLOB_CACHE_MS);
  return body;
}

// Physical rail network (heavy rail) in Victoria from OpenStreetMap.
// Uses the same node/way structure as tram tracks — reuses TramTracks type.
// Tried in order — the public .de instance is frequently busy/rate-limited, so we fall back to a mirror.
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const BBOX = "-39.2,140.9,-34.0,150.2"; // Victoria state bounds
// Metropolitan Melbourne — scope for the not-yet-built future corridors. Tight
// enough that the name filter stays cheap; the `railway` key is indexed so fast.
const BBOX_METRO = "-38.2,144.4,-37.4,145.6";
// Existing heavy rail across Victoria, plus the future lines the app renders as
// their own modes (railway=construction|proposed): the Suburban Rail Loop ("SRL"
// East + North stages) and Melbourne Airport Rail ("Airport Line" / "Melbourne
// Airport Rail" — the Sunshine–Airport section).
const FUTURE_NAME = "SRL|Airport Line|Melbourne Airport Rail";
const QUERY =
  `[out:json][timeout:240];(` +
  `way["railway"="rail"](${BBOX});` +
  `way["railway"~"^(construction|proposed)$"]["name"~"${FUTURE_NAME}",i](${BBOX_METRO});` +
  `);(._;>;);out;`;
const CACHE_KEY = "rail-network";
const CACHE_MS = 7 * 86400000;
// Client-side ceiling per endpoint, just over the query's server-side [timeout:240]. Node's fetch has NO
// default timeout, so without this a stalled connection hangs forever — never resolving, never rejecting.
// Aborting converts a stall into a rejection so we fall through to the next endpoint.
const FETCH_TIMEOUT_MS = 250_000;

let pending: Promise<TramTracks> | null = null;

// One endpoint attempt, bounded by an AbortController. The timer stays armed through the body read
// (response.json()), so a mid-stream stall aborts too — the signal cancels the whole fetch + body stream.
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
        "User-Agent": "melbourne-maps/0.1 (rail network rendering)",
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

export async function getRailNetwork(): Promise<TramTracks> {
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
      ways.push({
        id: el.id,
        nodes: el.nodes,
        forward: true,
        backward: true,
        service: el.tags?.service,
        gauge: el.tags?.gauge,
        usage: el.tags?.usage,
        railway: el.tags?.railway,
        name: el.tags?.name,
      });
    }
  }

  return { nodes, ways };
}
