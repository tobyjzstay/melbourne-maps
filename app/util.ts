import type { RouteSchedule } from "@/types/route";
import type { SearchKind, SearchResponse } from "@/types/search";
import type { Route } from "@/types/route";
import type { ShapeDetail, ShapePath, ShapeRender } from "@/types/shape";
import type { StopTime } from "@/types/stop-time";
import type { Trip as AppTrip } from "@/types/trip";
export type { ShapeRender };
import { Stop, StopDetail } from "@/types/stop";
import { TramSweep } from "@/types/tram-sweep";
import { StopInfo } from "@/types/tramtracker";
import { VariantKind } from "./lib/variants";

/**
 * fetch that RESOLVES on a network failure instead of rejecting, retrying a transient one first.
 *
 * Every loader below is called from a bare `.then()` in a hook, so a rejecting fetch became an unhandled
 * rejection AND left the app with nothing: `Promise.all([getRouteMap(), getShapes()])` in useMapData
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

/** Every route, in the app's own shape (see types/route.ts) — not the feed's. */
/** The trips endpoint, by id or by what the trip belongs to (see /api/trips).
 *
 *  CHUNKED. Trip ids are 18-24 characters and a peak fleet is ~780 of them, which would make a 15 KB
 *  URL — so the id list is split into requests that cannot reach a server's URL limit. That limit is
 *  the whole reason the batch lookups were POSTs; the realistic list is now a handful (the vehicle feed
 *  carries each vehicle's shape, so only what it could not resolve is asked about here), but a cap that
 *  depends on staying lucky is not a cap. */
const TRIP_IDS_PER_REQUEST = 60;

/**
 * Trips already fetched, and the fetches in flight for them.
 *
 * SELECTING ONE VEHICLE ASKED FOR ITS TRIP THREE TIMES, in the same millisecond: the selection wanted
 * its shape, the services board wanted its scheduled origin, and the timeline wanted both — three
 * independent consumers of one answer, none aware of the others, and tryFetch only coalesces requests
 * that are in flight at the same moment.
 *
 * So the cache is keyed by TRIP. A trip is static timetable data, so there is nothing to invalidate —
 * except `at`, the debug instant, which changes whether a run counts as scheduled; it is part of the
 * key. The calls are their own resource now (/api/stop-times), which is what makes this a plain cache
 * rather than one that has to reason about which asks a held record can answer.
 */
const tripCache = new Map<string, AppTrip | Promise<void>>();
const tripKey = (tripId: string, at?: number | null) =>
  `${at ?? "now"}\u001f${tripId}`;

