import { RouteId } from "@/generated/route-ids";
import { Feed } from "@/types/feed";
import { Route, Shape, Stop, Trip } from "@/types/gtfs";
import { StopInfo } from "@/types/tramtracker";
import { COLORS } from "./constants";
import { VariantKind } from "./lib/variants";

const Z_INDEX_BUFFER = 10000;

// Stable per-route stacking order: each route's index in the generated RouteId
// enum (ordered by mode then route number). Used as the getZIndex tiebreaker so
// vehicle markers stack consistently by route rather than by arbitrary vehicle
// id (which is non-numeric — and thus 0 — for buses). Unknown routes stack last.
const ROUTE_Z_ORDER: Map<string, number> = new Map(Object.values(RouteId).map((id, i) => [id, i]));
export function routeZOrder(routeId: string): number {
  return ROUTE_Z_ORDER.get(routeId) ?? ROUTE_Z_ORDER.size;
}

// Ordered low → high stacking; getZIndex turns a layer + id into a z-index, so
// "tracks beneath routes beneath vehicles" is enforced here, not by magic numbers.
export enum ZIndexLayer {
  TRACK,
  POLYLINE,
  POLYLINE_SELECTED,
  STOP,
  STOP_LABEL,
  MARKER_STALE,
  MARKER,
}

