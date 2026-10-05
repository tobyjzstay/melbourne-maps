import { OsmNode, OsmWay, TrackLayout, TramTracks } from "@/types/tramtracks";
import cache from "memory-cache";
import { promisify } from "node:util";
import { gzip as gzipCb } from "node:zlib";
import { TRAM_TRACK_PATH } from "./gtfs-data";
import { getTrackBlob } from "./track-blob";
import { getTimestamp } from "../lib/timestamp";

export type { TrackLayout };

const gzip = promisify(gzipCb);

// The gzipped GeoJSON blob served by /api/tram-track. Served from the pre-built blob (offline
// `pnpm run generate:tracks`) for an instant first response; falls back to a live Overpass build when
// the blob is missing. Cached in memory against the file's own identity, so a regenerate is picked up
// without a restart (see getTrackBlob). Shared by the route and the startup warmer
// (instrumentation.ts) so any client's first query is already ready.
export async function getTramTrackBlob(): Promise<Buffer> {
  return getTrackBlob("tram-track", TRAM_TRACK_PATH, async () =>
    gzip(JSON.stringify(buildTrackLayout(await getTramTracks()))),
  );
}

// Resolve node ids to GeoJSON coordinates — shared by the runtime endpoint and the offline pre-builder.
export function buildTrackLayout(tracks: TramTracks): TrackLayout {
  const features = tracks.ways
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

// Physical tram track network from OpenStreetMap (geometry + topology: switches,
// crossovers, and per-track direction). This is what GTFS shapes can't provide.
// Tried in order — the public .de instance is frequently busy/rate-limited, so we fall back to a mirror.
const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const BBOX = "-38.05,144.84,-37.66,145.18"; // Melbourne metro tram area
// Operational track, plus the track that is still in the road with nothing running on it. OSM retags a
// line out of service as `railway=disused` + `disused:railway=tram`, so asking for `railway=tram` alone
// missed every metre of it — 1.9 km on Domain Road and 0.8 km on Park Street, South Yarra, closed since
// 2017 for the Metro Tunnel works and still wired, still joined to the St Kilda Road network.
//
// The disused half additionally requires `electrified`, which is what separates track a tram could run
// on from track it could not: no overhead, no tram. In practice it drops two five-metre `service=yard`
// stubs at St Georges Road / Miller Street — rails with no wire, in a junction full of live track, that
// are not part of the network in any useful sense.
//
// `abandoned:` and `razed:` are deliberately NOT asked for. Those mean the rails are gone (lifted, or
// paved over), and drawing them would put track on the map that isn't on the ground.
const QUERY = `[out:json][timeout:180];(way["railway"="tram"](${BBOX});way["disused:railway"="tram"]["electrified"](${BBOX}););(._;>;);out;`;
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

function parseOneway(value?: string): { backward: boolean; forward: boolean } {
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
      const { forward, backward } = parseOneway(el.tags?.oneway);
      // `railway=tram` wins if a way somehow carries both: an operational tag is a statement about
      // today, the disused one about what it used to be.
      const disused =
        el.tags?.railway !== "tram" && el.tags?.["disused:railway"] === "tram";
      ways.push({
        id: el.id,
        nodes: el.nodes,
        forward,
        backward,
        ...(disused ? { disused } : {}),
        service: el.tags?.service,
        maxspeed: parseMaxspeed(el.tags?.maxspeed),
      });
    }
  }

  return { nodes, ways };
}
