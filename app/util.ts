import { Disruption, ServiceAlertsResponse } from "@/types/disruptions";
import { Route, Shape, Stop, Trip } from "@/types/gtfs";
import { TramSweep } from "@/types/tram-sweep";
import { StopInfo, UnmappedTramStop } from "@/types/tramtracker";
import { VariantKind } from "./lib/variants";

/**
 * fetch that RESOLVES on a network failure instead of rejecting, retrying a transient one first.
 *
 * Every loader below is called from a bare `.then()` in a hook, so a rejecting fetch became an unhandled
 * rejection AND left the app with nothing: `Promise.all([getRouteMap(), getMainShapes()])` in useMapData
 * skips both setState calls if either side throws, so routeMap stays null, the filter shows every mode
 * with 0 routes and its checkboxes disabled, and the map draws only the base style. One dropped request
 * emptied the whole UI, with no retry and no way back short of a reload — which is exactly what a phone
 * on wifi does to a 5.5 MB request. Reported on Firefox for Android, whose word for it is "The operation
 * was aborted".
 *
 * Returning null rather than throwing makes that structural: the callers already handle a null response
 * (they all do `if (!res?.ok) return <fallback>`), so a failure now degrades to the same state as an HTTP
 * error instead of taking the caller's whole promise chain with it.
 *
 * Retries only a REJECTION — a network-level failure, which is the transient kind. An HTTP error is
 * returned as-is for the caller to read, and a caller-driven abort (a signal it passed) is honoured
 * rather than retried.
 */
/** How long to wait before each retry. Its length is how many retries there are. */
export const RETRY_BACKOFF_MS = [300, 1200];

/**
 * GET requests currently in flight, by url, so a second caller joins the first instead of opening its
 * own connection.
 *
 * React StrictMode runs every effect twice in development, so the app asked for all six of its startup
 * payloads twice — measured from a phone, 12 requests inside two seconds. Firefox allows six connections
 * per host over HTTP/1.1, so half of them queued behind the big bodies and waited THIRTY-SIX SECONDS for
 * a connection while route-ticks and stops streamed 33 MB and 9.6 MB. A minute-long load is a minute in
 * which a phone can sleep the tab or change networks, which is how the load came to fail at all.
 *
 * Deduping is the fix rather than turning StrictMode off: the doubling is a symptom, and one request per
 * url is what should have been happening in production too.
 */
const inFlight = new Map<string, Promise<Response | null>>();

export async function tryFetch(
  input: string,
  init?: RequestInit,
  backoffMs: readonly number[] = RETRY_BACKOFF_MS,
): Promise<Response | null> {
  // Only GETs. A POST has a body and can have side effects, so two of them are two requests.
  const shareable = !init?.method || init.method.toUpperCase() === "GET";
  if (shareable) {
    // The lookup and the registration below must both happen before this function's first `await`.
    // They did not at first, and two callers arriving in the same tick both missed the map and both
    // opened a request — the exact thing this is here to stop.
    const shared = inFlight.get(input);
    if (shared) {
      const response = await shared;
      if (!response) return null;
      try {
        return response.clone();
      } catch {
        // Already read, which clone() cannot undo. Falls through to its own request, which is what it
        // would have done anyway.
      }
    } else {
      const request = attemptFetch(input, init, backoffMs);
      inFlight.set(input, request);
      try {
        return await request;
      } finally {
        inFlight.delete(input);
      }
    }
  }
  return attemptFetch(input, init, backoffMs);
}

async function attemptFetch(
  input: string,
  init: RequestInit | undefined,
  backoffMs: readonly number[],
): Promise<Response | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(input, init);
    } catch (error) {
      if (init?.signal?.aborted) return null; // the caller asked to stop; don't fight it
      if (attempt >= backoffMs.length) {
        console.error(
          `Request failed after ${attempt + 1} attempt(s):`,
          input,
          error,
        );
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, backoffMs[attempt]));
    }
  }
}

// Active service alerts (disruptions) across all modes. Empty when the feed isn't configured.
export async function getServiceAlerts(): Promise<Disruption[]> {
  try {
    const res = await tryFetch("/api/gtfs/servicealerts");
    if (!res?.ok) return [];
    const { disruptions } = (await res.json()) as ServiceAlertsResponse;
    return disruptions ?? [];
  } catch {
    return [];
  }
}

