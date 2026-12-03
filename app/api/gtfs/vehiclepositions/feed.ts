import { processShared } from "@/app/lib/process-shared";
import { registerMap } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import { getTramTrackerRun } from "@/app/api/tramtracker/ws3";
import { noteTripReplaced } from "@/app/api/tram-boards";
import { putTramFixes, type TramFix } from "@/app/api/tram-fixes";
import { assignedTramTrip, sweptTramHeadboard } from "@/app/api/tram-sweep";
import {
  getTripSchedule,
  isTramRoute,
  resolveTripId,
  shapePath,
  tripExists,
  tripShapeId,
} from "@/app/api/util";
import { serviceDayOf } from "@/app/api/tram-index";
import { planPosition, schedulePlan } from "@/app/lib/scheduled-position";
import { bearingAtDistance, projectOnPath } from "@/app/lib/along-shape";
import {
  bearing as computeBearing,
  bearingDiff,
  haversine,
  roundCoord,
} from "@/app/lib/geo";
import { MAX_FIX_OFFSET_METRES, nextWrongLeg } from "@/app/lib/tram-progress";
import { VEHICLES } from "@/app/constants";
import { getTimestamp } from "@/app/lib/timestamp";
import type { VehicleMeta } from "@/types/vehicle";
import { resolveVehicles } from "./resolve";
import { fetchRealtimeFeed } from "@/app/api/gtfs/realtime-fetch";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { createHash } from "node:crypto";
import zlib from "node:zlib";

// Shared server-side state for the GTFS-R vehicle position feed, driven by both the route handler and the
// background poller (instrumentation.ts), so the merged snapshot stays current with no client asking.

/** A tram's position timestamp only changes every ~45s (p10 29s / p90 62s) and its fixes arrive 79-112s
 *  stale, so polling at 5s re-downloaded an unchanged feed. `PTV_GTFSR_POLL_MS` overrides it. */
const CACHE_MS = 15_000;
/**
 * How long a vehicle the current poll did not carry stays in the snapshot. Tied to VEHICLES.staleSeconds,
 * past which every surface already disbelieves a fix: at one hour this served 32 extra vehicles (median age
 * 985 s) at their last position, and the merge's `fix` tier drew them.
 *
 * Anything upstream is still sending is served whatever its age (see merge).
 */
const FORGET_MS = VEHICLES.staleSeconds * 1000;
const POLL_MS = Number(process.env.PTV_GTFSR_POLL_MS) || CACHE_MS;

// Below this, displacement is GPS jitter rather than a heading, so the last heading is kept.
const MIN_MOVE_METERS = 10;

const EMPTY_FEED_MESSAGE: transit_realtime.IFeedMessage = {
  entity: [],
  header: { gtfsRealtimeVersion: "2.0", timestamp: 0 },
};

/**
 * The snapshot lives on `globalThis`, not in module scope: the bundler makes several copies of this file
 * (route.ts imports "./feed", everything else the "@/app/..." alias, and instrumentation.ts is bundled
 * apart), each with its own `let`s. Only a copy whose getBody() HTTP called ever filled in, so
 * /api/gtfs/vehiclepositions showed 1169 entities while /api/vehicles' copy read null. One store, so every
 * copy sees one feed.
 */
type FeedState = {
  lastBody: string | null;
  lastEtag: string | null;
  lastEtagAt: number;
  lastFetchedAt: number;
  /** Keyed by lastFetchedAt, so the shared body is compressed once per refresh, not per request. */
  lastGzip: Uint8Array<ArrayBuffer> | null;
  lastGzipAt: number;
  lastMerged: transit_realtime.IFeedMessage | null;
  pending: Promise<string> | null;
  tramMatchPending: boolean;
};