export async function getTrips(query: {
  at?: number | null;
  blockId?: string;
  routeId?: string;
  shapeIds?: string[];
  tripIds?: string[];
}): Promise<AppTrip[]> {
  const base: string[] = [];
  if (query.blockId) base.push(`block_id=${encodeURIComponent(query.blockId)}`);
  if (query.routeId) base.push(`route_id=${encodeURIComponent(query.routeId)}`);
  if (query.shapeIds?.length)
    base.push(`shape_id=${encodeURIComponent(query.shapeIds.join(","))}`);
  if (query.at != null) base.push(`at=${query.at}`);

  const asked = query.tripIds ?? [];
  // Anything already held (or already being fetched by someone else) is not asked for again. Only
  // applies to a pure by-id lookup: a block/route/shape query is asking WHICH trips, which the cache
  // cannot answer.
  const byIdOnly = base.every((part) => part.startsWith("at="));
  const cached: AppTrip[] = [];
  const waits: Promise<void>[] = [];
  const ids: string[] = [];
  if (byIdOnly) {
    for (const tripId of asked) {
      const held = tripCache.get(tripKey(tripId, query.at));
      if (held instanceof Promise) {
        waits.push(held);
        continue;
      }
      if (held) {
        cached.push(held);
        continue;
      }
      ids.push(tripId);
    }
  } else ids.push(...asked);

  const batches: string[][] = [];
  for (let at = 0; at < ids.length; at += TRIP_IDS_PER_REQUEST)
    batches.push(ids.slice(at, at + TRIP_IDS_PER_REQUEST));
  // No ids at all is a valid query (block/route/shape); one empty batch runs it once. With ids, an
  // empty batch list means every one of them was cached or in flight.
  if (batches.length === 0) {
    if (asked.length > 0 || base.length === 0) {
      // Wait for whoever is already fetching the rest, then read their results out of the cache.
      await Promise.all(waits);
      return [
        ...cached,
        ...asked.flatMap((tripId) => {
          const held = tripCache.get(tripKey(tripId, query.at));
          return held instanceof Promise || !held ? [] : [held];
        }),
      ];
    }
    batches.push([]);
  }

  const answers = await Promise.all(
    batches.map(async (batch) => {
      const parts = [...base];
      if (batch.length)
        parts.push(`trip_id=${encodeURIComponent(batch.join(","))}`);
      const run = (async () => {
        const response = await tryFetch(`/api/trips?${parts.join("&")}`);
        if (!response?.ok) return [];
        try {
          return (await response.json()) as AppTrip[];
        } catch (error) {
          console.error("Unable to parse trips.", error);
          return [];
        }
      })();
      // Published BEFORE awaiting, so a consumer asking a microtask later joins this request rather
      // than opening its own — which is the whole of the three-requests-per-selection problem.
      if (byIdOnly) {
        const pending = run.then(() => undefined).catch(() => undefined);
        for (const tripId of batch)
          tripCache.set(tripKey(tripId, query.at), pending);
      }
      const trips = await run;
      if (byIdOnly)
        for (const trip of trips)
          tripCache.set(tripKey(trip.id, query.at), trip);
      // An id that came back with nothing must not stay "in flight" forever.
      if (byIdOnly) {
        const got = new Set(trips.map((trip) => trip.id));
        for (const tripId of batch)
          if (!got.has(tripId)) tripCache.delete(tripKey(tripId, query.at));
      }
      return trips;
    }),
  );
  await Promise.all(waits);
  return [...cached, ...answers.flat()];
}

/** One trip's scheduled calls, in order — the stop timeline. Null when the fetch failed, which the
 *  timeline reads as "keep what is on screen"; an empty array means the trip genuinely has none. */
export async function getStopTimes(tripId: string): Promise<StopTime[] | null> {
  const response = await tryFetch(
    `/api/stop-times?trip_id=${encodeURIComponent(tripId)}`,
  );
  if (!response?.ok) return null;
  try {
    return (await response.json()) as StopTime[];
  } catch {
    return null;
  }
}

/** The UNION of stops served by a merged variant's shapes, in physical order — so a merged variant's
 *  timeline shows every stop as served, not an express member's skips greyed. */
export async function getVariantStops(shapeIds: string[]): Promise<StopTime[]> {
  if (shapeIds.length === 0) return [];
  const response = await tryFetch(
    `/api/stop-times?shape_id=${encodeURIComponent(shapeIds.join(","))}`,
  );
  if (!response?.ok) return [];
  try {
    return (await response.json()) as StopTime[];
  } catch {
    return [];
  }
}

export async function getRouteMap() {
  const response = await tryFetch("/api/routes");
  if (!response?.ok) return null;
  try {
    const routes: Route[] = await response.json();
    const routeMap = new Map<Route["id"], Route>();
    for (const route of routes) routeMap.set(route.id, route);
    return routeMap;
  } catch (error) {
    console.error("Unable to parse routes.", error);
    return null;
  }
}

