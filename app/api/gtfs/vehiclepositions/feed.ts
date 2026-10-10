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
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { createHash } from "node:crypto";
import zlib from "node:zlib";

// Shared server-side state for the GTFS-R vehicle position feed. Both the route
// handler and the background poller (started from instrumentation.ts) drive this
// module, so the merged feed stays current whether or not a client is asking —
// giving downstream data transformation an always-fresh snapshot to read.

/** How long a polled GTFS-R snapshot is served before another is fetched.
 *
 *  15s. The upstream feed does not move faster than this in a way we can use: a tram's own position
 *  timestamp only changes every ~45s (measured p10 29s / p50 46s / p90 62s), and its fixes arrive 79-112s
 *  stale, so polling at 5s re-downloaded a feed that had not meaningfully changed. Metro and bus update
 *  more often than trams, but not per-second either. `PTV_GTFSR_POLL_MS` still overrides it. */
const CACHE_MS = 15_000;
/**
 * How long a vehicle stays in the snapshot after its last report.
 *
 * TIED TO THE APP'S OWN STALENESS RULE, not picked. Past VEHICLES.staleSeconds every surface already
 * treats a fix as no longer current — the map's hide gates, the live-evidence verdict, the status
 * dots — so retaining one past that serves a position nothing downstream is willing to believe.
 *
 * It was ONE HOUR, which made this endpoint something other than a feed mirror: measured against
 * upstream it carried 133 vehicles to upstream's 101, and the 32 extra had a median age of 985 s and
 * a maximum of 2456 s — vehicles that stopped reporting forty minutes earlier, still served at their
 * last position. The merge's `fix` tier reads the same snapshot, so those were drawn on the map too.
 *
 * Applies only to vehicles the current poll did NOT carry — see merge. One upstream is still sending
 * is served whatever its age, because this endpoint mirrors the feed; the window is about how long a
 * vehicle that has gone quiet keeps its last position. At CACHE_MS = 15 s that is twelve polls' grace.
 */
const FORGET_MS = VEHICLES.staleSeconds * 1000;
const POLL_MS = Number(process.env.PTV_GTFSR_POLL_MS) || CACHE_MS;

// Minimum travel between polls (metres) before we trust the displacement as a real
// heading rather than GPS jitter. Below this we keep the vehicle's last heading.
const MIN_MOVE_METERS = 10;

const EMPTY_FEED_MESSAGE: transit_realtime.IFeedMessage = {
  entity: [],
  header: { gtfsRealtimeVersion: "2.0", timestamp: 0 },
};

/**
 * THE SNAPSHOT LIVES ON `globalThis`, NOT IN MODULE SCOPE.
 *
 * This file gets more than one instance. `vehiclepositions/route.ts` imports it as "./feed" while
 * everything else uses the "@/app/..." alias, and `instrumentation.ts` is bundled apart from route
 * handlers whichever specifier it uses — so the bundler produces several copies, each with its own
 * `let`s. Only a copy whose own getBody() is called by HTTP ever fills in: the feed route's copy did,
 * so /api/gtfs/vehiclepositions looked healthy at 1169 entities while /api/vehicles' copy read
 * `getLatestFeed() === null` and drew nothing. A restart never helped, because this is structural and
 * not stale state.
 *
 * `startPolling` already guarded itself with `globalThis.__vpPolling` for exactly this reason. The
 * guard was shared; the data it guards was not. One store, so every copy sees one feed.
 */
type FeedState = {
  lastBody: string | null;
  lastEtag: string | null;
  lastEtagAt: number;
  lastFetchedAt: number;
  /** The gzip of lastBody, memoised per snapshot (keyed by lastFetchedAt) so the shared body is
   *  compressed ONCE per refresh rather than once per client request. */
  lastGzip: Uint8Array<ArrayBuffer> | null;
  lastGzipAt: number;
  lastMerged: transit_realtime.IFeedMessage | null;
  pending: Promise<string> | null;
  tramMatchPending: boolean;
};

