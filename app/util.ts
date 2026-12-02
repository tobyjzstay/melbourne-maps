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

/** Each retry's delay; its length is the number of retries. */
export const RETRY_BACKOFF_MS = [300, 1200];

/**
 * GET requests in flight, by url, so a second caller joins the first. StrictMode's doubled effects
 * sent all six startup payloads twice (12 requests in two seconds on a phone), and with Firefox's six
 * connections per host half waited 36 s behind the 33 MB and 9.6 MB bodies, long enough for a phone to
 * sleep the tab. One request per url is right in production too.
 */
const inFlight = new Map<string, Promise<Response | null>>();

/**
 * fetch that resolves to null on a network failure instead of rejecting, after retrying it. Loaders are
 * called from bare `.then()`s, so one aborted request (a phone on wifi, Firefox's "The operation was
 * aborted") left routeMap null and emptied the whole UI. Callers already handle a null response.
 *
 * Only rejections are retried; an HTTP error is returned for the caller to read, and a caller's own
 * abort signal is honoured.
 */
export async function tryFetch(
  input: string,
  init?: RequestInit,
  backoffMs: readonly number[] = RETRY_BACKOFF_MS,
): Promise<Response | null> {
  // A POST can have side effects, so two of them are two requests.
  const shareable = !init?.method || init.method.toUpperCase() === "GET";
  if (shareable) {
    // The lookup and the registration must both happen before the first `await`, or two callers in the
    // same tick both miss the map.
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

/** Trip ids are 18-24 characters and a peak fleet ~780 of them (a 15 KB URL), so the id list is
 *  chunked to stay under a server's URL limit. */
const TRIP_IDS_PER_REQUEST = 60;

/**
 * Trips fetched and in flight, keyed by trip: selecting a vehicle asks for its trip from three
 * consumers in the same millisecond, and tryFetch only coalesces simultaneous requests. Trips are
 * static, so nothing to invalidate; `at` (the debug instant) is in the key because it changes whether
 * a run counts as scheduled.
 */
const tripCache = new Map<string, AppTrip | Promise<void>>();
const tripKey = (tripId: string, at?: number | null) =>
  `${at ?? "now"}\u001f${tripId}`;

/** The trips endpoint, by id or by what the trips belong to (see /api/trips). */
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
  // Only a by-id lookup can use the cache: a block/route/shape query asks which trips.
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
  // No ids is a valid query (block/route/shape), run once as one empty batch. With ids, no batches means
  // every one was cached or in flight.
  if (batches.length === 0) {
    if (asked.length > 0 || base.length === 0) {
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
      // Published before awaiting, so a consumer asking a microtask later joins this request.
      if (byIdOnly) {
        const pending = run.then(() => undefined).catch(() => undefined);
        for (const tripId of batch)
          tripCache.set(tripKey(tripId, query.at), pending);
      }
      const trips = await run;
      if (byIdOnly)
        for (const trip of trips)
          tripCache.set(tripKey(trip.id, query.at), trip);
      // An id that came back with nothing must not stay in flight forever.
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

/** Null when the fetch failed (the timeline keeps what is on screen); empty when the trip has none. */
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

/** The union of stops served by a merged variant's shapes, in physical order, so its timeline shows
 *  every stop as served rather than an express member's skips greyed. */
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

/** Every route, in the app's own shape (see types/route.ts). */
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

// Accepts the deduped { geometries: [...], shapeIndex: { shape_id: index } } or the legacy
// { [shape_id]: [lat, lon, ...] }. Arrays are kept as they arrive (see ShapePath).
function decodeCompactShapes(payload: unknown): Map<string, ShapePath> {
  const shapeMap = new Map<string, ShapePath>();
  const body = payload as {
    geometries?: number[][];
    shapeIndex?: Record<string, number>;
  } & Record<string, number[]>;
  if (Array.isArray(body.geometries) && body.shapeIndex) {
    for (const [shapeId, index] of Object.entries(body.shapeIndex)) {
      const geometry = body.geometries[index];
      // Same array instance for every shape_id pointing at it; the dedup downstream depends on that.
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

// pattern id → 7 arrays (Mon=0 … Sun=6) of sorted first-stop departure minutes since midnight. Drives
// the filter's time-aware status dot (see app/filters/status.ts).
export type PatternSchedule = Map<number, number[][]>;

/** pattern id → [earliest start_date, latest end_date] (YYYYMMDD) across its trips' calendar rows,
 *  for the variant period chip. Per pattern, not per shape: every reissue shares it (0.66 MB saved). */
export type PatternValidity = Map<number, [string, string]>;

/** Detail for the named shapes, the shapes answer to /api/stops?stop_id=: a few hundred bytes per
 *  shape instead of whole-network metadata on every load. */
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

/** Every shape of these routes: for an expanded filter row, and the stop layer and tram resolver
 *  when they need a route's representative. */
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

/** The render half of /api/shapes: geometry for the given feeds plus the fields drawing needs. The
 *  first paint waits on this (1.84 MB). */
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

/** First and last departure per weekday, and the longest run, per route_id: the filter list's status
 *  dots before a route's shapes are fetched. Static for the day (23 KB), so asked once. */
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
 * Server search (app/api/search), one kind at a time as the search bar shows them; vehicles are matched
 * on the client. Answers are stable for the day (the index is rebuilt daily), so memoised per query and
 * page.
 */
const searchCache = new Map<string, SearchResponse>();

const searchKey = (query: string, kind: SearchKind, offset: number) =>
  `${kind}\u001f${offset}\u001f${query.trim().toLowerCase()}`;

/** The cached answer, if any, so an already-answered query renders at once instead of waiting out a
 *  debounce (most of them, once the user backspaces). */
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

// The stops of the given modes, without the fields only a selected stop needs (getStop fetches those).
// Per mode because buses alone are 22,613 of 28,884 stops and start hidden (4.5 MB the map couldn't
// draw). No modes = everything.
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

// Asking for a station also returns its platforms (see getStopRecords), so a station opens without the
// whole stops table, whose platforms may be in a mode the user switched off.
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

// One stop's complete record, including the fields the list payload holds back (direction_id, raw
// stop_url/level_id): fetched on selection rather than multiplied across 29k stops.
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
  // All-time weekday bitmask (union of every service period, ingest's pat_days): the day badge.
  days: number;
  direction: number;
  // The representative trip's scheduled span, first to last stop, in seconds: with the start time it
  // estimates a journey's end so a long-finished vehicle can be hidden. Synthetic (future-rail) shapes
  // omit it.
  duration?: number;
  // DB geom_idx, shared with route-ticks' `geom` and by reissues of the same physical path.
  geom?: number;
  headsign: string;
  // Ingest's single is_main winner for its route+direction (see computeMainShapeIds).
  isMain: boolean;
  kind: VariantKind;
  // Drawn and downloaded by default: the is_main winner, or for metro + buses a canonical-line shape
  // (maximal stopping patterns). Drives the routes-line filter and the variant "rendered" badge.
  mainLine?: boolean;
  // The pattern id of the all-stops member among patterns sharing this one's full path (skips reinserted,
  // from build-skips) and headsign, so an express collapses onto it. null when it merges with nothing. A
  // shape whose `pattern` equals it has stop_times covering every stop in the merged variant.
  mergeGroup?: number | null;
  // An id shared by every pattern with the same (route, direction, parent-station sequence): collapses
  // trains' platform-only variants; trams/buses have no parents. Computed in getShapes. Not a substitute
  // for mergeGroup (an express and its all-stops twin always differ here); variantKeys unions the two.
  parentGroup?: number | null;
  // Shapes with the same ordered stop sequence share it. -1 when the server didn't supply one.
  pattern: number;
  route_id: string;
  // Runs a skip edge (from the skips table), passing stations an all-stops pattern serves. false for
  // all-stops patterns and modes without skips. Drives the "all-stops shapes" debug view.
  skips?: boolean;
  trip_id: string;
  // Total trips of the pattern, shared by every shape of it.
  trips: number;
};

// Stations an express passes, grouped by the served stop_sequence they follow (see getSkipsData in
// app/api/util.ts). Empty for all-stops trips.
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

// Upcoming scheduled trips of a selected variant, fetched on demand (see getShapeTrips).
export type ShapeTrip = {
  destination: string;
  directionId: number | null;
  end?: string; // UTC ISO of the trip's last-stop arrival — bounds its running window precisely
  /** So a live estimate for the same stop can show beside it. Null when the trip has no stop_times. */
  originStopId?: string | null;
  routeId?: string | null;
  /** UTC ISO of the trip's first-stop departure from the static timetable, on its service day. GTFS-R
   *  has no scheduled origin (its start_time is unreliable for trams here). */
  scheduled: string;
  serviceDate: string;
  // Set for a block (per-vehicle) list, where consecutive trips can run different variants and lines;
  // omitted for a shape list, whose trips all share the caller's shape/route.
  shapeId?: string | null;
  tripId: string;
  // A vehicle's current trip not scheduled today (an added run): the row reads UNSCHEDULED, not LIVE.
  unscheduled?: boolean;
};

// The trips in the GTFS block of a vehicle's current trip, plus that trip itself. A trip carries its
// block and scheduled origin, so this is two requests at most; block_id is metro-only (and null for 23%
// of metro trips), so most vehicles resolve in one.
export async function getVehicleServices(
  tripId: string,
  at?: number | null,
): Promise<AppTrip[]> {
  const [trip] = await getTrips({ tripIds: [tripId], at });
  if (!trip) return [];
  const services = trip.blockId
    ? await getTrips({ blockId: trip.blockId, at })
    : [trip];
  // An added run sits outside its own block.
  if (!services.some((service) => service.id === tripId)) services.push(trip);
  // The endpoint answers per trip and says nothing about sequence.
  return services.sort((a, b) =>
    (a.scheduled ?? "").localeCompare(b.scheduled ?? ""),
  );
}

// GTFS-R per-stop delays (seconds) for a live trip, overlaid on its timeline.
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

// TramTracker's predicted arrivals (ISO UTC) at each upcoming GTFS stop for a tram (fleet number =
// GTFS-R vehicle.id), plus its route-variant suffix.
export async function getTramTrackerRun(
  tramNo: string,
  routeId?: string | null,
  /** Read the run from the archive instead of live TramTracker, or a snapshot's timeline runs tonight's
   *  stops onto last night's run. */
  at?: number | null,
): Promise<{
  airConditioned: boolean | null;
  // The headboard destination, from the stop board.
  destination: string | null;
  // Disruption ranks above special event.
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  // Live per-vehicle, authoritative over static fleet data.
  lowFloor: boolean | null;
  matchedShapeId: string | null;
  matchedTripId: string | null;
  /** Whether `stops` is the whole run TramTracker described or a sparse sample from stop boards; the
   *  timeline only trims a pattern to these stops when they are the whole of it. */
  planKnown: boolean;
  // For the debug panel.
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
    // Absent (an older server, the archive replay) means not a whole run, the safe side: the timeline
    // keeps the scheduled pattern.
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

// Every running tram from the stop-board sweep (app/api/tram-sweep.ts), independent of the GTFS-R
// tram feed.
export async function getLiveTrams(
  at?: number | null,
  /** The one tram (an open panel's) to include per-stop `estimates` for: ~9 stops across 150 trams is
   *  a third of the payload, and one surface renders them. */
  detail?: string | null,
): Promise<TramSweep | null> {
  // `at` = the debug time-travel instant: the sweep comes from the archive (same payload type).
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

// The StopNo(s) for a GTFS stop_id from the offline-built bridge (>1 for a 2:1 mapping).
export async function getTramTrackerStopNos(stopId: string): Promise<number[]> {
  const res = await tryFetch(
    `/api/tramtracker/stop?stop_id=${encodeURIComponent(stopId)}`,
  );
  if (!res?.ok) return [];
  const data = (await res.json()) as { stopNos?: number[] };
  return data.stopNos ?? [];
}

// TramTracker's detail for a stop (accessibility, fare zone, shelter, connections). null when unmapped.
export async function getStopInfo(
  stopId: string,
  // Identifies a stop the bridge has no GTFS id for (see app/map/tt-stops.tsx).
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

// Next arriving services at a stop (schedule + PTV estimates).
export async function getStopDepartures(
  stopId: string,
  at?: number | null,
  // A TramTracker-only stop asks by StopNo: TramTracker's predictions alone, live only. A debug-overlay
  // click asks this way even for a bridged stop; the stop id then only tells arrival from departure.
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
