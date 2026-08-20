import { OsmNode, OsmWay, TramTracks } from "@/types/tramtracks";
import cache from "memory-cache";
import { getTimestamp } from "../lib/timestamp";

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