export async function getRouteMap() {
  const response = await tryFetch("/api/gtfs/routes");
  if (!response?.ok) return null;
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
  const p = payload as { g?: number[][]; s?: Record<string, number> } & Record<
    string,
    number[]
  >;
  if (Array.isArray(p.g) && p.s) {
    const geometries = p.g.map(coordsToShapes);
    for (const [shape_id, index] of Object.entries(p.s)) {
      const geom = geometries[index];
      if (geom) shapeMap.set(shape_id, geom);
    }
    return shapeMap;
  }
  for (const [shape_id, coords] of Object.entries(
    p as Record<string, number[]>,
  )) {
    shapeMap.set(shape_id, coordsToShapes(coords));
  }
  return shapeMap;
}

export async function getShapeMap() {
  const response = await tryFetch("/api/gtfs/shapes");
  if (!response?.ok) return null;
  try {
    return decodeCompactShapes(await response.json());
  } catch (error) {
    console.error("Unable to parse shapes.", error);
    return null;
  }
}

// Decode {g, s, m} from the main shapes endpoint: geometry for main shapes
// plus metadata for all shapes. Returns null on failure.
// pattern id → its weekly timetable: 7 arrays (Mon=0 … Sun=6) of sorted first-stop departure minutes-
// since-midnight. Drives the filter's time-aware status dot (see app/filters/status.ts).
export type PatternSchedule = Map<number, number[][]>;

/** The query for a narrowed main-shapes request — see getMainShapesData for what `feeds` filters. */
const mainShapesQuery = (feeds?: Iterable<string>, geometryOnly = false) => {
  const list = feeds ? [...feeds] : null;
  return (
    "/api/gtfs/shapes?main_only=true" +
    (list ? `&feeds=${encodeURIComponent(list.sort().join(","))}` : "") +
    (geometryOnly ? "&geometry=1" : "")
  );
};

/**
 * Geometry for feeds loaded after the first paint, when a mode is switched on.
 *
 * Only `g`/`s` come back — the metadata and schedule arrived with the initial load and cover every feed
 * already, so asking again would re-send and re-parse 5.5 MB for nothing.
 */
export async function getFeedGeometry(
  feeds: Iterable<string>,
): Promise<Map<string, Shape[]> | null> {
  const response = await tryFetch(mainShapesQuery(feeds, true));
  if (!response?.ok) return null;
  try {
    return decodeCompactShapes(await response.json());
  } catch (error) {
    console.error("Unable to parse feed geometry.", error);
    return null;
  }
}

export async function getMainShapes(feeds?: Iterable<string>): Promise<{
  metaMap: Map<string, ShapeMeta>;
  patternSchedule: PatternSchedule;
  shapesMap: Map<string, Shape[]>;
} | null> {
  const response = await tryFetch(mainShapesQuery(feeds));
  if (!response?.ok) return null;
  try {
    const payload = (await response.json()) as {
      g?: number[][];
      m?: Record<string, ShapeMeta>;
      p?: Record<string, number[][]>;
      s?: Record<string, number>;
    };
    const shapesMap = decodeCompactShapes(payload);
    const metaMap = new Map<string, ShapeMeta>();
    if (payload.m) {
      for (const [shapeId, meta] of Object.entries(payload.m))
        metaMap.set(shapeId, meta);
    }
    const patternSchedule: PatternSchedule = new Map();
    if (payload.p) {
      for (const [pattern, byDay] of Object.entries(payload.p))
        patternSchedule.set(Number(pattern), byDay);
    }
    return { shapesMap, metaMap, patternSchedule };
  } catch (error) {
    console.error("Unable to parse main shapes.", error);
    return null;
  }
}

export async function getShapeById(shapeId: string): Promise<Shape[] | null> {
  const response = await tryFetch(
    `/api/gtfs/shapes?shape_id=${encodeURIComponent(shapeId)}`,
  );
  if (!response?.ok) return null;
  try {
    const shapeMap = decodeCompactShapes(await response.json());
    return shapeMap.get(shapeId) ?? null;
  } catch {
    return null;
  }
}

