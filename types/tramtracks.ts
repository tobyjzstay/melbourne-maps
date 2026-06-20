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