const feedGlobal = globalThis as typeof globalThis & { __vpFeed?: FeedState };
/** `??=`, so a second instance adopts the first's snapshot rather than resetting it. */
const state: FeedState = (feedGlobal.__vpFeed ??= {
  lastBody: null,
  // Content-derived, not lastFetchedAt (which advances even when the data hasn't moved), so a conditional
  // poll gets a 304.
  lastEtag: null,
  lastEtagAt: -1,
  lastFetchedAt: 0,
  lastGzip: null,
  lastGzipAt: -1,
  lastMerged: null,
  pending: null,
  tramMatchPending: false,
});

interface FeedConfig {
  key: string | undefined;
  keyHeader: string;
  url: string;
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

// No last-good copy: merge() already keeps a vehicle the feed stops carrying for FORGET_MS.
async function fetchFeed(
  config: FeedConfig,
  method: string,
): Promise<transit_realtime.IFeedMessage> {
  return (
    (await fetchRealtimeFeed("GTFS-R vehicle positions", config, {
      logAs: method,
    })) ?? EMPTY_FEED_MESSAGE
  );
}

// Drops each entity's top-level `id`: that's PTV's original trip id, which merge() may have rewritten on
// `vehicle.trip.tripId`, so it's a duplicate (~82%) or a stale id the client must ignore. Stripped here,
// not from `lastMerged`, so server consumers keep it; saves ~14% of the payload. A key-name replacer would
// also strip the nested `vehicle.vehicle.id`, which the client keys off.
export function serializeForClient(
  feed: transit_realtime.IFeedMessage,
  resolved: Record<string, VehicleMeta> = {},
): string {
  return JSON.stringify({
    header: feed.header,
    // A map beside the entities rather than folded in, so the GTFS-R shape on the wire stays the feed's
    // own. See types/vehicle.ts.
    resolved,
    // `vehicle` is the only field a vehicle-positions FeedEntity carries. (FeedEntity.id is required in the
    // bindings' type, so it can't be `delete`d; emitting DIFFERENTIAL would need is_deleted back here.)
    entity: (feed.entity ?? []).map((e) => {
      const v = e.vehicle;
      const pos = v?.position;
      if (!v || !pos) return { vehicle: v };
      // Coords → 6 dp, heading → whole degrees, on a copy: lastMerged keeps full precision for the next
      // deriveBearings. Spreading a protobuf message copies only set fields, so absent `bearing` stays so.
      const position = { ...pos };
      if (position.latitude != null)
        position.latitude = roundCoord(position.latitude);
      if (position.longitude != null)
        position.longitude = roundCoord(position.longitude);
      if (position.bearing != null)
        position.bearing = Math.round(position.bearing);
      const vehicle = { ...v, position };
      // `timestamp` is a protobuf Long, which JSON-serialises to {low,high,unsigned} and breaks the
      // client's Number() parse. The message's own toJSON unwrapped it before we bypassed it.
      if (vehicle.timestamp != null) vehicle.timestamp = num(vehicle.timestamp);
      return { vehicle };
    }),
  });
}

async function fetchAndMerge(method: string): Promise<string> {
  const feeds = getFeedConfigs();

  if (feeds.length === 0) {
    console.error(
      getTimestamp(),
      "No GTFS-R vehicle position URLs configured.",
    );
    return serializeForClient(merge(EMPTY_FEED_MESSAGE));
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

    state.lastMerged = merge(combined);
    // After merge, so it resolves the trip ids actually published (rematched V/Line, sweep-assigned trams,
    // reversed-leg claims dropped).
    const body = serializeForClient(
      state.lastMerged,
      await resolveVehicles(state.lastMerged),
    );
    state.lastBody = body;
    state.lastFetchedAt = Date.now();
    return body;
  } catch (error) {
    console.error(getTimestamp(), "Failed to read GTFS-R feeds.", error);
    return serializeForClient(merge(EMPTY_FEED_MESSAGE));
  }
}

/** Concurrent callers coalesce onto a single upstream fetch. */
export function refresh(method = "GET"): Promise<string> {
  state.pending ??= fetchAndMerge(method).finally(() => {
    state.pending = null;
  });
  return state.pending;
}

/** Refreshes only if the snapshot is stale, and then serves the stale one meanwhile: a request never waits
 *  on the upstream unless there's nothing to serve yet. */
export function getBody(method = "GET"): Promise<string> {
  if (!state.lastBody) return refresh(method);
  if (Date.now() - state.lastFetchedAt >= CACHE_MS)
    void refresh(method).catch(() => {});
  return Promise.resolve(state.lastBody);
}

/**
 * Memoised per snapshot, so we compress once per refresh however many clients poll. Sync gzip briefly
 * blocks the event loop (~tens of ms), only on the first gzip request after each refresh.
 */
export async function getGzipBody(
  method = "GET",
): Promise<Uint8Array<ArrayBuffer>> {
  const body = await getBody(method);
  if (state.lastGzip && state.lastGzipAt === state.lastFetchedAt) return state.lastGzip;
  // A fresh ArrayBuffer-backed Uint8Array is a valid Response BodyInit (Buffer and views over node's pooled
  // ArrayBufferLike aren't). One ~50KB copy per snapshot.
  state.lastGzip = new Uint8Array(zlib.gzipSync(body));
  state.lastGzipAt = state.lastFetchedAt;
  return state.lastGzip;
}

/**
 * Quoted sha1 of the identity body, memoised per snapshot; `Vary: Accept-Encoding` keeps gzip/identity
 * cache entries apart.
 */
export async function getEtag(method = "GET"): Promise<string> {
  const body = await getBody(method);
  if (state.lastEtag && state.lastEtagAt === state.lastFetchedAt) return state.lastEtag;
  state.lastEtag = `"${createHash("sha1").update(body).digest("base64")}"`;
  state.lastEtagAt = state.lastFetchedAt;
  return state.lastEtag;
}

/** For in-process consumers. */
export function getLatestFeed(): transit_realtime.IFeedMessage | null {
  return state.lastMerged;
}

/** Idempotent, and a no-op when no feeds are configured. */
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
 * `FeedMessage.decode` returns protobuf.js Messages where an unset proto3 scalar reads as its default (0)
 * via the prototype, so `bearing != null` would read "no heading" as due north. Only an own property was
 * on the wire.
 */
function providedBearing(pos: transit_realtime.IPosition): number | null {
  if (!Object.prototype.hasOwnProperty.call(pos, "bearing")) return null;
  return pos.bearing ?? null;
}

/** Fill in `position.bearing` for entities that arrive without one, from the displacement since the
 *  vehicle's last position. An upstream bearing is always kept (0 is due north, not "unset"). */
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
      // ~Stationary: keep the last heading rather than snapping to jitter.
      const prev = providedBearing(prevPos);
      if (prev != null) pos.bearing = prev;
    }
  }
}