// Batch geometry for many shape_ids → Map<shape_id, Shape[]>. POSTed because the
// id list can hold hundreds of live-vehicle shapes (URL-length / HTTP 431).
export async function getShapesByIds(
  shapeIds: string[],
): Promise<Map<string, Shape[]>> {
  if (shapeIds.length === 0) return new Map();
  const response = await tryFetch("/api/gtfs/shapes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ shape_ids: shapeIds }),
  });
  if (!response?.ok) return new Map();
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
  const response = await tryFetch("/api/gtfs/trips", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trip_ids: tripIds }),
  });
  if (!response?.ok) return [];
  try {
    return (await response.json()) as Trip[];
  } catch {
    return [];
  }
}

// Dominant travel direction per platform stop (GTFS direction_id 0 Outbound / 1 Inbound, or null when
// ambiguous). GTFS carries no direction on a stop, so it's derived from the trips calling there — used
// for the station Platforms list's Inbound/Outbound chip.
export async function getPlatformDirections(
  stopIds: string[],
): Promise<Record<string, 0 | 1 | null>> {
  if (stopIds.length === 0) return {};
  const res = await tryFetch(
    `/api/gtfs/platform-directions?stop_ids=${encodeURIComponent(stopIds.join(","))}`,
  );
  if (!res?.ok) return {};
  try {
    return (await res.json()) as Record<string, 0 | 1 | null>;
  } catch {
    return {};
  }
}

export async function getStopMap() {
  const response = await tryFetch("/api/gtfs/stops");
  if (!response?.ok) return null;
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
    const response = await tryFetch("/api/route-ticks");
    if (!response?.ok) return null;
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
    const response = await tryFetch("/api/tramtracker/stop-names");
    if (!response?.ok) return new Map();
    const obj = (await response.json()) as Record<string, string>;
    return new Map(Object.entries(obj));
  } catch {
    return new Map();
  }
}

// The stops TramTracker serves that the bridge has no GTFS id for. Fetched once alongside the stop map:
// they are not in it (there is no GTFS stop to be in it) but they are searchable, drawable and openable
// like any other stop. See /api/tramtracker/unmapped-stops.
export async function getUnmappedTramStops(): Promise<UnmappedTramStop[]> {
  try {
    const response = await tryFetch("/api/tramtracker/unmapped-stops");
    if (!response?.ok) return [];
    return (await response.json()) as UnmappedTramStop[];
  } catch {
    return [];
  }
}

