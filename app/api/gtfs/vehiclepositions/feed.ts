import { getTramTrackerRun } from "@/app/api/tramtracker";
import { isTramRoute, resolveTripId, tripExists } from "@/app/api/util";
import { bearing as computeBearing, haversine } from "@/app/lib/geo";
import { getTimestamp } from "@/app/lib/timestamp";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";

// Shared server-side state for the GTFS-R vehicle position feed. Both the route
// handler and the background poller (started from instrumentation.ts) drive this
// module, so the merged feed stays current whether or not a client is asking —
// giving downstream data transformation an always-fresh snapshot to read.

const CACHE_MS = 5000;
const FORGET_MS = 60 * 60_000;
const POLL_MS = Number(process.env.PTV_GTFSR_POLL_MS) || CACHE_MS;

// Minimum travel between polls (metres) before we trust the displacement as a real
// heading rather than GPS jitter. Below this we keep the vehicle's last heading.
const MIN_MOVE_METERS = 10;

const EMPTY_FEED_MESSAGE: transit_realtime.IFeedMessage = {
  entity: [],
  header: { gtfsRealtimeVersion: "2.0", timestamp: 0 },
};

let lastMerged: transit_realtime.IFeedMessage | null = null;
let lastBody: string | null = null;
let lastFetchedAt = 0;
let pending: Promise<string> | null = null;

interface FeedConfig {
  url: string;
  key: string | undefined;
  keyHeader: string;
}

function getFeedConfigs(): FeedConfig[] {
  const keyHeader = process.env.PTV_GTFSR_KEY_HEADER ?? "KeyID";
  const defaultKey = process.env.PTV_GTFSR_KEY;

  const definitions = [
    { urlEnv: "PTV_GTFSR_VEHICLEPOSITIONS_URL", keyEnv: "PTV_GTFSR_KEY" },
    {
      urlEnv: "PTV_GTFSR_METRO_VEHICLEPOSITIONS_URL",
      keyEnv: "PTV_GTFSR_METRO_KEY",
    },
    {
      urlEnv: "PTV_GTFSR_BUS_VEHICLEPOSITIONS_URL",
      keyEnv: "PTV_GTFSR_BUS_KEY",
    },
    {
      urlEnv: "PTV_GTFSR_REGIONAL_VEHICLEPOSITIONS_URL",
      keyEnv: "PTV_GTFSR_REGIONAL_KEY",
    },
  ];

  return definitions
    .map(({ urlEnv, keyEnv }) => ({
      url: process.env[urlEnv],
      key: process.env[keyEnv] ?? defaultKey,
      keyHeader,
    }))
    .filter((f): f is FeedConfig => !!f.url);
}

async function fetchFeed(
  config: FeedConfig,
  method: string,
): Promise<transit_realtime.IFeedMessage> {
  try {
    const response = await fetch(config.url, {
      cache: "no-store",
      headers: config.key ? { [config.keyHeader]: config.key } : {},
    });
    console.info(getTimestamp(), method, response.status, config.url);
    if (!response.ok) return EMPTY_FEED_MESSAGE;
    const buffer = new Uint8Array(await response.arrayBuffer());
    return transit_realtime.FeedMessage.decode(buffer);
  } catch (error) {
    console.error(
      getTimestamp(),
      "Failed to read GTFS-R feed.",
      config.url,
      error,
    );
    return EMPTY_FEED_MESSAGE;
  }
}

async function fetchAndMerge(method: string): Promise<string> {
  const feeds = getFeedConfigs();

  if (feeds.length === 0) {
    console.error(
      getTimestamp(),
      "No GTFS-R vehicle position URLs configured.",
    );
    return JSON.stringify(merge(EMPTY_FEED_MESSAGE));
  }

  try {
    const results = await Promise.all(feeds.map((f) => fetchFeed(f, method)));

    const combined: transit_realtime.IFeedMessage = {
      header: {
        gtfsRealtimeVersion: "2.0",
        timestamp: Math.max(...results.map((f) => num(f.header?.timestamp))),
      },
      entity: results.flatMap((f) => f.entity ?? []),
    };

    lastMerged = merge(combined);
    const body = JSON.stringify(lastMerged);
    lastBody = body;
    lastFetchedAt = Date.now();
    return body;
  } catch (error) {
    console.error(getTimestamp(), "Failed to read GTFS-R feeds.", error);
    return JSON.stringify(merge(EMPTY_FEED_MESSAGE));
  }
}