const feedGlobal = globalThis as typeof globalThis & { __vpFeed?: FeedState };
/** `??=`, so a second instance ADOPTS the first's snapshot rather than resetting it. */
const state: FeedState = (feedGlobal.__vpFeed ??= {
  lastBody: null,
  // Content-derived (not lastFetchedAt, which advances on every refresh even when the data has not
  // moved) so it stays stable while the body does — letting a conditional poll get a 304.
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

// Serialise the merged feed for the client, dropping each entity's top-level `id`. That id is the
// ORIGINAL upstream trip id (PTV sets FeedEntity.id = trip id); we rewrite mislabelled V/Line and
// absent-trip tram trips onto `vehicle.trip.tripId` in merge(), so `id` is either a duplicate of
// tripId (~82%) or the stale pre-rematch id the client must ignore. Stripping it here — not from
// `lastMerged` — keeps the in-memory snapshot intact for server consumers (getLatestFeed, raw-PTV
// traceability) while shaving ~14% off the transferred payload. A key-name replacer can't be used:
// it would also strip the nested `vehicle.vehicle.id`, which the client keys off.
export function serializeForClient(
  feed: transit_realtime.IFeedMessage,
  resolved: Record<string, VehicleMeta> = {},
): string {
  return JSON.stringify({
    header: feed.header,
    // What the server worked out about each vehicle — its route, variant, run length and, for the trams
    // the feed gives no heading for, a bearing. Sent as a map beside the entities rather than folded
    // into them so the GTFS-R shape on the wire stays exactly the feed's own. See types/vehicle.ts.
    resolved,
    // Keep only `vehicle` — the sole field a vehicle-positions FeedEntity carries. This drops the
    // top-level `id` without mutating lastMerged. (FeedEntity.id is required in the bindings' type, so
    // it can't be `delete`d; if we ever emit DIFFERENTIAL, is_deleted would need adding back here.)
    entity: (feed.entity ?? []).map((e) => {
      const v = e.vehicle;
      const pos = v?.position;
      if (!v || !pos) return { vehicle: v };
      // Trim incompressible precision on the wire (coords → 6 dp, heading → whole degrees) by
      // serialising a rounded COPY of the position — lastMerged keeps the full-precision values that
      // deriveBearings needs to compute headings next poll. Spreading a protobuf message copies only
      // set fields, so an absent `bearing` stays absent rather than defaulting to 0.
      const position = { ...pos };
      if (position.latitude != null)
        position.latitude = roundCoord(position.latitude);
      if (position.longitude != null)
        position.longitude = roundCoord(position.longitude);
      if (position.bearing != null)
        position.bearing = Math.round(position.bearing);
      const vehicle = { ...v, position };
      // `timestamp` is a protobuf Long on the message. Spreading copies the raw Long, which JSON-serialises
      // to {low,high,unsigned} and breaks the client's num()/Number() parse (its toNumber is gone after the
      // round-trip). Unwrap to a plain number — the message's own toJSON did this before we bypassed it.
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
    // After merge, so it reads the trip ids that will actually be published (rematched V/Line, sweep-
    // assigned trams, reversed-leg claims already dropped) — resolving before any of that would
    // attribute vehicles to runs the snapshot goes on to disown.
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

/**
 * Fetch every configured upstream feed, merge into the retained snapshot, and
 * return the JSON body. Concurrent callers coalesce onto a single upstream fetch.
 */
export function refresh(method = "GET"): Promise<string> {
  state.pending ??= fetchAndMerge(method).finally(() => {
    state.pending = null;
  });
  return state.pending;
}

/** Serve the merged feed as a JSON body, refreshing only if the snapshot is stale. */
export function getBody(method = "GET"): Promise<string> {
  if (state.lastBody && Date.now() - state.lastFetchedAt < CACHE_MS)
    return Promise.resolve(state.lastBody);
  return refresh(method);
}

/**
 * gzip of the current snapshot, for clients that accept it. Memoised per snapshot, so we compress once
 * per 5s refresh regardless of how many clients poll. Sync gzip: it briefly blocks the event loop, but
 * only on the first gzip request after each refresh (~tens of ms for this body), which is a fair trade
 * for not re-compressing per request. The route falls back to the identity body for non-gzip clients.
 */
export async function getGzipBody(
  method = "GET",
): Promise<Uint8Array<ArrayBuffer>> {
  const body = await getBody(method);
  if (state.lastGzip && state.lastGzipAt === state.lastFetchedAt) return state.lastGzip;
  // Copy into a fresh ArrayBuffer-backed Uint8Array — a valid Response BodyInit (Buffer, and views over
  // node's pooled ArrayBufferLike, aren't). One ~50KB copy per snapshot, not per request.
  state.lastGzip = new Uint8Array(zlib.gzipSync(body));
  state.lastGzipAt = state.lastFetchedAt;
  return state.lastGzip;
}

/**
 * A strong ETag for the current snapshot (quoted sha1 of the body), memoised per snapshot. Encoding-
 * agnostic: it hashes the identity body, and `Vary: Accept-Encoding` keeps gzip/identity cache entries
 * apart. Lets the route answer a matching If-None-Match with 304 instead of resending the body.
 */
export async function getEtag(method = "GET"): Promise<string> {
  const body = await getBody(method);
  if (state.lastEtag && state.lastEtagAt === state.lastFetchedAt) return state.lastEtag;
  state.lastEtag = `"${createHash("sha1").update(body).digest("base64")}"`;
  state.lastEtagAt = state.lastFetchedAt;
  return state.lastEtag;
}

/** The latest merged feed message, for in-process consumers (e.g. transforms). */
export function getLatestFeed(): transit_realtime.IFeedMessage | null {
  return state.lastMerged;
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

/** How far a tram must have travelled between two reported positions before that travel states a
 *  DIRECTION. Below it the displacement is GPS jitter and a bearing taken from it means nothing; 100 m is
 *  about a minute and a half of a Melbourne tram, and the feed's fixes are ~90 s apart anyway. Well above
 *  deriveBearings' own MIN_MOVE_METERS, which only has to beat jitter to be worth drawing. */
const WRONG_LEG_MIN_MOVE_METRES = 100;

/** Consecutive wrong-leg readings per tram — see nextWrongLeg. Module-level like the rest of this file's
 *  poll-to-poll state (lastMerged, tramMatchCache); the strike only has to survive between polls. */
const wrongLegStrikes = new Map<string, number>();

/** Trip → its shape's path, memoised. shapePath already caches by shape_id; this saves the trips lookup
 *  that finds it, which would otherwise run per tram per poll. */
const tripShapeCache = new Map<string, string | null>();

function shapeForTrip(tripId: string): ReturnType<typeof shapePath> {
  let shapeId = tripShapeCache.get(tripId);
  if (shapeId === undefined) {
    shapeId = tripShapeId(tripId);
    if (tripShapeCache.size > 5_000) tripShapeCache.clear();
    tripShapeCache.set(tripId, shapeId);
  }
  return shapeId ? shapePath(shapeId) : null;
}

/** A TRAM TRAVELLING THE OTHER WAY DOESN'T ASSERT THIS RUN.
 *
 *  The feed's tram-to-trip binding is the weakest claim either source makes, and when it is wrong it is
 *  usually inverted — the tram tagged with the return leg, so its marker, its stop list and its Services
 *  board all describe a journey it is not making. The sweep used to overrule those outright, having
 *  matched the tram's whole TramTracker stop pattern; with TramTracker unavailable nothing does.
 *
 *  So the tram is asked to corroborate the claim itself, the only way it can: by where it is going. Its
 *  travel between two reported positions is compared with the direction of the claimed trip's own shape
 *  at the point it has reached, and a heading opposed by more than VEHICLES.reversedBearingDegrees means
 *  the run being claimed is the other one. Twice running (nextWrongLeg) and the trip claim goes.
 *
 *  The trip, not the entry. Its ROUTE is untouched — that part was never in doubt, and the tram keeps
 *  drawing on the right line — exactly as the duplicate-trip case below leaves the loser. What it stops
 *  doing is naming a service, so nothing downstream builds a stop list, a timeline or a Services board
 *  from a run the tram is driving away from. The trip itself keeps its own predictions and draws as a
 *  vehicle-less ghost, which is the honest picture: the service is running, we just cannot say this tram
 *  is on it.
 *
 *  Skipped for a trip the SWEEP assigned — that claim is better evidenced than this test, and it is the
 *  one this exists to stand in for.
 *
 *  SCORED AGAINST THE ARCHIVE (11 Sep PM peak, 2h, and 12 Sep AM peak, 1.5h; truth = whether the tram
 *  went on to travel FORWARD along the claimed run over the next ten minutes): 9 true drops against 2
 *  false ones, so it is right about 4 times in 5 when it fires — and it fires rarely, on two trams per
 *  two-hour window. Recall is 6%: most inverted claims are never judged at all, because the rule wants
 *  100m of travel between consecutive polls twice running and a tram in traffic rarely gives it. That
 *  trade is the right way round for a rule that REMOVES information, and it was chosen rather than
 *  assumed — a sweep of the alternatives (3 to 6 strikes, and baselines of 3 and 5 minutes instead of
 *  the previous poll) lost precision or recall or both at every setting.
 *
 *  The false positives are one tram, and one shape of mistake: 2070 on 12 Sep was four minutes late
 *  finishing its previous run, so it approached its next run's terminus BACKWARDS along that run's own
 *  shape for three minutes before turning and leaving forwards. Its trip claim was right; it just had
 *  not started it yet. isPhantom does not catch this (the nominal start time had passed), and no cheap
 *  test separates it from a tram genuinely running the other leg — 6059 on 11 Sep did the same thing for
 *  ten minutes and never turned. Two strikes is the line between them, imperfectly. */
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
    // `null`, like the duplicate-trip loser below — `delete` would leave protobuf's own default ("")
    // showing through the message's prototype, which reads as a trip id that happens to be empty.
    trip.tripId = null;
    // The same signal the sweep's own override raises, and for the same reason: an entry we have just
    // caught describing the wrong run is not one to trust about position either (see tripWasReplaced).
    noteTripReplaced(String(tramNo));
  }
}

/** Degrees between where this tram is GOING and where the claimed run goes at the point it has reached.
 *  Null where there is nothing to compare: no previous position, too little travel to have a direction,
 *  no shape for the trip, or a position too far off that shape to be about it.
 *
 *  Exported so the archive harness can score the rule against TramTracker's own answer for the same
 *  tram at the same instant, without re-implementing the comparison it is scoring. */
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
  // Off the run entirely: that is a different complaint, and this one has nothing to say about it.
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

  // The window applies ONLY to vehicles this poll did not carry. Anything upstream is actively
  // sending passes through however old its own timestamp is — that is what makes this a mirror of the
  // feed rather than an opinion about it, and judging staleness is the map's job, which it already
  // does (VEHICLES.staleSeconds, the hide gates, live-evidence). Applying the window to everything
  // dropped 14 vehicles upstream was still publishing.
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
  // Trams need an async TramTracker lookup, so we can't match them in this sync pass: a background
  // refresh (kicked off here, never awaited) fills tramMatchCache, and applyTramMatches rewrites from
  // it. Order matters — refresh reads the still-original (absent) trip_ids to key the cache, then apply
  // overwrites them from a previous poll's result (so a newly-seen absent tram lights up a poll later).
  void refreshTramMatches(entity);
  applyTramMatches(entity);
  // After the rewrites, so it judges the claim that will actually be published — and so a trip the sweep
  // assigned is already in place to be recognised and left alone.
  dropReversedTramTrips(entity, prevById);
  // Hand the sweep this poll's reported tram positions — after applyTramMatches, so a tram whose entry was
  // rewritten (or flagged via noteTripReplaced) is already marked by the time the sweep reads it. Published
  // rather than pulled because this module imports the sweep, so the sweep cannot import it back; the
  // boards travel the same way (see tram-boards).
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
const tramMatchCache = new Map<string, { at: number; trip: string | null }>();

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
    // THE SWEEP OUTRANKS THE FEED ON WHICH TRIP A TRAM IS RUNNING.
    //
    // The rewrite above only ever rescued trams whose trip_id is absent from the static feed; a tram
    // carrying a trip that EXISTS was left alone, on the assumption that a vehicle_id → trip_id binding
    // from the operator is authoritative. It frequently isn't. Measured against TramTracker's own
    // stopping pattern for the same tram at the same moment: of 47 trams where the two sources named
    // different trips, 46 had enough pattern to judge — the sweep's trip was supported 22 times, the
    // feed's ZERO, and the remaining 24 fitted both equally. Every one of those 22 was a DIRECTION
    // INVERSION, the feed placing the tram on the return leg (the route 30 case, but it is not route 30's
    // alone — 58, 59, 70, 82, 12, 1, 48 and 109 all did it).
    //
    // The sweep's assignment is the stronger claim: it comes from matching the tram's whole TramTracker
    // stop pattern against the route's variants, then settling the fleet so no two trams hold one trip.
    // The vehicle id itself is still trusted — that is a real shared identifier, and it is what joins the
    // two sources here. It is the feed's TRIP that is not.
    const assigned = assignedTramTrip(tramNo);
    if (assigned?.tripId && assigned.tripId !== trip.tripId) {
      trip.tripId = assigned.tripId;
      // Remember that this entry was wrong about the tram, so the map can decline to trust its position
      // too — see tripWasReplaced.
      noteTripReplaced(tramNo);
    }
  }

  // ONE TRAM PER TRIP, after the rewrites above.
  //
  // The sweep hands each trip to exactly one tram, but that guarantee only covers trams it assigned. A
  // tram it has no assignment for keeps whatever the feed said — which can be a trip the sweep just gave
  // to someone ELSE, so the rewrite creates a duplicate rather than inheriting one. Live: the sweep put
  // 03-72--88-T5-142612299 on tram 123 while tram 220 still carried it from the feed, and 03-3-…837 was
  // held by both 2022 and 219.
  //
  // A trip is run by one vehicle, so one of the pair is certainly wrong. So the other loses the trip
  // rather than sharing it. It keeps its route (trip.routeId is untouched), so it still draws on the
  // right line; it just no longer asserts a specific service.
  //
  // WHICH one loses has two answers, in order.
  //
  // The sweep's claim wins outright where it has one — a whole stop pattern matched and settled
  // fleet-wide, against an unvalidated binding.
  //
  // Failing that (and with TramTracker unavailable that is every collision, which is why this half
  // exists at all: the loop below found an empty owner map and quietly left both trams claiming the
  // trip) the trip's own timetable decides, by asking which tram is nearer to where the run should be
  // now. It is a RANKING, not a placement: the reference is the schedule alone, with no lateness applied
  // — a sync pass cannot await the delay feed — so a late run puts both candidates equally far from it
  // and the comparison survives an error that placing on it would not. Which is just as well, because
  // that error is large: scored against the live feed, a tram sits a median 614m from its own run's
  // undelayed schedule point (p90 1650m). Ranking through it still picked the right tram in 33 of 37
  // synthetic collisions — each one a real tram against another on the same route, with the WRONG one
  // given the fresher fix so that falling back to freshness would have scored zero.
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
    // Trams only, like the rest of this function: the collision it resolves is a tram one, the tiebreak
    // was scored on trams, and the other modes have their own answer to a mislabelled trip
    // (resolveTripId, which re-matches on start_time rather than dropping the claim).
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

/** Of the vehicles claiming one trip, the one closest to where its timetable says the run is now.
 *
 *  Straight-line to the point interpolated between the run's two current stops — the same arithmetic the
 *  schedule ghosts place on (schedulePlan + planPosition), minus the shape, which a comparison between
 *  two candidates hundreds of metres apart does not need. */
function nearestToSchedule(
  tripId: string,
  holders: transit_realtime.IVehiclePosition[],
): transit_realtime.IVehiclePosition {
  return nearestTo(scheduledPoint(tripId, Date.now()), holders);
}

/** Where a trip's timetable puts it at `now`, or null when the schedule has nothing to say — outside the
 *  run's own span, or a trip we hold no timetable for.
 *
 *  Exported so a harness can score the tiebreak against the live feed without re-implementing it. */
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

/** The claimant nearest `target`, or — when the schedule can't place the run, or none of them states a
 *  position — the one seen most recently, which is the better guess at which tram is actually running it.
 *
 *  Exported for the tests: the ranking is the whole decision, and it should be checkable without a
 *  timetable behind it. */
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

// Fill tramMatchCache for absent-trip trams whose entry is missing/stale. Runs the TramTracker calls
// concurrently and is never awaited by the merge, so a slow/down TramTracker can't delay the feed body.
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