export function getRouteColors(route: Route) {
  const norm = (c?: string) => (c ? (c.startsWith("#") ? c : `#${c}`) : undefined);
  const color = norm(route.route_color) ?? COLORS.unknownRoute;
  const textColor = norm(route.route_text_color) ?? COLORS.white;
  return {
    backgroundColor: color,
    polylineColor: color,
    textColor,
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

// Decode {g, s, m} from the main shapes endpoint: geometry for main shapes
// plus metadata for all shapes. Returns null on failure.
export async function getMainShapes(): Promise<{
  shapesMap: Map<string, Shape[]>;
  metaMap: Map<string, ShapeMeta>;
} | null> {
  const response = await fetch("/api/gtfs/shapes?main_only=true");
  if (!response.ok) return null;
  try {
    const payload = (await response.json()) as {
      g?: number[][];
      s?: Record<string, number>;
      m?: Record<string, ShapeMeta>;
    };
    const shapesMap = decodeCompactShapes(payload);
    const metaMap = new Map<string, ShapeMeta>();
    if (payload.m) {
      for (const [shapeId, meta] of Object.entries(payload.m)) metaMap.set(shapeId, meta);
    }
    return { shapesMap, metaMap };
  } catch (error) {
    console.error("Unable to parse main shapes.", error);
    return null;
  }
}

// Suburban Rail Loop synthetic routes + shapes + metadata (from /api/srl, built
// out of OpenStreetMap construction/proposed ways). Shaped like the main-shapes
// payload so it decodes with the same helper; the caller merges it into the GTFS
// route/shape/meta maps so the SRL renders and behaves like any other mode.
// Synthetic future-rail lines (SRL, Melbourne Airport Rail) built server-side from
// OpenStreetMap. Shaped like the main-shapes payload so it decodes with the same
// helper; the caller merges it into the GTFS route/shape/meta/stop maps so the line
// renders and behaves like any other mode. `feed` tags its stations for the mode.
async function getFutureRailData(
  url: string,
  feed: Feed,
): Promise<{
  routes: Route[];
  shapesMap: Map<string, Shape[]>;
  metaMap: Map<string, ShapeMeta>;
  stops: Stop[];
  stopsByRoute: Map<string, string[]>;
} | null> {
  const response = await fetch(url);
  if (!response.ok) return null;
  try {
    const payload = (await response.json()) as {
      routes?: Route[];
      g?: number[][];
      s?: Record<string, number>;
      m?: Record<string, ShapeMeta>;
      stops?: { stop_id: string; stop_name: string; lat: number; lon: number }[];
      stopsByRoute?: Record<string, string[]>;
    };
    const shapesMap = decodeCompactShapes(payload);
    const metaMap = new Map<string, ShapeMeta>();
    if (payload.m) for (const [shapeId, meta] of Object.entries(payload.m)) metaMap.set(shapeId, meta);
    // Stations → GTFS-shaped Stop records tagged with the mode's feed so they
    // render (in the mode colour) whenever it's enabled.
    const stops: Stop[] = (payload.stops ?? []).map((s) => ({
      stop_id: s.stop_id,
      stop_name: s.stop_name,
      stop_lat: s.lat,
      stop_lon: s.lon,
      feed,
      modes: [feed],
    }));
    const stopsByRoute = new Map<string, string[]>(Object.entries(payload.stopsByRoute ?? {}));
    return { routes: payload.routes ?? [], shapesMap, metaMap, stops, stopsByRoute };
  } catch (error) {
    console.error(`Unable to parse future-rail data (${url}).`, error);
    return null;
  }
}

export const getSrlData = () => getFutureRailData("/api/srl", "srl");
export const getMarData = () => getFutureRailData("/api/mar", "mar");

export async function getShapeById(shapeId: string): Promise<Shape[] | null> {
  const response = await fetch(`/api/gtfs/shapes?shape_id=${encodeURIComponent(shapeId)}`);
  if (!response.ok) return null;
  try {
    const shapeMap = decodeCompactShapes(await response.json());
    return shapeMap.get(shapeId) ?? null;
  } catch {
    return null;
  }
}

// Batch geometry for many shape_ids → Map<shape_id, Shape[]>. POSTed because the
// id list can hold hundreds of live-vehicle shapes (URL-length / HTTP 431).
export async function getShapesByIds(shapeIds: string[]): Promise<Map<string, Shape[]>> {
  if (shapeIds.length === 0) return new Map();
  const response = await fetch("/api/gtfs/shapes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ shape_ids: shapeIds }),
  });
  if (!response.ok) return new Map();
  try {
    return decodeCompactShapes(await response.json());
  } catch {
    return new Map();
  }
}

// Fetch one or more trips by trip_id (comma-separated list accepted).
// Returns Trip[] in the same format as the full trips endpoint, just filtered.
export async function getTripsByIds(tripIds: string[]): Promise<Trip[]> {
  if (tripIds.length === 0) return [];
  // POST rather than a ?trip_id= query string: the id list can hold hundreds of
  // live trips, which would exceed URL-length limits (HTTP 431) as a GET.
  const response = await fetch("/api/gtfs/trips", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trip_ids: tripIds }),
  });
  if (!response.ok) return [];
  try {
    return (await response.json()) as Trip[];
  } catch {
    return [];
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

// Precomputed direction-tick points for every polyline (see /api/route-ticks): a GeoJSON
// FeatureCollection of points, each with { bearing, color }. Returned as-is for the tick layer's
// source; null on failure.
export async function getRouteTicks(): Promise<object | null> {
  try {
    const response = await fetch("/api/route-ticks");
    if (!response.ok) return null;
    return (await response.json()) as object;
  } catch {
    return null;
  }
}

// TramTracker stop names keyed by GTFS stop_id — used to default tram-stop labels to the cleaner
// TramTracker name (see /api/tramtracker/stop-names). Empty map on failure so callers can merge
// unconditionally.
export async function getTramStopNames(): Promise<Map<string, string>> {
  try {
    const response = await fetch("/api/tramtracker/stop-names");
    if (!response.ok) return new Map();
    const obj = (await response.json()) as Record<string, string>;
    return new Map(Object.entries(obj));
  } catch {
    return new Map();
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

export type ShapeMeta = {
  route_id: string;
  trip_id: string;
  headsign: string;
  direction: number;
  kind: VariantKind;
  // Stop-pattern id (from ingest): shapes with the same ordered stop sequence share
  // it. The filter groups variants by this so every unique stopping pattern shows.
  // -1 when the server didn't supply one (older payload / shape without stop_times).
  pattern: number;
  // Per-variant rollups (shared by every shape of the pattern): total trips and a
  // weekday bitmask (bit0=Mon … bit6=Sun) of the days the pattern runs.
  trips: number;
  days: number;
  // Representative trip's scheduled span (first→last stop, seconds). start time + duration estimates a
  // vehicle's journey end, so a long-finished vehicle can be hidden. Optional: synthetic (future-rail)
  // shapes omit it.
  duration?: number;
  // The ingest's chosen main shape for its route+direction (the single is_main winner, not its
  // tails). A route icon treats a shape as main if this is set OR its pattern is the busiest.
  isMain: boolean;
};

// Fetch stop-time rows for a single trip on demand.
export async function getStopTimesForTrip(tripId: string): Promise<import("@/types/gtfs").StopTime[] | null> {
  const res = await fetch(`/api/gtfs/stop-times?trip_id=${encodeURIComponent(tripId)}`);
  if (!res.ok) return null;
  return res.json();
}

// Real-time per-stop delays (seconds) for a live trip, from GTFS-R TripUpdates.
// See /api/gtfs/tripupdates. Used to overlay estimated times on a vehicle's timeline.
export async function getTripStopDelays(tripId: string): Promise<{ stopSequence: number; delay: number | null }[]> {
  const res = await fetch(`/api/gtfs/tripupdates?trip_id=${encodeURIComponent(tripId)}`);
  if (!res.ok) return [];
  const data = (await res.json()) as { updates?: { stopSequence: number; delay: number | null }[] };
  return data.updates ?? [];
}

// TramTracker predicted arrivals (ISO UTC) at each upcoming GTFS stop for a physical
// tram (fleet number = GTFS-RT vehicle.id), plus the running route-variant suffix.
// See /api/tramtracker/run.
export async function getTramTrackerRun(
  tramNo: string,
): Promise<{ stops: { stopId: string; estimated: string }[]; suffix: string; routeNo: string; up: boolean }> {
  const empty = { stops: [], suffix: "", routeNo: "", up: false };
  const res = await fetch(`/api/tramtracker/run?tram_no=${encodeURIComponent(tramNo)}`);
  if (!res.ok) return empty;
  const data = (await res.json()) as {
    stops?: { stopId: string; estimated: string }[];
    suffix?: string;
    routeNo?: string;
    up?: boolean;
  };
  return { stops: data.stops ?? [], suffix: data.suffix ?? "", routeNo: data.routeNo ?? "", up: Boolean(data.up) };
}

// The TramTracker StopNo(s) for a GTFS stop_id (>1 for a 2:1 mapping, empty when
// unmapped). See the debug panel. Lightweight lookup into the offline-built bridge.
export async function getTramTrackerStopNos(stopId: string): Promise<number[]> {
  const res = await fetch(`/api/tramtracker/stop?stop_id=${encodeURIComponent(stopId)}`);
  if (!res.ok) return [];
  const data = (await res.json()) as { stopNos?: number[] };
  return data.stopNos ?? [];
}

// Full TramTracker detail for a stop (accessibility, fare zone, shelter, connecting
// services, …). null when unmapped. See StopInfo in @/types/tramtracker.
export async function getStopInfo(stopId: string): Promise<StopInfo | null> {
  const res = await fetch(`/api/tramtracker/stop-info?stop_id=${encodeURIComponent(stopId)}`);
  if (!res.ok) return null;
  return (await res.json()) as StopInfo | null;
}

// Next arriving services at a stop (schedule + PTV estimates). See /api/departures.
export async function getStopDepartures(
  stopId: string,
): Promise<import("@/types/departures").StopDeparturesResponse | null> {
  const res = await fetch(`/api/departures?stop_id=${encodeURIComponent(stopId)}`);
  if (!res.ok) return null;
  return res.json();
}

// Merged departures across all platforms of a rail station. See /api/departures/station.
export async function getStationDepartures(
  stopIds: string[],
): Promise<import("@/types/departures").StationDeparturesResponse | null> {
  const res = await fetch(`/api/departures/station?stop_ids=${encodeURIComponent(stopIds.join(","))}`);
  if (!res.ok) return null;
  return res.json();
}

// Timetable stop_id → GTFS stop_id, parsed from each stop's stop_url. Bridges
// Rail-replacement bus stops are dedicated stops (served only by the "-R" routes), named
// "… Rail Replacement Bus Stop". They carry a bogus platform_code ("Replacement bus"), so callers
// must exclude them from platform labelling and otherwise treat them as ordinary stops.
export const isRailReplacementStop = (name: string | undefined): boolean =>
  /rail replacement bus stop/i.test(name ?? "");

// PTV GTFS stop names bake in a stop number, e.g. "Glenferrie Rd/Wattletree Rd #45",
// "Bourke St/Collins St #D18" (Docklands), or "23-Victoria St/Sydney Rd". For display we strip just
// the number — a leading "<n>-" stop-sequence prefix and a trailing " #<token>" tram stop number
// (digits, optionally with a letter like the Docklands "D" or a suffix "A") — keeping the full "A/B"
// cross-street name. The leading strip requires a non-digit to follow so it doesn't eat an address
// range like "166-180 Dohertys Rd". Detection helpers (e.g. isRailReplacementStop) must keep using
// the raw name, not this.
export function formatStopName(name: string | undefined | null): string {
  if (!name) return "";
  const cleaned = name
    .replace(/^\d+-(?=\D)/, "") // leading "23-" stop-sequence prefix (not "166-180" address range)
    .replace(/\s*#[A-Za-z0-9]+\s*$/, "") // trailing "#45" / "#D18" / "#7B" stop number
    .trim();
  return cleaned || name;
}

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

export function once<T>(factory: () => T): () => T {
  let value: T;
  let built = false;
  return () => {
    if (!built) {
      value = factory();
      built = true;
    }
    return value;
  };
}