// Accepts either the deduped form { geometries: [...], shapeIndex: { shape_id: index } } or the legacy
// { [shape_id]: [lat, lon, ...] }. In the deduped form every duplicate shape_id shares one geometry
// array — a smaller payload, and less memory because they share the instance here too.
//
// The arrays are kept AS THEY ARRIVE (see ShapePath). This used to expand each pair into a point
// object; nothing read the two fields that cost, and every consumer unwrapped the rest straight back
// into coordinates.
function decodeCompactShapes(payload: unknown): Map<string, ShapePath> {
  const shapeMap = new Map<string, ShapePath>();
  const body = payload as {
    geometries?: number[][];
    shapeIndex?: Record<string, number>;
  } & Record<string, number[]>;
  if (Array.isArray(body.geometries) && body.shapeIndex) {
    for (const [shapeId, index] of Object.entries(body.shapeIndex)) {
      const geometry = body.geometries[index];
      // Same array instance for every shape_id pointing at it — the dedup downstream depends on that.
      if (geometry) shapeMap.set(shapeId, geometry);
    }
    return shapeMap;
  }
  for (const [shapeId, coords] of Object.entries(
    body as Record<string, number[]>,
  ))
    shapeMap.set(shapeId, coords);
  return shapeMap;
}

// Decode {geometries, shapeIndex, metadata} from the main shapes endpoint: geometry for main shapes
// plus metadata for all shapes. Returns null on failure.
// pattern id → its weekly timetable: 7 arrays (Mon=0 … Sun=6) of sorted first-stop departure minutes-
// since-midnight. Drives the filter's time-aware status dot (see app/filters/status.ts).
export type PatternSchedule = Map<number, number[][]>;

/** pattern id → [earliest start_date, latest end_date] across the calendar rows of every service the
 *  pattern's trips use, as YYYYMMDD. Drives the variant period chip. Keyed by pattern because that is
 *  what it describes: every reissued shape of a pattern has the same window, and copying it onto each
 *  of them cost 0.66 MB to repeat the same two strings. */
export type PatternValidity = Map<number, [string, string]>;

/** Detail for the named shapes.
 *
 *  This is the shapes answer to /api/stops?stop_id=. It replaced three whole-network payloads that were
 *  downloaded on every load (the metadata for all 11,936 shapes, a route-representative index, and a
 *  variants endpoint); asked per shape it is a few hundred bytes.
 */
export async function getShapeDetails(
  shapeIds: Iterable<string>,
): Promise<ShapeDetail[]> {
  const ids = [...shapeIds];
  if (ids.length === 0) return [];
  const response = await tryFetch(
    `/api/shapes?shape_id=${encodeURIComponent(ids.join(","))}`,
  );
  if (!response?.ok) return [];
  try {
    return (await response.json()) as ShapeDetail[];
  } catch (error) {
    console.error("Unable to parse shape detail.", error);
    return [];
  }
}

/** Every shape of these routes — what the filter asks when a row is expanded, and what the stop layer
 *  and the tram resolver ask when they need a route's representative. */
export async function getRouteShapes(
  routeIds: Iterable<string>,
): Promise<ShapeDetail[]> {
  const ids = [...routeIds];
  if (ids.length === 0) return [];
  const response = await tryFetch(
    `/api/shapes?route_id=${encodeURIComponent(ids.join(","))}`,
  );
  if (!response?.ok) return [];
  try {
    return (await response.json()) as ShapeDetail[];
  } catch (error) {
    console.error("Unable to parse route shapes.", error);
    return [];
  }
}

/** The render half of /api/shapes: geometry for the given feeds, plus the few fields drawing needs for
 *  the shapes that have it. This is what the first paint waits on — 1.84 MB against the 6.48 MB that
 *  used to arrive before a line could be drawn. */