/**
 * Fetch every configured upstream feed, merge into the retained snapshot, and
 * return the JSON body. Concurrent callers coalesce onto a single upstream fetch.
 */
export function refresh(method = "GET"): Promise<string> {
  pending ??= fetchAndMerge(method).finally(() => {
    pending = null;
  });
  return pending;
}

/** Serve the merged feed as a JSON body, refreshing only if the snapshot is stale. */
export function getBody(method = "GET"): Promise<string> {
  if (lastBody && Date.now() - lastFetchedAt < CACHE_MS)
    return Promise.resolve(lastBody);
  return refresh(method);
}

/** The latest merged feed message, for in-process consumers (e.g. transforms). */
export function getLatestFeed(): transit_realtime.IFeedMessage | null {
  return lastMerged;
}

/**
 * Start polling upstream every POLL_MS so the merged feed stays fresh with no
 * client request required. Idempotent, and a no-op when no feeds are configured.
 */
export function startPolling(): void {
  const globalState = globalThis as typeof globalThis & {
    __vpPolling?: boolean;
  };
  if (globalState.__vpPolling) return;

  if (getFeedConfigs().length === 0) {
    console.warn(
      getTimestamp(),
      "GTFS-R vehicle positions: no feeds configured; poller disabled.",
    );
    return;
  }

  globalState.__vpPolling = true;

  const tick = async () => {
    try {
      await refresh("POLL");
    } catch (error) {
      console.error(
        getTimestamp(),
        "GTFS-R vehicle position poll failed.",
        error,
      );
    }
    const timer = setTimeout(tick, POLL_MS) as { unref?: () => void };
    timer.unref?.();
  };

  console.info(
    getTimestamp(),
    `GTFS-R vehicle positions: polling upstream every ${POLL_MS}ms.`,
  );
  tick();
}

/**
 * Fill in `position.bearing` for fresh entities that arrive without one, derived
 * from the displacement since the vehicle's last known position. An upstream
 * bearing is always kept (0 is a valid due-north value, not "unset"). When the
 * vehicle has barely moved we carry forward its previous heading instead of
 * snapping to a jittery one.
 */
/**
 * Whether the feed actually carries a bearing for this position.
 *
 * `FeedMessage.decode` returns protobuf.js Message instances where an unset
 * proto3 scalar reads as its default (0) via the prototype — so a plain
 * `bearing != null` check treats "no heading" as due-north. Only a bearing that
 * is an *own* property was genuinely present on the wire.
 */
function providedBearing(pos: transit_realtime.IPosition): number | null {
  if (!Object.prototype.hasOwnProperty.call(pos, "bearing")) return null;
  return pos.bearing ?? null;
}

function deriveBearings(
  fresh: transit_realtime.IFeedEntity[],
  prevById: Map<string, transit_realtime.IFeedEntity>,
): void {
  for (const entity of fresh) {
    const pos = entity.vehicle?.position;
    if (!pos || providedBearing(pos) != null) continue;
    const { latitude: lat, longitude: lon } = pos;
    if (lat == null || lon == null || (lat === 0 && lon === 0)) continue;

    const vehicleId = entity.vehicle ? getVehicleId(entity.vehicle) : "";
    const prevPos = vehicleId
      ? prevById.get(vehicleId)?.vehicle?.position
      : undefined;
    if (!prevPos || prevPos.latitude == null || prevPos.longitude == null)
      continue;

    const moved = haversine(prevPos, pos);
    if (moved >= MIN_MOVE_METERS) {
      const deg = computeBearing(
        { latitude: prevPos.latitude, longitude: prevPos.longitude },
        { latitude: lat, longitude: lon },
      );
      pos.bearing = ((deg % 360) + 360) % 360;
    } else {
      // ~Stationary: keep the last derived heading rather than snapping to jitter.
      const prev = providedBearing(prevPos);
      if (prev != null) pos.bearing = prev;
    }
  }
}

