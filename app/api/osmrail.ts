import { OsmNode, OsmWay, TramTracks } from "@/types/tramtracks";
import cache from "memory-cache";
import { getTimestamp } from "../lib/timestamp";

// Physical rail network (heavy rail) in Victoria from OpenStreetMap.
// Uses the same node/way structure as tram tracks — reuses TramTracks type.
const OVERPASS = "https://overpass-api.de/api/interpreter";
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

let pending: Promise<TramTracks> | null = null;

export async function getRailNetwork(): Promise<TramTracks> {
  const cached = cache.get(CACHE_KEY) as TramTracks | null;
  if (cached) return cached;
  if (pending) return pending;

  pending = (async () => {
    try {
      const response = await fetch(OVERPASS, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "melbourne-maps/0.1 (rail network rendering)",
        },
        body: `data=${encodeURIComponent(QUERY)}`,
        cache: "no-store",
      });
      console.info(getTimestamp(), "POST", response.status, OVERPASS);
      if (!response.ok) throw new Error(`Overpass ${response.status}`);
      const tracks = parse(await response.json());
      cache.put(CACHE_KEY, tracks, CACHE_MS);
      return tracks;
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