export async function getShapes(feeds?: Iterable<string>): Promise<{
  renderMeta: Map<string, ShapeRender>;
  shapesMap: Map<string, ShapePath>;
} | null> {
  const list = feeds ? [...feeds] : null;
  const response = await tryFetch(
    "/api/shapes" +
      (list?.length
        ? `?feeds=${encodeURIComponent(list.sort().join(","))}`
        : ""),
  );
  if (!response?.ok) return null;
  try {
    const payload = (await response.json()) as {
      geometries?: number[][];
      metadata?: Record<string, ShapeRender>;
      shapeIndex?: Record<string, number>;
    };
    const renderMeta = new Map<string, ShapeRender>();
    for (const [shapeId, meta] of Object.entries(payload.metadata ?? {}))
      renderMeta.set(shapeId, meta);
    return { shapesMap: decodeCompactShapes(payload), renderMeta };
  } catch (error) {
    console.error("Unable to parse shapes.", error);
    return null;
  }
}

/** When each route runs — first and last departure per weekday, and the longest run, per route_id.
 *
 *  What the filter list's status dots are drawn from before a route's shapes have been fetched.
 *  Static for the day and 23 KB for the whole network, so it is asked for once. */
export async function getRouteSchedules(): Promise<Record<
  string,
  RouteSchedule
> | null> {
  const response = await tryFetch("/api/route-schedules");
  if (!response?.ok) return null;
  try {
    return (await response.json()) as Record<string, RouteSchedule>;
  } catch (error) {
    console.error("Unable to parse route schedules.", error);
    return null;
  }
}

/**
 * Routes, rail stations or stops matching a typed query.
 *
 * The server's half of search — see app/api/search. Scoped to one kind because the search bar shows
 * one category at a time, and because vehicles are not here at all: they are matched on the client
 * against the realtime poll and the static fleet roster.
 *
 * Answers are stable for the day (the index behind them is rebuilt daily from a static feed), so they
 * are memoised per query AND page — scrolling back up a long list, or backspacing through a word,
 * never re-asks for something already held.
 */
const searchCache = new Map<string, SearchResponse>();

const searchKey = (query: string, kind: SearchKind, offset: number) =>
  `${kind}\u001f${offset}\u001f${query.trim().toLowerCase()}`;

/** The answer for this query if it has already been fetched, without asking again.
 *
 *  Lets the caller tell "I have this" from "I need to go and get it" synchronously — a query already
 *  answered renders at once instead of waiting out a debounce, which is most of them once the user
 *  starts backspacing. */
export function peekSearchHits(
  query: string,
  kind: SearchKind,
  offset = 0,
): SearchResponse | null {
  if (!query.trim()) return { hits: [], total: 0 };
  return searchCache.get(searchKey(query, kind, offset)) ?? null;
}

export async function getSearchHits(
  query: string,
  kind: SearchKind,
  offset = 0,
  signal?: AbortSignal,
): Promise<SearchResponse | null> {
  const q = query.trim();
  if (!q) return { hits: [], total: 0 };
  const key = searchKey(q, kind, offset);
  const cached = searchCache.get(key);
  if (cached) return cached;
  const response = await tryFetch(
    `/api/search?kind=${kind}&q=${encodeURIComponent(q)}` +
      (offset ? `&offset=${offset}` : ""),
    signal ? { signal } : undefined,
  );
  if (!response?.ok) return null;
  try {
    const payload = (await response.json()) as SearchResponse;
    searchCache.set(key, payload);
    return payload;
  } catch (error) {
    console.error("Unable to parse search results.", error);
    return null;
  }
}

// The stops of the given modes — everything the map draws for them. NOT the complete record: the handful
// of fields only the selected stop needs are held back (see getStopsData), and getStop fetches those on
// demand.
//
// Narrowed to the modes the user has switched on, and fetched again per mode as more are. Buses alone
// are 22,613 of the 28,884 stops and start hidden, so asking for everything meant decoding 4.5 MB the
// map could not draw. No modes = everything, for a caller that does not know its filters yet.
export async function getStopMap(modes?: Iterable<string>) {
  const wanted = modes ? [...modes] : [];
  const response = await tryFetch(
    `/api/stops${wanted.length ? `?modes=${wanted.map(encodeURIComponent).join(",")}` : ""}`,
  );
  if (!response?.ok) return null;
  try {
    const stops: Stop[] = await response.json();
    const stopMap = new Map<Stop["id"], Stop>();
    for (const stop of stops) stopMap.set(stop.id, stop);
    return stopMap;
  } catch (error) {
    console.error("Unable to parse stops.", error);
    return null;
  }
}

