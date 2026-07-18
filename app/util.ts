import { Route, Shape, Stop, Trip } from "@/types/gtfs";
import { COLORS } from "./constants";
import { routeColorOverride } from "./lib/route-colors";

const Z_INDEX_BUFFER = 50000;

export { RouteType } from "@/types/gtfs/route";

// Ordered low → high stacking; getZIndex turns a layer + id into a z-index, so
// "tracks beneath routes beneath vehicles" is enforced here, not by magic numbers.
export enum ZIndexLayer {
  TRACK,
  TRACK_SWITCH,
  POLYLINE,
  POLYLINE_SELECTED,
  STOP,
  NAV_ROUTE,
  MARKER_STALE,
  MARKER,
  NAV_PIN,
}

export function getRouteColors(route: Route) {
  const norm = (c?: string) => (c ? (c.startsWith("#") ? c : `#${c}`) : undefined);
  const color = routeColorOverride(route.route_id) ?? norm(route.route_color) ?? COLORS.defaultTram;
  const textColor = norm(route.route_text_color) ?? COLORS.white;
  return {
    backgroundColor: color,
    polylineColor: color,
    strokeColor: COLORS.white,
    textColor,
    typeColor: COLORS.defaultTram,
  };
}

export async function getRouteMap() {
  const response = await fetch("/api/gtfs/routes");
  if (!response.ok) return null;
  try {
    const routes: Route[] = await response.json();
    const routeMap = new Map<Route["route_id"], Route>();
    for (const route of routes) routeMap.set(route.route_id, route);
    return routeMap;
  } catch (error) {
    console.error("Unable to parse routes.", error);
    return null;
  }
}

// Turn a flat [lat, lon, ...] array (sequence-ordered) into Shape points.
function coordsToShapes(coords: number[]): Shape[] {
  const shapes: Shape[] = [];
  for (let i = 0; i < coords.length; i += 2) {
    shapes.push({
      shape_id: "",
      shape_pt_lat: coords[i],
      shape_pt_lon: coords[i + 1],
      shape_pt_sequence: i >> 1,
    });
  }
  return shapes;
}

// Accepts either the deduped form { g: [geometries], s: { shape_id: index } }
// or the legacy { [shape_id]: [lat, lon, ...] }. In the deduped form every
// duplicate shape_id shares one geometry array (smaller payload + less memory).
function decodeCompactShapes(payload: unknown): Map<string, Shape[]> {
  const shapeMap = new Map<string, Shape[]>();
  const p = payload as { g?: number[][]; s?: Record<string, number> } & Record<string, number[]>;
  if (Array.isArray(p.g) && p.s) {
    const geometries = p.g.map(coordsToShapes);
    for (const [shape_id, index] of Object.entries(p.s)) {
      const geom = geometries[index];
      if (geom) shapeMap.set(shape_id, geom);
    }
    return shapeMap;
  }
  for (const [shape_id, coords] of Object.entries(p as Record<string, number[]>)) {
    shapeMap.set(shape_id, coordsToShapes(coords));
  }
  return shapeMap;
}

export async function getShapeMap() {
  const response = await fetch("/api/gtfs/shapes");
  if (!response.ok) return null;
  try {
    return decodeCompactShapes(await response.json());
  } catch (error) {
    console.error("Unable to parse shapes.", error);
    return null;
  }
}

export async function getStopMap() {
  const response = await fetch("/api/gtfs/stops");
  if (!response.ok) return null;
  try {
    const stops: Stop[] = await response.json();
    const stopMap = new Map<Stop["stop_id"], Stop>();
    for (const stop of stops) stopMap.set(stop.stop_id, stop);
    return stopMap;
  } catch (error) {
    console.error("Unable to parse stops.", error);
    return null;
  }
}

export async function getTripMap() {
  const response = await fetch("/api/gtfs/trips");
  if (!response.ok) return null;
  try {
    const trips: Trip[] = await response.json();
    const tripMap = new Map<Trip["trip_id"], Trip>();
    for (const trip of trips) tripMap.set(trip.trip_id, trip);
    return tripMap;
  } catch (error) {
    console.error("Unable to parse trips.", error);
    return null;
  }
}

// Fetch stop-time rows for a single trip on demand.
export async function getStopTimesForTrip(tripId: string): Promise<import("@/types/gtfs").StopTime[] | null> {
  const res = await fetch(`/api/gtfs/stop-times?trip_id=${encodeURIComponent(tripId)}`);
  if (!res.ok) return null;
  return res.json();
}

// { shape_id → ordered GTFS stop_ids } — each variant's stops from stop_times.
export async function getShapeStopsMap(): Promise<Map<string, string[]> | null> {
  const response = await fetch("/api/shape-stops");
  if (!response.ok) return null;
  try {
    const obj = (await response.json()) as Record<string, string[]>;
    return new Map(Object.entries(obj));
  } catch (error) {
    console.error("Unable to parse shape stops.", error);
    return null;
  }
}

export async function getActiveShapeIds(): Promise<string[] | null> {
  const response = await fetch("/api/active-shapes");
  if (!response.ok) return null;
  try {
    return (await response.json()) as string[];
  } catch {
    return null;
  }
}

// Timetable stop_id → GTFS stop_id, parsed from each stop's stop_url. Bridges
// the PTV Timetable run pattern's (Timetable) stop_ids onto the GTFS stops the
// map renders. Purely an id-to-id bridge.
export function buildTimetableToGtfs(stopMap: Map<string, Stop> | null): Map<number, string> {
  const m = new Map<number, string>();
  stopMap?.forEach((s) => {
    const mm = /\/stop\/(\d+)\//.exec(String(s.stop_url ?? ""));
    if (mm) m.set(Number(mm[1]), s.stop_id);
  });
  return m;
}

export function getZIndex(id: number, layer: ZIndexLayer) {
  return Z_INDEX_BUFFER * (layer + 1) - id;
}

export function getKey(urlString: string) {
  const url = new URL(urlString);
  return url.pathname;
}

export function getTimestamp() {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `[${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate(),
  )} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}]`;
}

// Compute [minLng, minLat] / [maxLng, maxLat] bounds for a shape, for use with
// map.fitBounds(). Returns null if the shape has no points.
export function shapeBounds(shapes: Shape[]): [[number, number], [number, number]] | null {
  let minLng = Infinity,
    maxLng = -Infinity,
    minLat = Infinity,
    maxLat = -Infinity;
  for (const s of shapes) {
    if (s.shape_pt_lon < minLng) minLng = s.shape_pt_lon;
    if (s.shape_pt_lon > maxLng) maxLng = s.shape_pt_lon;
    if (s.shape_pt_lat < minLat) minLat = s.shape_pt_lat;
    if (s.shape_pt_lat > maxLat) maxLat = s.shape_pt_lat;
  }
  if (!isFinite(minLng)) return null;
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}


export function num(value: unknown): number {
  if (value == null) return 0;
  // protobuf.js may represent 64-bit ints as Long objects.
  if (typeof value === "object" && "toNumber" in (value as object))
    return (value as { toNumber: () => number }).toNumber();
  return Number(value);
}