/** Below this, travel between two reported positions states no direction. 100 m is about a minute and a
 *  half of tram travel; fixes are ~90 s apart anyway. Well above MIN_MOVE_METERS, which only has to beat
 *  jitter to be worth drawing. */
const WRONG_LEG_MIN_MOVE_METRES = 100;

/** Consecutive wrong-leg readings per tram (see nextWrongLeg). Process-shared: merge runs in whichever module
 *  copy starts a refresh, and a per-copy count split the two strikes between copies. */
const wrongLegStrikes = processShared(
  "vehiclepositions-feed:v1",
  "wrongLegStrikes",
  () => new Map<string, number>(),
);

/** shapePath already caches by shape_id; this saves the per-tram-per-poll trips lookup. */
const tripShapeCache = processShared(
  "vehiclepositions-feed:v1",
  "tripShapeCache",
  () => new Map<string, string | null>(),
);

function shapeForTrip(tripId: string): ReturnType<typeof shapePath> {
  let shapeId = tripShapeCache.get(tripId);
  if (shapeId === undefined) {
    shapeId = tripShapeId(tripId);
    if (tripShapeCache.size > 5_000) tripShapeCache.clear();
    tripShapeCache.set(tripId, shapeId);
  }
  return shapeId ? shapePath(shapeId) : null;
}