export async function getTripMap() {
  const response = await tryFetch("/api/gtfs/trips");
  if (!response?.ok) return null;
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
  // This shape came from an ARCHIVED weekly feed and is absent from the current one — the live payload
  // never sets it, and the merge gives live priority, so a meta still carrying it is one the feed has
  // dropped. Drives the stale treatment in the filter list. See app/hooks/useShapeArchive.ts.
  //
  // It carries the payload's geometry index rather than just a flag, because that index is an EXACT
  // identity: the server dedupes archived geometry byte for byte, so two archived shapes share an index
  // only if their coordinates are identical. The variant grouping keys on it instead of falling back to
  // shapeFingerprint, which is start|mid|end|count and would merge two paths that differ in the middle —
  // six such pairs exist in the current archive.
  archived?: { geom: number };
  // All-time weekday footprint (union of every service period, from ingest's pat_days) — the day badge.
  days: number;
  direction: number;
  // Representative trip's scheduled span (first→last stop, seconds). start time + duration estimates a
  // vehicle's journey end, so a long-finished vehicle can be hidden. Optional: synthetic (future-rail)
  // shapes omit it.
  duration?: number;
  // Geometry id (DB geom_idx) — the stable key shared with route-ticks' `geom` property. Shapes that are
  // reissues of the same physical path share it; used to match a selection's drawn shapes to their ticks.
  geom?: number;
  headsign: string;
  // The ingest's chosen main shape for its route+direction (the single is_main winner, not its
  // tails). A route icon treats a shape as main if this is set OR its pattern is the busiest.
  isMain: boolean;
  kind: VariantKind;
  // Whether this shape is drawn on the default map: the is_main winner, or a canonical-line shape (the
  // maximal stopping patterns, subset "shorter versions" dropped) for metro + buses. Only these shapes'
  // geometry is downloaded by default. Drives the routes-line filter + the variant "rendered" badge.
  mainLine?: boolean;
  // Variant-merge group (from build-skips): the pattern id of the ALL-STOPS member among the patterns
  // that share this one's full physical path (stops with skips reinserted) AND headsign — so an express
  // and the all-stops variant it runs past collapse to one. null when it merges with nothing. Doubles as
  // the group's canonical representative: a shape whose own `pattern` equals this is the member whose
  // stop_times cover every stop in the merged variant. See [[variant-merge-feature]].
  mergeGroup?: number | null;
  // An ARCHIVED shape's merge target: the shape_id of the CURRENT variant it belongs in — an express
  // against the all-stops run it shares a path and headsign with. See adoptMergeTargets, which copies
  // that variant's grouping onto this meta so the two become one row, exactly as build-skips' merge_group
  // does for two live patterns.
  mergeWith?: string;
  // Parent-station variant group: an id shared by every pattern with the same (route, direction,
  // PARENT-station sequence). It collapses trains' platform-only variants (metro stops have parent
  // stations) while leaving trams/buses per-pattern (no parents → parent sequence == stop sequence).
  // Computed in getShapes.
  //
  // NOT a replacement for mergeGroup, though it was once described as one — and that is exactly how
  // route 59 came to show two "main" entries to Airport West. A parent group is built from the stop
  // sequence, so an express and its all-stops twin land in DIFFERENT parent groups by definition. The
  // two are unioned; see variantKeys in app/lib/variants.ts.
  parentGroup?: number | null;
  // Stop-pattern id (from ingest): shapes with the same ordered stop sequence share
  // it. The filter groups variants by this so every unique stopping pattern shows.
  // -1 when the server didn't supply one (older payload / shape without stop_times).
  pattern: number;
  route_id: string;
  // Whether this variant SKIPS stops — its stop pattern runs a "skip edge" (from the skips table),
  // passing stations an all-stops pattern serves (an express/limited). false for all-stops patterns
  // and for modes without skips (trams/buses). Drives the "all-stops shapes" debug view.
  skips?: boolean;
  trip_id: string;
  // Per-variant rollups (shared by every shape of the pattern): total trips and a
  // weekday bitmask (bit0=Mon … bit6=Sun) of the days the pattern runs.
  trips: number;
  // Service validity window (YYYYMMDD): earliest start … latest end across the pattern's service_ids.
  // The info panel shows the period the day badge applies over. null when unknown (no calendar row).
  validFrom?: string | null;
  validTo?: string | null;
};

// Fetch stop-time rows for a single trip on demand.
export async function getStopTimesForTrip(
  tripId: string,
): Promise<import("@/types/gtfs").StopTime[] | null> {
  const res = await tryFetch(
    `/api/gtfs/stop-times?trip_id=${encodeURIComponent(tripId)}`,
  );
  if (!res?.ok) return null;
  return res.json();
}

// The UNION of stops served by a merged variant's shapes (all group patterns), in physical order —
// so a merged variant's timeline shows every stop as served, not an express member's skips greyed.
export async function getVariantStops(
  shapeIds: string[],
): Promise<import("@/types/gtfs").StopTime[]> {
  const res = await tryFetch(
    `/api/gtfs/stop-times?shapes=${encodeURIComponent(shapeIds.join(","))}`,
  );
  if (!res?.ok) return [];
  return res.json();
}

// Stations the trip passes without stopping (express runs), grouped by the served stop_sequence they
// follow — see app/api/util.ts getSkipsData. Empty for all-stops trips.
export type TripSkip = {
  afterStopSequence: number;
  stops: {
    stop_id: string;
    stop_lat: number | null;
    stop_lon: number | null;
    stop_name: string;
    wheelchair_boarding: number | null;
  }[];
};

export async function getSkipsForTrip(tripId: string): Promise<TripSkip[]> {
  const res = await tryFetch(
    `/api/gtfs/skips?trip_id=${encodeURIComponent(tripId)}`,
  );
  if (!res?.ok) return [];
  return res.json();
}

