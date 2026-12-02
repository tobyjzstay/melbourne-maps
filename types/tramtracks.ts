import { Point } from "@/app/lib/geo";

export type OsmNode = {
  id: number;
  isSwitch: boolean;
  point: Point;
};

export type OsmWay = {
  /** traversable in reverse node order */
  backward: boolean;
  /** Physically present and wired but unused (OSM `railway=disused` + `disused:railway=tram`). Drawn like
   *  any track, but a routing graph must never traverse it. */
  disused?: boolean;
  /** traversable in node order */
  forward: boolean;
  /** rail only: raw OSM tags used to categorise the network */
  gauge?: string;
  id: number;
  /** km/h, if tagged */
  maxspeed?: number;
  /** OSM `name`, kept for future lines so SRL segments can be identified. */
  name?: string;
  nodes: number[];
  /** raw `railway` tag ("rail" for existing; "construction"/"proposed" for future lines like the SRL) */
  railway?: string;
  service?: string;
  usage?: string;
};

export type TramTracks = {
  nodes: Map<number, OsmNode>;
  ways: OsmWay[];
};

// Drawable tram track geometry, one LineString per OSM way, [lng, lat]: what /api/tram-track returns. No
// per-way properties, since the map draws all physical track alike; direction/service live in TramTracks.
export type TrackLayout = {
  features: {
    geometry: { coordinates: [number, number][]; type: "LineString" };
    properties: Record<string, never>;
    type: "Feature";
  }[];
  type: "FeatureCollection";
};

// Heavy rail (/api/rail-track) shares TrackLayout: operational-vs-future and tourist filtering happens at
// build time (buildRailLayout), so the client draws the network as one layer.
