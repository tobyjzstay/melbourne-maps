import { Point } from "@/app/lib/geo";

export type OsmNode = {
  id: number;
  isSwitch: boolean;
  point: Point;
};

export type OsmWay = {
  /** traversable in reverse node order */
  backward: boolean;
  /** The rails are still in the road, and still wired, but nothing runs on them — OSM's
   *  `railway=disused` + `disused:railway=tram`. Drawn like any other track (it is physically there
   *  and connected), but a routing graph must never traverse it. */
  disused?: boolean;
  /** traversable in node order */
  forward: boolean;
  /** rail only: raw OSM tags used to categorise the network */
  gauge?: string;
  id: number;
  /** km/h, if tagged */
  maxspeed?: number;
  /** OSM `name` tag, kept for future lines so SRL segments can be identified */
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

// Drawable tram track geometry as GeoJSON — one LineString per OSM way, coordinates in [lng, lat] order.
// The exact payload /api/tram-track returns and TramTrack draws (no per-way properties: the map draws
// every metre of physical track the same, in use or not; direction/service live in the raw TramTracks
// used by the routing graph).
export type TrackLayout = {
  features: {
    geometry: { coordinates: [number, number][]; type: "LineString" };
    properties: Record<string, never>;
    type: "Feature";
  }[];
  type: "FeatureCollection";
};

// Heavy-rail (/api/rail-track) shares the tram TrackLayout shape: plain drawable LineStrings, no per-way
// properties. Operational-vs-future and tourist filtering happens at build time (see buildRailLayout), so
// the client draws the whole network as one layer, exactly like trams.