// Upcoming scheduled trips running a shape (variant) — the "trip list" for a selected variant.
// On-demand: fetched only when a shape is selected, so nothing is held resident. See getShapeTrips.
export type ShapeTrip = {
  destination: string;
  directionId: number | null;
  end?: string; // UTC ISO of the trip's last-stop arrival — bounds its running window precisely
  /** The stop that time belongs to, so a live estimate for the SAME stop can be shown beside it — which
   *  is what makes a Services row read like a stop-timeline row. Null when the trip has no stop_times. */
  originStopId?: string | null;
  routeId?: string | null;
  /** UTC ISO of the trip's FIRST-stop departure, from the static timetable — `COALESCE(departure_time,
   *  arrival_time)` at the lowest stop_sequence, placed on the service day the trip belongs to. This is
   *  what a Services row shows. GTFS-R has no equivalent: it publishes a start_time (unreliable for trams
   *  here) and per-stop delays, not a scheduled origin. */
  scheduled: string;
  serviceDate: string;
  // The trip's own shape + route — set for a block (per-vehicle) list, where consecutive trips can run
  // different variants AND different lines (a train works one route inbound, another outbound). Omitted
  // for a shape (per-variant) list, where every trip shares the caller's known shape/route.
  shapeId?: string | null;
  tripId: string;
  // True when this is a vehicle's CURRENT trip that isn't scheduled today (an off-schedule / added run) —
  // the Services row then reads UNSCHEDULED (amber), not LIVE. Set by getTripOrigins.
  unscheduled?: boolean;
};

// A single shape, or several (a merged variant) whose trips are combined into one list.
//
// `at` is the debug instant, when one is held: which trips run, and whether they are scheduled at all,
// is a question about a service DAY, so a board shown for a past moment has to ask about that day.
export async function getShapeTrips(
  shapeId: string | string[],
  at?: number | null,
): Promise<ShapeTrip[]> {
  const param = Array.isArray(shapeId) ? shapeId.join(",") : shapeId;
  const res = await tryFetch(
    `/api/gtfs/shape-trips?shape_id=${encodeURIComponent(param)}` +
      (at == null ? "" : `&at=${at}`),
  );
  if (!res?.ok) return [];
  return res.json();
}

// Real GTFS origin (first-stop time on the service day of `at`, or today's) + scheduled/unscheduled
// status for a batch of trip_ids. Used to place a live vehicle running an off-schedule trip into the Services list at its true
// origin — the realtime start_time is unreliable (mangled for trams). Returns one ShapeTrip per trip
// that exists in the static feed.
export async function getTripOrigins(
  tripIds: string[],
  at?: number | null,
): Promise<ShapeTrip[]> {
  if (tripIds.length === 0) return [];
  const res = await tryFetch("/api/gtfs/trip-origins", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    // In the body with the ids: the list is why this is a POST at all.
    body: JSON.stringify({ trip_ids: tripIds, at: at ?? undefined }),
  });
  if (!res?.ok) return [];
  try {
    return (await res.json()) as ShapeTrip[];
  } catch {
    return [];
  }
}

// Every trip filed under one GTFS block — one vehicle's consecutive run. Empty for a block that isn't
// in the feed, and there is nothing to ask for when a trip carries no block at all (see
// getVehicleServices). block_id is a column of trips like any other; see TABLE_FILTER_COLUMNS.
export async function getTripsByBlock(blockId: string): Promise<Trip[]> {
  const res = await tryFetch(
    `/api/gtfs/trips?block_id=${encodeURIComponent(blockId)}`,
  );
  if (!res?.ok) return [];
  try {
    return (await res.json()) as Trip[];
  } catch {
    return [];
  }
}

// The services one selected vehicle is running: the trips in the GTFS block its current trip belongs to,
// and always that trip itself — a block the feed doesn't cover, or an added run outside its own block,
// still has to show the service the vehicle is on. Same ShapeTrip shape as getShapeTrips, so the
// Services board renders these rows identically.
//
// Composed from three existing endpoints rather than a bespoke one (/api/gtfs/block-trips did all of
// this server-side and duplicated getTripOrigins' query to do it). The block hop is skipped for most
// vehicles: block_id is metro-only and null even for 23% of metro trips, so trams, buses, V/Line and
// anything on a works timetable go straight to the single-trip case in one request.
export async function getVehicleServices(
  tripId: string,
  at?: number | null,
): Promise<ShapeTrip[]> {
  const [trip] = await getTripsByIds([tripId]);
  const blockId = trip?.block_id;
  const ids = new Set<string>([tripId]);
  if (blockId)
    for (const sibling of await getTripsByBlock(blockId))
      ids.add(sibling.trip_id);
  const services = await getTripOrigins([...ids], at);
  // Ordered like the variant list the board also renders — trip-origins answers per trip and says
  // nothing about sequence.
  return services.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
}