// One stop's COMPLETE record, including the fields the list payload holds back (direction_id, and the
// raw stop_url/level_id). Fetched when a stop is selected — multiplying those across 29k stops to save
// a 50 ms request on click is the trade this endpoint exists to refuse.
// Complete records for several stops at once. Asking for a STATION also returns its platforms (see
// getStopRecords), which is how a station can be opened without the whole stops table loaded — its
// platforms may belong to a mode the user has switched off.
export async function getStops(stopIds: string[]): Promise<StopDetail[]> {
  if (stopIds.length === 0) return [];
  const response = await tryFetch(
    `/api/stops?stop_id=${stopIds.map(encodeURIComponent).join(",")}`,
  );
  if (!response?.ok) return [];
  try {
    return (await response.json()) as StopDetail[];
  } catch {
    return [];
  }
}

export async function getStop(stopId: string): Promise<StopDetail | null> {
  const response = await tryFetch(
    `/api/stops?stop_id=${encodeURIComponent(stopId)}`,
  );
  if (!response?.ok) return null;
  try {
    const stops = (await response.json()) as StopDetail[];
    return stops[0] ?? null;
  } catch {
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
};

// Stations the trip passes without stopping (express runs), grouped by the served stop_sequence they
// follow — see app/api/util.ts getSkipsData. Empty for all-stops trips.
export type TripSkip = {
  afterStopSequence: number;
  stops: {
    id: string;
    lat: number | null;
    lon: number | null;
    name: string;
    wheelchairBoarding: number | null;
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

// The services one selected vehicle is running: the trips in the GTFS block its current trip belongs to,
// and always that trip itself — a block the feed doesn't cover, or an added run outside its own block,
// still has to show the service the vehicle is on.
//
// TWO requests now, not three. A trip carries its own block AND its scheduled origin (see types/trip.ts),
// so asking what the trip is already answers both "which block" and "when does it run" — the third hop
// was a separate trip-origins call asking the second of those about ids we had just fetched.
//
// The block hop is skipped for most vehicles: block_id is metro-only and null even for 23% of metro
// trips, so trams, buses, V/Line and anything on a works timetable resolve in the single request.
export async function getVehicleServices(
  tripId: string,
  at?: number | null,
): Promise<AppTrip[]> {
  const [trip] = await getTrips({ tripIds: [tripId], at });
  if (!trip) return [];
  const services = trip.blockId
    ? await getTrips({ blockId: trip.blockId, at })
    : [trip];
  // The block query answers for the whole chain but need not include this trip — an added run sits
  // outside its own block — so it is always in the list.
  if (!services.some((service) => service.id === tripId)) services.push(trip);
  // Ordered like the variant list the board also renders: the endpoint answers per trip and says
  // nothing about sequence.
  return services.sort((a, b) =>
    (a.scheduled ?? "").localeCompare(b.scheduled ?? ""),
  );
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
  /** The one tram to include per-stop predictions for — the fleet number of a tram whose panel is
   *  open. The endpoint sends `estimates` for nobody otherwise: ~9 stops each across 150 trams is a
   *  third of the payload, and exactly one surface renders them. */
  detail?: string | null,
): Promise<TramSweep | null> {
  // `at` set = the debug time-travel picker is holding an archived instant, so the sweep comes from the
  // archive instead of the wire. Same payload type either way (see app/api/history/tram-sweep).
  const res = await tryFetch(
    at == null
      ? `/api/tramtracker/live${detail ? `?detail=${encodeURIComponent(detail)}` : ""}`
      : `/api/history/tram-sweep?at=${at}`,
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