function merge(
  feedMessage: transit_realtime.IFeedMessage,
): transit_realtime.IFeedMessage {
  const nowSec = Math.floor(Date.now() / 1000);

  const prevById = new Map<string, transit_realtime.IFeedEntity>();
  for (const entity of lastMerged?.entity ?? []) {
    const { vehicle } = entity;
    const vehicleId = vehicle ? getVehicleId(vehicle) : "";
    if (vehicleId) prevById.set(vehicleId, entity);
  }
  deriveBearings(feedMessage.entity ?? [], prevById);

  const byVehicleId = new Map<string, transit_realtime.IFeedEntity>();
  for (const entity of [
    ...(lastMerged?.entity ?? []),
    ...(feedMessage.entity ?? []),
  ]) {
    const { vehicle } = entity;
    if (!vehicle) continue;
    const vehicleId = getVehicleId(vehicle);
    if (!vehicleId) continue;
    const existing = byVehicleId.get(vehicleId);
    if (
      !existing ||
      num(vehicle.timestamp) >= num(existing.vehicle?.timestamp)
    ) {
      byVehicleId.set(vehicleId, entity);
    }
  }

  for (const [key, entity] of byVehicleId) {
    if (nowSec - num(entity.vehicle?.timestamp) > FORGET_MS / 1000)
      byVehicleId.delete(key);
  }

  const entity = Array.from(byVehicleId.values());
  rematchTripIds(entity);
  // Trams need an async TramTracker lookup, so we can't match them in this sync pass: a background
  // refresh (kicked off here, never awaited) fills tramMatchCache, and applyTramMatches rewrites from
  // it. Order matters — refresh reads the still-original (absent) trip_ids to key the cache, then apply
  // overwrites them from a previous poll's result (so a newly-seen absent tram lights up a poll later).
  void refreshTramMatches(entity);
  applyTramMatches(entity);
  const timestamp = Math.max(
    num(feedMessage.header?.timestamp),
    num(lastMerged?.header?.timestamp),
  );

  return {
    header: { ...(feedMessage.header ?? EMPTY_FEED_MESSAGE.header), timestamp },
    entity,
  };
}

// PTV occasionally stamps a live vehicle with a mislabelled trip_id (notably V/Line: an EXPIRED trip
// whose static schedule is stale). Rewrite it to the real trip the vehicle is running so the whole app —
// liveShapeIds, tripShapeMap, filter variant dots, info panel, services — keys off the correct trip. This
// is the single source of truth, so fixing it here fixes every consumer. resolveTripId only changes a
// trip when it's unscheduled AND a unique active match exists; the 99% scheduled case is a no-op.
//
// Cached (keyed incl. start_date, so day-scoped) so the per-poll pass is O(vehicles) lookups after warmup.
const resolvedTripCache = new Map<string, string>();

function rematchTripIds(entities: transit_realtime.IFeedEntity[]): void {
  if (resolvedTripCache.size > 20_000) resolvedTripCache.clear();
  for (const { vehicle } of entities) {
    const trip = vehicle?.trip;
    const tripId = trip?.tripId;
    if (!trip || !tripId) continue;
    const key = `${tripId}|${trip.routeId ?? ""}|${trip.startTime ?? ""}|${trip.startDate ?? ""}|${trip.directionId ?? ""}`;
    let resolved = resolvedTripCache.get(key);
    if (resolved === undefined) {
      try {
        resolved = resolveTripId(tripId, {
          routeId: trip.routeId,
          startTime: trip.startTime,
          startDate: trip.startDate,
          directionId: trip.directionId ?? null,
        });
      } catch {
        resolved = tripId; // DB not ready / lookup failed — leave PTV's id untouched
      }
      resolvedTripCache.set(key, resolved);
    }
    if (resolved !== tripId) trip.tripId = resolved;
  }
}

