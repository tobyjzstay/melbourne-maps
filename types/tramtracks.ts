import { Point } from "@/app/lib/geo";

export type OsmNode = {
  id: number;
  point: Point;
  isSwitch: boolean;
};

export type OsmWay = {
  id: number;
  nodes: number[];
  /** traversable in node order */
  forward: boolean;
  /** traversable in reverse node order */
  backward: boolean;
  service?: string;
  /** km/h, if tagged */
  maxspeed?: number;
  /** rail only: raw OSM tags used to categorise the network */
  gauge?: string;
  usage?: string;
  /** raw `railway` tag ("rail" for existing; "construction"/"proposed" for future lines like the SRL) */
  railway?: string;
  /** OSM `name` tag, kept for future lines so SRL segments can be identified */
  name?: string;
};

export type TramTracks = {
  nodes: Map<number, OsmNode>;
  ways: OsmWay[];
};

// Drawable tram track geometry as GeoJSON — one LineString per OSM way, coordinates in [lng, lat] order.
// The exact payload /api/tram-track returns and TramTrack draws (no per-way properties: the map only
// renders the lines; direction/service live in the raw TramTracks used by the routing graph).
export type TrackLayout = {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    properties: Record<string, never>;
    geometry: { type: "LineString"; coordinates: [number, number][] };
  }[];
};

// Drawable heavy-rail geometry as GeoJSON — one LineString per OSM way, coordinates in [lng, lat] order.
// The payload /api/rail-track returns and RailTrack draws. Unlike tram tracks it carries per-way
// properties the client filters on: gauge bucket, usage, service (siding/yard) and status (existing vs
// construction/proposed future lines), plus name for identifying future corridors.
export type RailLayout = {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    properties: {
      service: string | null;
      gauge: string;
      usage: string;
      status: string;
      name: string;
    };
    geometry: { type: "LineString"; coordinates: [number, number][] };
  }[];
};

export type RouteResult = {
  found: boolean;
  path: Point[];
  distance_m: number;
  duration_s: number;
};