// Real-time per-stop delays (seconds) for a live trip, from GTFS-R TripUpdates.
// See /api/gtfs/tripupdates. Used to overlay estimated times on a vehicle's timeline.
export async function getTripStopDelays(
  tripId: string,
  at?: number | null,
): Promise<{ delay: number | null; stopSequence: number }[]> {
  const trip = encodeURIComponent(tripId);
  const res = await tryFetch(
    at == null
      ? `/api/gtfs/tripupdates?trip_id=${trip}`
      : `/api/history/tripupdates?at=${at}&trip_id=${trip}`,
  );
  if (!res?.ok) return [];
  const data = (await res.json()) as {
    updates?: { delay: number | null; stopSequence: number }[];
  };
  return data.updates ?? [];
}

// TramTracker predicted arrivals (ISO UTC) at each upcoming GTFS stop for a physical
// tram (fleet number = GTFS-RT vehicle.id), plus the running route-variant suffix.
// See /api/tramtracker/run.
export async function getTramTrackerRun(
  tramNo: string,
  routeId?: string | null,
  /** Frozen clock: read the tram's run out of the archive instead of asking TramTracker what it is
   *  doing NOW. Without this a snapshot's stop timeline ran tonight's stops onto last night's run. */
  at?: number | null,
): Promise<{
  airConditioned: boolean | null;
  // The tram's headboard destination, from the stop board (null when unavailable).
  destination: string | null;
  // Live service-alert flags (disruption ranks higher than special event).
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  // Live per-vehicle low-floor / air-con (authoritative over static fleet data); null when unavailable.
  lowFloor: boolean | null;
  matchedShapeId: string | null;
  matchedTripId: string | null;
  /** Whether `stops` is the WHOLE run TramTracker described, or a sparse sample of it assembled from
   *  stop boards — see the timeline's trim, which may only reduce a pattern to these stops when they are
   *  the whole of it. */
  planKnown: boolean;
  // Raw upstream TramTracker JSON for the debug panel.
  raw: { board: unknown; run: unknown } | null;
  routeNo: string;
  specialEventMessage: string | null;
  stops: { estimated: string; stopId: string }[];
  suffix: string;
  /** Null when neither source stated a direction — see TramTrackerRun.up. */
  up: boolean | null;
}> {
  const empty = {
    stops: [],
    planKnown: false,
    suffix: "",
    routeNo: "",
    up: null,
    matchedTripId: null,
    matchedShapeId: null,
    lowFloor: null,
    airConditioned: null,
    destination: null,
    hasDisruption: false,
    hasSpecialEvent: false,
    specialEventMessage: null,
    raw: null,
  };
  const q = new URLSearchParams({ tram_no: tramNo });
  if (routeId) q.set("route_id", routeId);
  if (at != null) q.set("at", String(at));
  const res = await tryFetch(
    at == null
      ? `/api/tramtracker/run?${q}`
      : `/api/history/tramtracker-run?${q}`,
  );
  if (!res?.ok) return empty;
  const data = (await res.json()) as {
    airConditioned?: boolean | null;
    destination?: string | null;
    hasDisruption?: boolean;
    hasSpecialEvent?: boolean;
    lowFloor?: boolean | null;
    matchedShapeId?: string | null;
    matchedTripId?: string | null;
    planKnown?: boolean;
    raw?: { board: unknown; run: unknown } | null;
    routeNo?: string;
    specialEventMessage?: string | null;
    stops?: { estimated: string; stopId: string }[];
    suffix?: string;
    up?: boolean | null;
  };
  return {
    stops: data.stops ?? [],
    // Absent (an older server, or the archive replay) reads as "not a whole run", which is the safe way
    // round: the timeline then keeps the scheduled pattern instead of cutting it to these stops.
    planKnown: data.planKnown ?? false,
    suffix: data.suffix ?? "",
    routeNo: data.routeNo ?? "",
    up: Boolean(data.up),
    matchedTripId: data.matchedTripId ?? null,
    matchedShapeId: data.matchedShapeId ?? null,
    lowFloor: data.lowFloor ?? null,
    airConditioned: data.airConditioned ?? null,
    destination: data.destination ?? null,
    hasDisruption: Boolean(data.hasDisruption),
    hasSpecialEvent: Boolean(data.hasSpecialEvent),
    specialEventMessage: data.specialEventMessage ?? null,
    raw: data.raw ?? null,
  };
}

