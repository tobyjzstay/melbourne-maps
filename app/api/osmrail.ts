import { registerCache } from "@/app/api/memory-report";
import { OsmNode, OsmWay, TrackLayout, TramTracks } from "@/types/tramtracks";
import { cache } from "@/app/api/shared-cache";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import { getTimestamp } from "../lib/timestamp";
import { RAIL_TRACK_PATH } from "./gtfs-data";
import { getTrackBlob } from "./track-blob";

const gzip = promisify(gzipCb);

// One LineString per operational running way, no per-way properties (the client draws the network as one
// layer, like trams). Excludes construction/proposed corridors (they render via the future modes) and
// heritage/tourist lines. Shared by the runtime endpoint and the offline pre-builder.
export function buildRailLayout(tracks: TramTracks): TrackLayout {
  const features = tracks.ways
    .filter(
      (way) => (way.railway ?? "rail") === "rail" && way.usage !== "tourism",
    )
    .map((way) => {
      const coordinates: [number, number][] = [];
      for (const id of way.nodes) {
        const node = tracks.nodes.get(id);
        if (node) coordinates.push([node.point.longitude, node.point.latitude]); // GeoJSON: [lng, lat]
      }
      return coordinates;
    })
    .filter((coordinates) => coordinates.length >= 2)
    .map((coordinates): TrackLayout["features"][number] => ({
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates },
    }));

  return { type: "FeatureCollection", features };
}

// Served from the pre-built blob (`pnpm run generate:rail-tracks`), falling back to a live Overpass build
// when it's missing. Cached against the file's identity, so a regenerate is picked up without a restart.
export async function getRailTrackBlob(): Promise<Buffer | null> {
  return getTrackBlob("rail-track", RAIL_TRACK_PATH, async () =>
    gzip(JSON.stringify(buildRailLayout(await getRailNetwork()))),
  );
}

// Tried in order: the public .de instance is frequently busy/rate-limited.
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const BBOX = "-39.2,140.9,-34.0,150.2"; // Victoria state bounds
// Metropolitan Melbourne, scope for the future corridors: tight enough that the name filter stays cheap.
const BBOX_METRO = "-38.2,144.4,-37.4,145.6";
// Future lines rendered as their own modes (railway=construction|proposed): the Suburban Rail Loop and
// Melbourne Airport Rail (Sunshine–Airport).
const FUTURE_NAME = "SRL|Airport Line|Melbourne Airport Rail";
const QUERY =
  `[out:json][timeout:240];(` +
  `way["railway"="rail"](${BBOX});` +
  `way["railway"~"^(construction|proposed)$"]["name"~"${FUTURE_NAME}",i](${BBOX_METRO});` +
  `);(._;>;);out;`;
const CACHE_KEY = "rail-network";
const CACHE_MS = 7 * 86400000;
// Just over the query's server-side [timeout:240]. Node's fetch has no default timeout, so a stalled
// connection would hang forever; aborting rejects it, falling through to the next endpoint.
const FETCH_TIMEOUT_MS = 250_000;

let pending: Promise<TramTracks> | null = null;

// The timer stays armed through response.json(), so a mid-stream stall aborts too.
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
    id: number;
    lat?: number;
    lon?: number;
    nodes?: number[];
    tags?: Record<string, string>;
    type: string;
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

// Sizes for /api/debug/memory.
registerCache("osmrail", cache);
