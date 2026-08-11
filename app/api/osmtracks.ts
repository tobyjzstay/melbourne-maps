import { OsmNode, OsmWay, TramTracks } from "@/types/tramtracks";
import cache from "memory-cache";
import { getTimestamp } from "../lib/timestamp";

// The drawable tram track layout: one coordinate list per OSM way (flagged one-way
// vs bidirectional), plus switch (point) locations. This is the exact payload the
// /api/tracklayout endpoint returns; the offline builder writes the same shape so
// the two never drift. Coords are [lat, lon].
export type TrackLayout = {
  ways: {
    oneway: boolean;
    service: string | null;
    coords: [number, number][];
  }[];
  switches: [number, number][];
};

// Resolve node ids to coordinates and split switches out — shared by the runtime
// endpoint and the offline pre-builder.
export function buildTrackLayout(tracks: TramTracks): TrackLayout {
  const ways = tracks.ways
    .map((way) => {
      const coords: [number, number][] = [];
      for (const id of way.nodes) {
        const node = tracks.nodes.get(id);
        if (node) coords.push([node.point.latitude, node.point.longitude]);
      }
      return {
        oneway: !(way.forward && way.backward),
        service: way.service ?? null,
        coords,
      };
    })
    .filter((way) => way.coords.length >= 2);

  const switches: [number, number][] = [];
  tracks.nodes.forEach((node) => {
    if (node.isSwitch)
      switches.push([node.point.latitude, node.point.longitude]);
  });

  return { ways, switches };
}

// Physical tram track network from OpenStreetMap (geometry + topology: switches,
// crossovers, and per-track direction). This is what GTFS shapes can't provide.
const OVERPASS = "https://overpass-api.de/api/interpreter";
const BBOX = "-38.05,144.84,-37.66,145.18"; // Melbourne metro tram area
const QUERY = `[out:json][timeout:180];way["railway"="tram"](${BBOX});(._;>;);out;`;
const CACHE_KEY = "tram-tracks";
const CACHE_MS = 7 * 86400000; // the rail network barely changes

let pending: Promise<TramTracks> | null = null;

export async function getTramTracks(): Promise<TramTracks> {
  const cached = cache.get(CACHE_KEY) as TramTracks | null;
  if (cached) return cached;
  if (pending) return pending;

  pending = (async () => {
    try {
      const response = await fetch(OVERPASS, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "melbourne-maps/0.1 (tram track routing)",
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