// Every tram currently running, from the stop-board sweep (see app/api/tram-sweep.ts) — the live
// picture that doesn't depend on the GTFS-R tram feed. Empty on failure, so a caller degrades to
// whatever static data it has rather than blanking.
export async function getLiveTrams(
  at?: number | null,
): Promise<TramSweep | null> {
  // `at` set = the debug time-travel picker is holding an archived instant, so the sweep comes from the
  // archive instead of the wire. Same payload type either way (see app/api/history/tram-sweep).
  const res = await tryFetch(
    at == null ? "/api/tramtracker/live" : `/api/history/tram-sweep?at=${at}`,
  );
  if (!res?.ok) return null;
  try {
    return (await res.json()) as TramSweep;
  } catch {
    return null;
  }
}

// The TramTracker StopNo(s) for a GTFS stop_id (>1 for a 2:1 mapping, empty when
// unmapped). See the debug panel. Lightweight lookup into the offline-built bridge.
export async function getTramTrackerStopNos(stopId: string): Promise<number[]> {
  const res = await tryFetch(
    `/api/tramtracker/stop?stop_id=${encodeURIComponent(stopId)}`,
  );
  if (!res?.ok) return [];
  const data = (await res.json()) as { stopNos?: number[] };
  return data.stopNos ?? [];
}

// Full TramTracker detail for a stop (accessibility, fare zone, shelter, connecting
// services, …). null when unmapped. See StopInfo in @/types/tramtracker.
export async function getStopInfo(
  stopId: string,
  // A stop the bridge has no GTFS id for is identified by its TramTracker StopNo instead — see the
  // debug overlay in app/map/tt-stops.tsx. Everything this returns is TramTracker's either way.
  stopNo?: number,
): Promise<StopInfo | null> {
  const res = await tryFetch(
    stopNo
      ? `/api/tramtracker/stop-info?stop_no=${stopNo}`
      : `/api/tramtracker/stop-info?stop_id=${encodeURIComponent(stopId)}`,
  );
  if (!res?.ok) return null;
  return (await res.json()) as StopInfo | null;
}

// Next arriving services at a stop (schedule + PTV estimates). See /api/departures.
export async function getStopDepartures(
  stopId: string,
  at?: number | null,
  // As above: a TramTracker-only stop asks by StopNo. There is no schedule behind such a stop, so the
  // board is TramTracker's predictions alone — and no archive of it, hence live only.
  //
  // A marker clicked in the debug overlay asks the same way even where the bridge DOES pair it with a
  // GTFS stop: the question there is what TramTracker says at that flag. The stop id rides along so the
  // server can tell an arrival from a departure; it does not add the stop's schedule to the board.
  stopNo?: number,
): Promise<import("@/types/departures").StopDeparturesResponse | null> {
  const stop = encodeURIComponent(stopId);
  const res = await tryFetch(
    stopNo
      ? `/api/departures?stop_no=${stopNo}${stopId ? `&stop_id=${stop}` : ""}`
      : at == null
        ? `/api/departures?stop_id=${stop}`
        : `/api/history/departures?at=${at}&stop_id=${stop}`,
  );
  if (!res?.ok) return null;
  return res.json();
}

// Merged departures across all platforms of a rail station. See /api/departures/station.
export async function getStationDepartures(
  stopIds: string[],
  at?: number | null,
): Promise<import("@/types/departures").StationDeparturesResponse | null> {
  const ids = encodeURIComponent(stopIds.join(","));
  const res = await tryFetch(
    at == null
      ? `/api/departures/station?stop_ids=${ids}`
      : `/api/history/departures/station?at=${at}&stop_ids=${ids}`,
  );
  if (!res?.ok) return null;
  return res.json();
}