// PTV stamps some trams with a trip_id absent from the static feed AND mangles their start_time, so
// resolveTripId can't fix them (it keys off start_time). Instead we recover the scheduled trip from the
// tram's live TramTracker stops (getTramTrackerRun → matchVariantByTramRun). That's an async call, so it
// can't run in the sync merge; refreshTramMatches (fired each poll, never awaited so it can't stall the
// feed) fills this cache, and applyTramMatches rewrites trip_ids from it. Once rewritten, every consumer
// — liveShapeIds/filter dots, the variant + vehicle Services boards, the info panel, the map shape —
// keys off the real trip automatically, exactly like the V/Line/bus rematch above.
//
// Keyed by `${tramNo}|${absentTripId}` so a new run (new absent trip) re-matches; the TTL bounds
// staleness and retries a failed/absent match. A cached `null` means "checked, no match" (skip re-work).
const TRAM_MATCH_TTL_MS = 2 * 60_000;
const tramMatchCache = new Map<string, { trip: string | null; at: number }>();
let tramMatchPending = false;

// Rewrite absent-trip trams to their matched scheduled trip using only the cache (synchronous).
function applyTramMatches(entities: transit_realtime.IFeedEntity[]): void {
  const now = Date.now();
  for (const { vehicle } of entities) {
    const trip = vehicle?.trip;
    const tripId = trip?.tripId;
    const tramNo = vehicle?.vehicle?.id;
    if (!trip || !tripId || !tramNo) continue;
    const hit = tramMatchCache.get(`${tramNo}|${tripId}`);
    if (hit?.trip && now - hit.at < TRAM_MATCH_TTL_MS) trip.tripId = hit.trip;
  }
}

// Fill tramMatchCache for absent-trip trams whose entry is missing/stale. Runs the TramTracker calls
// concurrently and is never awaited by the merge, so a slow/down TramTracker can't delay the feed body.
async function refreshTramMatches(
  entities: transit_realtime.IFeedEntity[],
): Promise<void> {
  if (tramMatchPending) return; // one refresh in flight at a time
  const now = Date.now();
  const todo: { key: string; tramNo: string; routeId: string }[] = [];
  try {
    for (const { vehicle } of entities) {
      const trip = vehicle?.trip;
      const tripId = trip?.tripId;
      const tramNo = vehicle?.vehicle?.id;
      const routeId = trip?.routeId;
      if (!trip || !tripId || !tramNo || !routeId) continue;
      const key = `${tramNo}|${tripId}`;
      const hit = tramMatchCache.get(key);
      if (hit && now - hit.at < TRAM_MATCH_TTL_MS) continue; // fresh (match or known-none)
      // Only trams with a trip absent from GTFS; record a "none" for everything else so it isn't retried.
      if (tripExists(tripId) || !isTramRoute(routeId)) {
        tramMatchCache.set(key, { trip: null, at: now });
        continue;
      }
      todo.push({ key, tramNo, routeId });
    }
  } catch {
    return; // DB not ready — try again next poll
  }
  if (todo.length === 0) return;
  tramMatchPending = true;
  try {
    await Promise.allSettled(
      todo.map(async ({ key, tramNo, routeId }) => {
        const run = await getTramTrackerRun(tramNo, routeId);
        tramMatchCache.set(key, {
          trip: run?.matchedTripId ?? null,
          at: Date.now(),
        });
      }),
    );
  } finally {
    tramMatchPending = false;
    if (tramMatchCache.size > 5000) tramMatchCache.clear();
  }
}

function getVehicleId(vehicle: transit_realtime.IVehiclePosition): string {
  return vehicle?.vehicle?.id ?? "";
}

function num(value: unknown): number {
  if (value == null) return 0;
  // protobuf.js may represent 64-bit ints as Long objects.
  if (typeof value === "object" && "toNumber" in (value as object))
    return (value as { toNumber: () => number }).toNumber();
  return Number(value);
}