/** A tram travelling the other way doesn't assert this run.
 *
 *  The feed's tram-to-trip binding is the weakest claim either source makes, and when wrong it's usually
 *  inverted (the return leg). So the tram's travel between two reported positions is compared with the
 *  claimed trip's shape direction where it has reached; opposed by more than
 *  VEHICLES.reversedBearingDegrees twice running (nextWrongLeg), the trip claim goes. The route stays, so
 *  it still draws on the right line; the trip draws as a vehicle-less ghost. Skipped for a sweep-assigned
 *  trip, which is better evidenced.
 *
 *  Scored against the archive (11 Sep PM peak, 12 Sep AM peak; truth = forward travel over the next ten
 *  minutes): 9 true drops to 2 false, at 6% recall (it needs 100 m of travel between polls twice). That
 *  trade suits a rule that removes information; 3-6 strikes and 3/5-minute baselines were all worse.
 *
 *  The false positives are one shape of mistake: tram 2070, four minutes late off its previous run, ran
 *  backwards along its next run's shape for three minutes before turning. 6059 did the same for ten minutes
 *  and never turned, so nothing cheap separates them. */
function dropReversedTramTrips(
  entities: transit_realtime.IFeedEntity[],
  prevById: Map<string, transit_realtime.IFeedEntity>,
): void {
  for (const { vehicle } of entities) {
    const trip = vehicle?.trip;
    const tripId = trip?.tripId;
    const position = vehicle?.position;
    const tramNo = vehicle?.vehicle?.id;
    if (!trip || !tripId || !position || !tramNo) continue;
    if (!trip.routeId || !isTramRoute(trip.routeId)) continue;
    if (assignedTramTrip(String(tramNo))?.tripId === tripId) continue;

    const diff = wrongLegDiff(String(tramNo), position, tripId, prevById);
    const { wrongLeg, strikes } = nextWrongLeg(
      diff,
      wrongLegStrikes.get(String(tramNo)) ?? 0,
    );
    wrongLegStrikes.set(String(tramNo), strikes);
    if (!wrongLeg) continue;
    // `null`, not `delete`, which would leave protobuf's default ("") showing through the prototype.
    trip.tripId = null;
    // An entry caught describing the wrong run isn't trusted about position either (see tripWasReplaced).
    noteTripReplaced(String(tramNo));
  }
}

/** Degrees between where this tram is going and where the claimed run goes at the point it has reached.
 *  Null with no previous position, too little travel, no shape, or a position too far off the shape.
 *  Exported so the archive harness can score the rule without re-implementing it. */
export function wrongLegDiff(
  tramNo: string,
  position: transit_realtime.IPosition,
  tripId: string,
  prevById: Map<string, transit_realtime.IFeedEntity>,
): number | null {
  const previous = prevById.get(tramNo)?.vehicle?.position;
  if (
    position.latitude == null ||
    position.longitude == null ||
    previous?.latitude == null ||
    previous.longitude == null
  )
    return null;
  const from = { latitude: previous.latitude, longitude: previous.longitude };
  const to = { latitude: position.latitude, longitude: position.longitude };
  if (haversine(from, to) < WRONG_LEG_MIN_MOVE_METRES) return null;
  const shape = shapeForTrip(tripId);
  if (!shape) return null;
  const foot = projectOnPath(to, shape.path, shape.cum);
  // Off the run entirely: a different complaint.
  if (!foot || foot.offset > MAX_FIX_OFFSET_METRES) return null;
  const runBearing = bearingAtDistance(shape.path, shape.cum, foot.along);
  if (runBearing == null) return null;
  return bearingDiff((computeBearing(from, to) + 360) % 360, runBearing);
}

