export type LatLng = { lat: number; lng: number };

export type OsmNode = {
  id: number;
  lat: number;
  lon: number;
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

export type RouteResult = {
  found: boolean;
  path: LatLng[];
  distance_m: number;
  duration_s: number;
};