function merge(
  feedMessage: transit_realtime.IFeedMessage,
): transit_realtime.IFeedMessage {
  const nowSec = Math.floor(Date.now() / 1000);

  const prevById = new Map<string, transit_realtime.IFeedEntity>();
  for (const entity of state.lastMerged?.entity ?? []) {
    const { vehicle } = entity;
    const vehicleId = vehicle ? getVehicleId(vehicle) : "";
    if (vehicleId) prevById.set(vehicleId, entity);
  }
  deriveBearings(feedMessage.entity ?? [], prevById);

  const byVehicleId = new Map<string, transit_realtime.IFeedEntity>();
  for (const entity of [
    ...(state.lastMerged?.entity ?? []),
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

  // Only vehicles this poll did not carry: anything upstream is sending passes through however old, making
  // this a mirror of the feed (judging staleness is the map's job). Applying it to everything dropped 14
  // vehicles upstream was still publishing.
  const carried = new Set(
    (feedMessage.entity ?? []).flatMap(({ vehicle }) => {
      const id = vehicle ? getVehicleId(vehicle) : "";
      return id ? [id] : [];
    }),
  );
  for (const [key, entity] of byVehicleId) {
    if (carried.has(key)) continue;
    if (nowSec - num(entity.vehicle?.timestamp) > FORGET_MS / 1000)
      byVehicleId.delete(key);
  }

  const entity = Array.from(byVehicleId.values());
  rematchTripIds(entity);
  // Trams need an async TramTracker lookup, so a background refresh (never awaited) fills tramMatchCache
  // and applyTramMatches rewrites from it. Order matters: refresh keys the cache off the original
  // trip_ids, then apply overwrites them from a previous poll's result (a new tram lights up a poll late).
  void refreshTramMatches(entity);
  applyTramMatches(entity);
  // After the rewrites, so it judges the claim actually published and recognises sweep-assigned trips.
  dropReversedTramTrips(entity, prevById);
  // After applyTramMatches, so a rewritten or flagged tram is marked by the time the sweep reads it.
  // Pushed, not pulled, because this module imports the sweep (as the boards are, see tram-boards).
  const fixes = new Map<string, TramFix>();
  for (const item of entity) {
    const vehicle = item.vehicle;
    const position = vehicle?.position;
    const vehicleId = vehicle ? getVehicleId(vehicle) : "";
    if (!position || !vehicleId || position.latitude == null) continue;
    fixes.set(vehicleId, {
      lat: position.latitude,
      lon: position.longitude ?? 0,
      bearing: providedBearing(position),
      at: num(vehicle?.timestamp) * 1000,
    });
  }
  putTramFixes(fixes);

  const timestamp = Math.max(
    num(feedMessage.header?.timestamp),
    num(state.lastMerged?.header?.timestamp),
  );

  return {
    header: { ...(feedMessage.header ?? EMPTY_FEED_MESSAGE.header), timestamp },
    entity,
  };
}

// PTV occasionally stamps a vehicle with a mislabelled trip_id (notably V/Line: an expired trip). Rewritten
// here once so every consumer keys off the real trip. resolveTripId only changes an unscheduled trip with a
// unique active match; the 99% scheduled case is a no-op. Keyed incl. start_date, so day-scoped.
const resolvedTripCache = processShared(
  "vehiclepositions-feed:v1",
  "resolvedTripCache",
  () => new Map<string, string>(),
);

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

// PTV stamps some trams with a trip_id absent from the static feed and a mangled start_time, so
// resolveTripId can't fix them. Instead the trip is recovered from the tram's live TramTracker stops
// (getTramTrackerRun → matchVariantByTramRun), async, via refreshTramMatches → this cache →
// applyTramMatches.
//
// Keyed by `${tramNo}|${absentTripId}` so a new run re-matches; the TTL retries a failed match. A cached
// `null` means "checked, no match".
const TRAM_MATCH_TTL_MS = 2 * 60_000;
const tramMatchCache = processShared(
  "vehiclepositions-feed:v1",
  "tramMatchCache",
  () => new Map<string, { at: number; trip: string | null }>(),
);

// Synchronous: uses only the cache.
function applyTramMatches(entities: transit_realtime.IFeedEntity[]): void {
  const now = Date.now();
  for (const { vehicle } of entities) {
    const trip = vehicle?.trip;
    const tripId = trip?.tripId;
    const tramNo = vehicle?.vehicle?.id;
    if (!trip || !tripId || !tramNo) continue;
    const hit = tramMatchCache.get(`${tramNo}|${tripId}`);
    if (hit?.trip && now - hit.at < TRAM_MATCH_TTL_MS) trip.tripId = hit.trip;
    // The sweep outranks the feed on which trip a tram is running. Of 47 trams where the two named
    // different trips, TramTracker's stopping pattern supported the sweep's 22 times and the feed's zero
    // (24 fitted both). All 22 were direction inversions, on routes 30, 58, 59, 70, 82, 12, 1, 48 and 109.
    // The vehicle id is still trusted (it joins the two sources); the feed's trip isn't.
    const assigned = assignedTramTrip(tramNo);
    if (assigned?.tripId && assigned.tripId !== trip.tripId) {
      trip.tripId = assigned.tripId;
      // So the map can decline to trust this entry's position too (see tripWasReplaced).
      noteTripReplaced(tramNo);
    }
  }

  // One tram per trip, after the rewrites. The sweep's guarantee only covers trams it assigned, so a tram
  // it didn't can keep a trip the sweep gave someone else (03-72--88-T5-142612299 on both 123 and 220). One
  // of the pair is wrong, so the loser drops the trip but keeps its route.
  //
  // The sweep's claim wins where it has one. Otherwise (every collision when TramTracker is unavailable)
  // the trip's undelayed timetable ranks which tram is nearer where the run should be; a sync pass can't
  // await the delay feed. A ranking survives lateness that a placement wouldn't (median 614 m off the
  // undelayed point): it picked the right tram in 33 of 37 synthetic collisions, each giving the wrong one
  // the fresher fix.
  const owner = new Map<string, string>();
  for (const { vehicle } of entities) {
    const tramNo = vehicle?.vehicle?.id;
    if (!tramNo) continue;
    const assigned = assignedTramTrip(tramNo);
    if (assigned?.tripId) owner.set(assigned.tripId, tramNo);
  }
  const claimants = new Map<string, transit_realtime.IVehiclePosition[]>();
  for (const { vehicle } of entities) {
    const trip = vehicle?.trip;
    const tramNo = vehicle?.vehicle?.id;
    if (!trip?.tripId || !tramNo) continue;
    const holder = owner.get(trip.tripId);
    if (holder && holder !== tramNo) {
      trip.tripId = null;
      continue;
    }
    // Trams only: the tiebreak was scored on trams, and other modes have resolveTripId (re-matching on
    // start_time rather than dropping the claim).
    if (trip.routeId && isTramRoute(trip.routeId))
      claimants.set(trip.tripId, [
        ...(claimants.get(trip.tripId) ?? []),
        vehicle,
      ]);
  }
  for (const [tripId, holders] of claimants) {
    if (holders.length < 2 || owner.has(tripId)) continue;
    const keep = nearestToSchedule(tripId, holders);
    for (const vehicle of holders)
      if (vehicle !== keep && vehicle.trip) vehicle.trip.tripId = null;
  }
}

/** Straight-line to the point between the run's two current stops: schedulePlan + planPosition minus the
 *  shape, which comparing two candidates hundreds of metres apart doesn't need. */
function nearestToSchedule(
  tripId: string,
  holders: transit_realtime.IVehiclePosition[],
): transit_realtime.IVehiclePosition {
  return nearestTo(scheduledPoint(tripId, Date.now()), holders);
}

/** Null outside the run's own span, or for a trip we hold no timetable for. Exported so a harness can
 *  score the tiebreak. */
export function scheduledPoint(
  tripId: string,
  now: number,
): { latitude: number; longitude: number } | null {
  const schedule = getTripSchedule(tripId);
  if (!schedule?.stops.length) return null;
  const at = planPosition(
    schedulePlan(schedule.stops, serviceDayOf(now)),
    0,
    now,
  );
  if (!at) return null;
  const points = new Map(
    schedule.stops.map((stop) => [
      stop.stop_id,
      { latitude: stop.latitude, longitude: stop.longitude },
    ]),
  );
  const from = points.get(at.from.stopId);
  const to = points.get(at.to.stopId);
  if (!from || !to) return null;
  return {
    latitude: from.latitude + (to.latitude - from.latitude) * at.progress,
    longitude: from.longitude + (to.longitude - from.longitude) * at.progress,
  };
}

/** Falls back to the most recently seen when the schedule can't place the run or no claimant states a
 *  position: the better guess at which tram is running it. Exported for the tests. */
export function nearestTo(
  target: { latitude: number; longitude: number } | null,
  holders: transit_realtime.IVehiclePosition[],
): transit_realtime.IVehiclePosition {
  const freshest = holders.reduce((best, vehicle) =>
    num(vehicle.timestamp) > num(best.timestamp) ? vehicle : best,
  );
  if (!target) return freshest;
  let best = freshest;
  let bestMetres = Infinity;
  for (const vehicle of holders) {
    const position = vehicle.position;
    if (position?.latitude == null || position.longitude == null) continue;
    const metres = haversine(
      { latitude: position.latitude, longitude: position.longitude },
      target,
    );
    if (metres < bestMetres) {
      bestMetres = metres;
      best = vehicle;
    }
  }
  return best;
}

// Never awaited by the merge, so a slow or down TramTracker can't delay the feed body.
async function refreshTramMatches(
  entities: transit_realtime.IFeedEntity[],
): Promise<void> {
  if (state.tramMatchPending) return; // one refresh in flight at a time
  const now = Date.now();
  const todo: { key: string; routeId: string; tramNo: string }[] = [];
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
      // Records a "none" for everything else so it isn't retried.
      if (tripExists(tripId) || !isTramRoute(routeId)) {
        tramMatchCache.set(key, { trip: null, at: now });
        continue;
      }
      todo.push({ key, tramNo, routeId });
    }
  } catch {
    return; // DB not ready — try again next poll
  }
  // Before the early return: most polls have nothing to match, and only those used to reach the cap.
  if (tramMatchCache.size > 5000) tramMatchCache.clear();
  if (todo.length === 0) return;
  state.tramMatchPending = true;
  try {
    await Promise.allSettled(
      todo.map(async ({ key, tramNo, routeId }) => {
        const run = await getTramTrackerRun(
          tramNo,
          routeId,
          sweptTramHeadboard(tramNo),
        );
        tramMatchCache.set(key, {
          trip: run?.matchedTripId ?? null,
          at: Date.now(),
        });
      }),
    );
  } finally {
    state.tramMatchPending = false;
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

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  tripShapeCache.clear();
  resolvedTripCache.clear();
  tramMatchCache.clear();
});

// Sizes for /api/debug/memory.
registerMap("gtfs/vehiclepositions/feed.tripShapeCache", tripShapeCache);
registerMap("gtfs/vehiclepositions/feed.resolvedTripCache", resolvedTripCache);
registerMap("gtfs/vehiclepositions/feed.tramMatchCache", tramMatchCache);
registerMap("gtfs/vehiclepositions/feed.wrongLegStrikes", wrongLegStrikes);
