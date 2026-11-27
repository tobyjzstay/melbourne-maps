import { TRAM_STOP_INFO_PATH, TRAM_STOPS_PATH } from "@/app/api/gtfs-data";
import { getPlanCalls, getSweptBoard } from "@/app/api/tram-boards";
import { assignedTramTrip } from "@/app/api/tram-sweep";
import {
  ashxAllRoutes,
  ashxNextPredictionsForStop,
  asWs3Board,
  asWs3RouteStops,
  asWs3RouteSummaries,
  asWs3StopRoutes,
} from "@/app/api/tramtracker/ashx";
import { getRouteIdByNumber, matchVariantByTramRun } from "@/app/api/util";
import {
  TRAMTRACKER_ENABLED,
  TRAMTRACKER_TIMEOUT_MS,
} from "@/app/constants";
import { stationKey, TT_STOP_PREFIX } from "@/app/lib/stop-name";
import { getTimestamp } from "@/app/lib/timestamp";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { RouteId } from "@/generated/route-ids";
import { StationId } from "@/generated/station-ids";
import { TRAIN_STATION_IDS, TRAIN_STATION_ROUTES } from "@/generated/stations";
import { RouteType } from "@/types/gtfs";
import {
  StopInfo,
  TtDirectionStop,
  TtNextPredictedRoute,
  TtPlatformStop,
  TtRouteDestination,
  TtRouteDestinations,
  TtRouteStopDetail,
  TtRouteSummary,
  TtStop,
  TtStopInformation,
  TtStopRoute,
  TtTramRun,
  TtUpdatesSince,
} from "@/types/tramtracker";
import { readFile } from "node:fs/promises";
import zlib from "node:zlib";
import { ashxStopInformation, ashxStopToTtStop } from "./ashx";

// ─── TramTracker (Yarra Trams) client (server-only) ────────────────────────────
// Yarra Trams' own real-time prediction service. Distinct from PTV: it gives tram
// arrival predictions per stop and per physical tram (fleet number), which is the
// default source for tram times (PTV is the fallback). Auth is a device-token flow
// with a fixed application id — no user key. All calls are server-side.
//
// TramTracker uses its own numeric StopNo (the id on the physical stop sign), which
// is neither the GTFS stop_id nor the PTV id, so a coordinate-matched bridge
// (data/tram-stops.json.gz, built offline) maps between them.

const BASE =
  process.env.TRAMTRACKER_URL ??
  "https://ws3.tramtracker.com.au/TramTracker/RestService";
const AID = process.env.TRAMTRACKER_AID ?? "4997245C-6D85-11E1-8E28-84224924019B";
const CID = process.env.TRAMTRACKER_CID ?? "2";
// Device tokens expire server-side well before this, but the per-call retry below
// re-mints on rejection — so this just caps how long we reuse a good token (and keeps
// token minting rare, which avoids upstream rate-limiting).
const TOKEN_TTL_MS = 30 * 60 * 1000;
// How long a FAILED mint stands for the ones that would follow it. Without this every caller in a
// fan-out went to the wire for its own refusal — during the 29 Sep 2026 "Invalid auth id" outage that
// was a token call per stop board, thousands an hour, each one certain to fail. One failure now answers
// the rest until the window passes, so an outage costs a call a minute and recovery is noticed within
// one (the sweep runs twice as often as that, so it loses nothing).
const TOKEN_RETRY_AFTER_MS = 60 * 1000;
// Proxy cache lifetimes (see TT_METHODS): the directory only changes with the timetable, predictions
// change constantly. LIVE_TTL_MS matches the run endpoint's existing 20s cache so a proxied board and
// the app's own calls don't disagree within a poll.
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const LIVE_TTL_MS = 20 * 1000;

type TtEnvelope<T> = {
  errorMessage: string | null;
  hasError: boolean;
  responseObject: T;
};

/** Pinned to globalThis, not module scope. The background poller and the route handlers get SEPARATE
 *  copies of this module under Turbopack (the hazard is written up in app/api/tram-fixes.ts), and a
 *  per-copy token store means each copy mints its own token — and, when TramTracker is refusing us,
 *  earns its own refusal, which is the fan-out the cool-off below exists to prevent. Measured before
 *  pinning: a token call every ~20-40s against a 60s cool-off, and the sweep's skip logged twice. */
const tokenStore = globalThis as typeof globalThis & {
  __ttToken?: {
    cache: { at: number; token: string } | null;
    failure: { at: number; error: Error } | null;
    pending: Promise<string> | null;
  };
};
const tokenState = (tokenStore.__ttToken ??= {
  cache: null,
  failure: null,
  pending: null,
});

/** THE SWITCH, AT THE WIRE. Every TramTracker request in the app goes through this file's two fetches
 *  or ashx.ts's one, so refusing here is what makes TRAMTRACKER_ENABLED mean "no TramTracker calls"
 *  rather than "no sweep".
 *
 *  It THROWS rather than returning empty, because that is the shape every caller already handles: the
 *  sweep catches per tier, `orAshx` falls through to the ashx twin (which refuses the same way), and
 *  getTramTrackerStopBoard catches and returns null. So a disabled source reaches the UI as "no
 *  TramTracker data", which is a state every surface already renders, in microseconds instead of the
 *  23-26s an unreachable host costs. */
function offUnlessEnabled(path: string): void {
  if (!TRAMTRACKER_ENABLED)
    throw new Error(`TramTracker disabled (TRAMTRACKER_ENABLED): ${path}`);
}

async function fetchToken(): Promise<string> {
  offUnlessEnabled("GetDeviceToken");
  const res = await fetch(`${BASE}/GetDeviceToken/?aid=${AID}&devInfo=server`, {
    cache: "no-store",
    signal: AbortSignal.timeout(TRAMTRACKER_TIMEOUT_MS),
  });
  console.info(getTimestamp(), "GET", res.status, `${BASE}/GetDeviceToken`);
  if (!res.ok) throw new Error(`TramTracker GetDeviceToken ${res.status}`);
  const data = (await res.json()) as TtEnvelope<{ DeviceToken: string }[]>;
  if (data.hasError)
    throw new Error(`TramTracker GetDeviceToken: ${data.errorMessage}`);
  const token = data.responseObject?.[0]?.DeviceToken;
  if (!token) throw new Error("TramTracker: no device token returned");
  tokenState.cache = { token, at: Date.now() };
  return token;
}

async function getToken(force = false): Promise<string> {
  if (
    !force &&
    tokenState.cache &&
    Date.now() - tokenState.cache.at < TOKEN_TTL_MS
  )
    return tokenState.cache.token;
  // Replay a recent refusal rather than earning a fresh one. Applies to forced re-mints too: a token
  // rejected mid-call during an outage must not put every caller back on the wire.
  if (
    tokenState.failure &&
    Date.now() - tokenState.failure.at < TOKEN_RETRY_AFTER_MS
  )
    throw tokenState.failure.error;
  // Coalesce concurrent refreshes so a burst of calls mints one token, not many.
  tokenState.pending ??= fetchToken()
    .then((token) => {
      tokenState.failure = null;
      return token;
    })
    .catch((error: unknown) => {
      tokenState.failure = {
        at: Date.now(),
        error: error instanceof Error ? error : new Error(String(error)),
      };
      throw error;
    })
    .finally(() => (tokenState.pending = null));
  return tokenState.pending;
}

/** Cheap "will TramTracker take our calls at all?" check, for callers about to fan out.
 *
 *  Auth is settled before the service even dispatches the method — when ws3 stopped accepting our
 *  application id (29 Sep 2026) EVERY method, and an unknown path too, answered "Invalid auth id" —
 *  so holding a device token is the whole health check. It costs nothing while a token is valid
 *  (TOKEN_TTL_MS) and at most one call a minute when it isn't (TOKEN_RETRY_AFTER_MS), against the ~380
 *  the tram sweep would otherwise send to the wire to be refused one at a time.
 *
 *  Returns the reason rather than throwing: "TramTracker isn't answering" is a state a caller decides
 *  what to do about, not an error in the caller. */
export async function tramTrackerReachable(): Promise<
  { ok: true } | { ok: false; reason: string }
> {
  try {
    await getToken();
    return { ok: true };
  } catch (error) {
    // ws3 will not have us — but the boards can still come from the web controllers (see orAshx), and
    // a caller about to fan out wants to know whether it will get DATA, not which service will give it.
    // One cheap call answers that; it costs a request a sweep while ws3 is down and nothing when it is
    // up, since the token check above passes first.
    try {
      await ashxAllRoutes();
      return { ok: true };
    } catch (ashxError) {
      return {
        ok: false,
        reason: `${error instanceof Error ? error.message : String(error)}; web controllers too: ${
          ashxError instanceof Error ? ashxError.message : String(ashxError)
        }`,
      };
    }
  }
}

// GET a RestService path (without the leading /), returning responseObject. The
// device token expires server-side, so on a token-rejection error ("No or device
// token provided") we re-mint once and retry — otherwise the call would fall back to
// PTV even though TramTracker is available.
async function ttGet<T>(path: string): Promise<T> {
  offUnlessEnabled(path);
  const call = async (token: string) => {
    const url = `${BASE}/${path}/?aid=${AID}&cid=${CID}&tkn=${token}`;
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(TRAMTRACKER_TIMEOUT_MS),
    });
    // Log without the token query so calls are visible (like the PTV client) but the
    // device token isn't written to logs.
    console.info(getTimestamp(), "GET", res.status, `${BASE}/${path}`);
    if (!res.ok) throw new Error(`TramTracker ${path} ${res.status}`);
    return (await res.json()) as TtEnvelope<T>;
  };
  let data = await call(await getToken());
  if (data.hasError && /token/i.test(data.errorMessage ?? "")) {
    console.info(
      getTimestamp(),
      "TramTracker token rejected, re-minting:",
      data.errorMessage,
    );
    data = await call(await getToken(true));
  }
  if (data.hasError)
    throw new Error(`TramTracker ${path}: ${data.errorMessage}`);
  return data.responseObject;
}

// TramTracker times are .NET JSON dates: "/Date(1785625956000+1000)/". The epoch
// milliseconds prefix is absolute UTC, so the trailing offset can be ignored.
export function parseDotNetDate(
  value: string | null | undefined,
): string | null {
  if (!value) return null;
  const m = /\/Date\((\d+)/.exec(value);
  return m ? new Date(Number(m[1])).toISOString() : null;
}

/** How far ahead a per-tram run may START and still be the run the tram is on now. Beyond this the
 *  endpoint is describing a later shift — see the check in getTramTrackerRun. */
const RUN_HORIZON_MS = 90 * 60_000;
/** How far in the past a per-tram run may END and still be the run the tram is on now. A tram running
 *  late is minutes behind its own predictions; a run finished a quarter of an hour ago is a different
 *  journey. */
const RUN_STALE_MS = 15 * 60_000;

/** Whether a per-tram run's own times say it ISN'T the journey the tram is on now.
 *
 *  TramTracker answers `GetNextPredictedArrivalTimeAtStopsForTramNo` for a tram that is nowhere near
 *  service, and the run it returns is then either its NEXT shift or its LAST one:
 *
 *   · tram 6030 at 09:06 — a route 11 run to West Preston whose first stop was 534 minutes away. The
 *     panel drew those 18:00 times as live green estimates on a tram sitting in a depot.
 *   · tram 6022 at 15:06 — 35 stops running 13:57 to 14:42, an hour done, overlaid on a tram that was
 *     still going, showing nothing ahead of it.
 *   · trams 6080, 6046, 6015 and 6042 at 20:29 — runs that ended at 13:56, 13:42, 19:01 and 17:28, held
 *     open by the sweep's roster pass and drawn on the map frozen at a stop they had left hours before.
 *
 *  Both thresholds are loose on purpose: TramTracker predicts about 40 minutes ahead at most (see
 *  sameDayAs), a tram waiting at a layover legitimately has its departure some way off, and a stop a few
 *  minutes behind is a tram running late through it rather than a finished run.
 *
 *  An EMPTY run is NOT stale — it carries no times to judge. That is a live answer of its own (every City
 *  Circle tram is one: TramTracker states `RouteNo` 35 and never describes the run), so what an answer
 *  with no run means is the caller's decision, not this function's.
 *
 *  Exported because the sweep's own plan capture has to apply the SAME rule. It didn't, and that is
 *  exactly how those four trams got published: the panel's per-tram path rejected their runs while the
 *  sweep accepted them, so the two surfaces disagreed about whether the tram was running at all. */
export function runIsStale(etas: number[], now: number): boolean {
  if (etas.length === 0) return false;
  return (
    Math.min(...etas) - now > RUN_HORIZON_MS ||
    now - Math.max(...etas) > RUN_STALE_MS
  );
}

/** Drag a prediction back onto the day it must belong to.
 *
 *  AFTER MIDNIGHT, GetNextPredictedArrivalTimeAtStopsForTramNo returns its times a full day ahead. Same
 *  tram, same stop, same instant, the two endpoints disagree by exactly 24h: the run said
 *  /Date(1788358662000+1000)/ (02 Sep 14:17Z) while the stop board said /Date(1788272287449+1000)/
 *  (01 Sep 14:18Z). The run's value carries whole seconds and the board's real milliseconds, so the run
 *  endpoint is composing a date from a time-of-day and choosing tomorrow once the clock passes midnight.
 *
 *  Left alone it doesn't look wrong, it looks EMPTY: the timeline treats a run starting tomorrow as not
 *  yet departed and clears every estimate, so a tram running in to the depot after midnight shows its
 *  scheduled times and no TramTracker ones at all. Reported on trams 2009, 2020 and 6053.
 *
 *  Safe to correct because no legitimate value is anywhere near: TramTracker predicts about 40 minutes
 *  ahead at most, so anything half a day out is this defect and nothing else. Whole days only, so a
 *  correct timestamp is never touched. */
export function sameDayAs(iso: string | null, now: number): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const DAY = 86_400_000;
  const days = Math.round((ms - now) / DAY);
  return days === 0 ? iso : new Date(ms - days * DAY).toISOString();
}

// ─── Stop ↔ StopNo bridge ───────────────────────────────────────────────────────
type TramStopBridge = {
  // GTFS stop_id → TramTracker StopNo(s). Usually one, but a single-platform stop can
  // have several TramTracker StopNos (a 2:1 mapping) — all are queried and merged.
  byGtfs: Record<string, number[]>;
  byStopNo: Record<string, string>; // TramTracker StopNo → GTFS stop_id
};
let bridgeCache: TramStopBridge | undefined;

// The StopNo ↔ GTFS mapping is authoritative from the hand-edited TRAM_STOP_MAP.
async function loadBridge(): Promise<TramStopBridge> {
  if (bridgeCache !== undefined) return bridgeCache;

  // Build both lookup directions from the mapping file. byGtfs collects every StopNo
  // that maps to a GTFS stop (so 2:1 mappings resolve to all their StopNos).
  const byStopNo: Record<string, string> = {};
  const byGtfs: Record<string, number[]> = {};
  for (const [key, gtfsStopId] of Object.entries(TRAM_STOP_MAP)) {
    if (gtfsStopId == null) continue;
    const stopNo = Number(key);
    byStopNo[String(stopNo)] = gtfsStopId;
    (byGtfs[gtfsStopId] ??= []).push(stopNo);
  }

  bridgeCache = { byGtfs, byStopNo };
  return bridgeCache;
}

// ─── High-level API used by the routes ─────────────────────────────────────────

// The TramTracker StopNo(s) mapped to a GTFS stop_id (may be >1 for a 2:1 mapping;
// empty when unmapped). Used by the debug panel to surface the bridge.
export async function getTramTrackerStopNos(
  gtfsStopId: string,
): Promise<number[]> {
  // A `tt:` stop carries its StopNo in its id — there is no bridge entry to find it by, which is the
  // whole reason the ingest minted the id (see TT_STOP_PREFIX).
  if (gtfsStopId.startsWith(TT_STOP_PREFIX))
    return [Number(gtfsStopId.slice(TT_STOP_PREFIX.length))];
  const bridge = await loadBridge();
  return bridge.byGtfs[gtfsStopId] ?? [];
}

/** TramTracker's own stop directory: every StopNo it listed, at its own coordinates. TramTracker's data
 *  and nothing of ours — the pairing with a GTFS stop lives in TRAM_STOP_MAP, which is where a caller
 *  should ask for it. This exists because the bridge is ids alone and carries no coordinates.
 *  Cached for the process; it is a build artefact and does not change under us. */
export type TramTrackerDirectoryStop = {
  connections: { buses: boolean; trains: boolean; trams: boolean };
  description: string;
  isCityStop: boolean;
  isPlatformStop: boolean;
  lat: number;
  lon: number;
  name: string;
  // Which routes call here, in TramTracker's own terms: `up` is its direction flag, `sequence` the
  // stop's position along that route.
  routes: { routeNo: string; sequence: number; up: boolean }[];
  stopLength: number;
  stopNo: number;
  suburb: string;
};

let directoryCache: TramTrackerDirectoryStop[] | undefined;

export async function getTramTrackerStopDirectory(): Promise<
  TramTrackerDirectoryStop[]
> {
  if (directoryCache) return directoryCache;
  try {
    const buf = await readFile(TRAM_STOPS_PATH);
    const blob = JSON.parse(zlib.gunzipSync(buf).toString()) as {
      stops?: TramTrackerDirectoryStop[];
    };
    directoryCache = blob.stops ?? [];
  } catch {
    // No blob yet (a checkout that has not run `pnpm generate:tram-stops`) — an empty overlay is the
    // right answer, not a 500.
    directoryCache = [];
  }
  return directoryCache;
}

/** The GTFS stop_id a TramTracker StopNo maps to, for callers working in StopNos (the sweep). Everything
 *  downstream of TramTracker matches on GTFS ids, so a StopNo has to cross this bridge first. */
export async function gtfsStopIdsForStopNos(
  stopNos: number[],
): Promise<(string | undefined)[]> {
  const bridge = await loadBridge();
  return stopNos.map((stopNo) => bridge.byStopNo[String(stopNo)]);
}

export type TtStopPrediction = {
  airConditioned: boolean;
  destination: string;
  isLowFloor: boolean;
  predicted: string | null; // ISO UTC
  routeNo: string;
  /** The GTFS trip behind the prediction, when it came from a plan call (see PlanCall.tripId). Null for a
   *  row read off TramTracker's own board, which names no trip. */
  tripId: string | null;
  vehicleNo: number;
};

// Predicted next trams for a single TramTracker StopNo.
async function fetchStopPredictions(
  stopNo: number,
): Promise<TtStopPrediction[]> {
  // Three sources, cheapest first.
  //
  // 1. The board the SWEEP read this cycle. Identical call, already made — and the only source that
  //    carries the scheduled rows with no tram assigned yet (VehicleNo 0/-1).
  // 2. The fleet's own PLANS, inverted by stop. Each tracked tram knows its whole remaining run, so a
  //    stop can be answered from "who is coming here" without that stop ever being polled. This reaches
  //    91% of the network against the sweep's 23%, and it is not capped at 3 rows per route the way a
  //    board is — on the shared city corridors, where a board returns one row, the plans return every
  //    tram heading that way.
  // 3. Only if neither has anything: ask TramTracker for the board.
  //
  // 1 and 2 are MERGED rather than either/or, keyed by tram: the board wins on a tram both describe (it
  // is that stop's own reading), the plans add the trams it left out.
  const swept = getSweptBoard(stopNo);
  const rows =
    swept ??
    (getPlanCalls(stopNo).length > 0
      ? []
      : ((await ttGetNextPredictedRoutesCollection(
          stopNo,
        )) as unknown as Record<string, unknown>[]));
  const fromBoard = (rows ?? []).map((x) => ({
    // HeadBoardRouteNo is the displayed number and carries the variant suffix
    // ("67a" for a short-working); RouteNo is the bare base ("67"). Prefer the former.
    routeNo: String(x.HeadBoardRouteNo ?? x.RouteNo ?? ""),
    destination: String(x.Destination ?? ""),
    predicted: parseDotNetDate(x.PredictedArrivalDateTime as string),
    vehicleNo: Number(x.VehicleNo ?? 0),
    tripId: null, // TramTracker's own board names no trip
    isLowFloor: Boolean(x.IsLowFloorTram),
    airConditioned: Boolean(x.AirConditioned),
  }));
  // The board is authoritative for a tram it lists; the plans fill in the rest.
  const listed = new Set(fromBoard.map((row) => row.vehicleNo).filter(Boolean));
  const fromPlans = getPlanCalls(stopNo)
    .filter((call) => !listed.has(call.vehicleNo))
    .map((call) => ({
      routeNo: call.routeNo,
      destination: call.destination,
      predicted: call.predicted,
      vehicleNo: call.vehicleNo,
      tripId: call.tripId,
      isLowFloor: call.isLowFloor,
      airConditioned: call.airConditioned,
    }));
  return [...fromBoard, ...fromPlans].sort((a, b) =>
    (a.predicted ?? "").localeCompare(b.predicted ?? ""),
  );
}

// Merge predictions from several StopNos of the same physical stop, dropping the
// duplicates the two StopNos share (same tram/route/arrival), sorted by time.
/** Dedupe a stop's predictions across its StopNos (a stop can map to several) and sort by time. Exported
 *  so a replayed board is reduced identically — see archivedStopBoardAt. */
export function mergePredictions(
  lists: TtStopPrediction[][],
): TtStopPrediction[] {
  const seen = new Map<string, TtStopPrediction>();
  for (const p of lists.flat()) {
    const key = p.vehicleNo
      ? `v:${p.vehicleNo}:${p.routeNo}`
      : `t:${p.routeNo}:${p.predicted}`;
    if (!seen.has(key)) seen.set(key, p);
  }
  return [...seen.values()].sort((a, b) =>
    (a.predicted ?? "").localeCompare(b.predicted ?? ""),
  );
}

// Predicted next trams at a GTFS stop. A single-platform stop can carry several
// TramTracker StopNos (2:1) — query them all and merge. Returns null when the stop
// has no TramTracker mapping or the service is unavailable → the caller falls back to PTV.
/** The board for a TramTracker StopNo, for a stop the bridge has no GTFS id for. Same merge as the
 *  GTFS-keyed form below; it just skips the bridge, because there is nothing to cross. */
export async function getTramTrackerStopBoardByNo(
  stopNo: number,
): Promise<TtStopPrediction[] | null> {
  try {
    return mergePredictions([await fetchStopPredictions(stopNo)]);
  } catch (error) {
    console.error(
      getTimestamp(),
      "TramTracker stop board failed for",
      stopNo,
      error,
    );
    return null;
  }
}

export async function getTramTrackerStopBoard(
  gtfsStopId: string,
): Promise<TtStopPrediction[] | null> {
  const bridge = await loadBridge();
  const stopNos = bridge.byGtfs[gtfsStopId];
  if (!stopNos || stopNos.length === 0) return null;
  try {
    const lists = await Promise.all(stopNos.map(fetchStopPredictions));
    return mergePredictions(lists);
  } catch (error) {
    console.error(
      getTimestamp(),
      "TramTracker stop board failed for",
      gtfsStopId,
      error,
    );
    return null;
  }
}

export type TramTrackerRun = {
  airConditioned: boolean | null;
  // Where the tram is actually headed, as its headboard states it ("West Maribyrnong") — from the same
  // stop-board row as the flags above. The run endpoint itself carries no destination, and a tram located
  // through TramTracker has no GTFS trip to take a headsign from, so this is the only thing that can
  // title the panel for one. Null when the board lookup missed.
  destination: string | null;
  // Live service-alert flags for this run, from TramTracker: a disruption and/or a special-event notice.
  // Disruption ranks higher when both are set (see the info panel's alert dot).
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  // Live attributes of THIS physical tram — low-floor (wheelchair accessible) + air-conditioned. The run
  // endpoint doesn't carry them, so they're read from the stop board (GetNextPredictedRoutesCollection,
  // which does) at the tram's first upcoming stop, matched by VehicleNo. null when unavailable → the
  // caller falls back to the static fleet-class data. This is the authoritative per-vehicle source.
  lowFloor: boolean | null;
  // The shape of the variant `matchedTripId` was drawn from — what the map draws for this tram.
  matchedShapeId?: string | null;
  // The tram's scheduled variant, matched from its live stop sequence when its GTFS trip is absent (see
  // matchVariantByTramRun): a representative trip of that variant, so the panel/map can recover the route
  // shape, stop timeline and variant. Null when there's no confident match.
  matchedTripId?: string | null;
  // Raw upstream JSON for the debug panel: the run response + the matched stop-board row (the source of
  // lowFloor/airConditioned). null when the run itself is unavailable.
  raw: { board: unknown; run: unknown } | null;
  // The route + direction of the tram's CURRENT journey, so the panel can tell whether the
  // predictions still belong to the selected trip. TramTracker's Up maps exactly to GTFS
  // direction_id (Up=false ↔ 0, Up=true ↔ 1); routeNo is the bare route (no variant suffix).
  routeNo: string;
  // The special-event notice text (TramTracker SpecialEventMessage), when present.
  specialEventMessage: string | null;
  // Predicted arrival (ISO UTC) at each upcoming GTFS stop (keyed via the bridge).
  stops: { estimated: string; stopId: string }[];
  // The route-variant suffix from the tram's headboard route number (e.g. "3a" → "a",
  // "86" → ""), so the panel can label the icon with the actual running variant.
  suffix: string;
  /** Null when TramTracker stated no direction — NOT the same as "down". See the derivation. */
  up: boolean | null;
};

// The selected tram's run from TramTracker (its fleet number = GTFS-RT vehicle.id).
// Null when unavailable.
export async function getTramTrackerRun(
  tramNo: string,
  // The vehicle's GTFS route_id (authoritative), used to match the tram's live stops to its scheduled
  // variant. Optional — matching is skipped when absent.
  routeId?: string | null,
  // What the stop-board sweep last saw this tram displaying ("6a"). Passed in rather than imported, so
  // this module stays free of a dependency on the sweep (which imports it). See the headboard chain below.
  sweptHeadBoard?: string | null,
): Promise<TramTrackerRun | null> {
  const bridge = await loadBridge();
  if (!bridge) return null;
  try {
    const obj = await ttGet<{
      HasDisruption?: boolean;
      HasSpecialEvent?: boolean;
      HeadBoardRouteNo?: string;
      NextPredictedStopsDetails?: {
        PredictedArrivalDateTime: string;
        StopNo: number;
      }[];
      RouteNo?: string;
      SpecialEventMessage?: string;
      Up?: boolean;
    }>(
      `GetNextPredictedArrivalTimeAtStopsForTramNo/${encodeURIComponent(tramNo)}`,
    );
    const stops: { estimated: string; stopId: string }[] = [];
    const now = Date.now();
    for (const d of obj?.NextPredictedStopsDetails ?? []) {
      const stopId = bridge.byStopNo[String(d.StopNo)];
      const estimated = sameDayAs(
        parseDotNetDate(d.PredictedArrivalDateTime),
        now,
      );
      if (stopId && estimated) stops.push({ stopId, estimated });
    }
    // Not the run the tram is on now — a later shift, or one it has already finished. Treated as no run
    // at all rather than trimmed, because the headboard and direction on the response describe that other
    // run too; keeping them would title the panel with a service the tram is not running. The caller then
    // falls back exactly as it does for any tram TramTracker can't describe. See runIsStale.
    if (
      runIsStale(
        stops.map((stop) => Date.parse(stop.estimated)),
        now,
      )
    )
      return null;
    // NULL when TramTracker did not state a direction, which is not the same as "down". Coercing the
    // two together is what let a tram running direction 1 be judged against direction 0 — see the
    // `onSelectedTrip` test in the info panel, and tram 2075.
    const up = obj?.Up == null ? null : obj.Up === true;

    // Live low-floor / air-con for this physical tram. The run endpoint omits them, but the stop board
    // (GetNextPredictedRoutesCollection) carries them per prediction — so query the tram's FIRST upcoming
    // stop and pick the row whose VehicleNo is this tram. Best-effort: any failure (no upcoming stop, tram
    // not listed, upstream error) leaves them null so the caller falls back to the static fleet data.
    //
    // STARTED here but awaited below, so it overlaps the variant match. This second call can't be made
    // parallel with the run call itself — it's addressed by the tram's first upcoming stop, which only
    // exists once the run has come back — but the match that follows needs nothing from it, and used to
    // sit behind it for no reason. Now the network wait and the DB pass happen together.
    const firstStopNo = obj?.NextPredictedStopsDetails?.[0]?.StopNo;
    const boardPending =
      firstStopNo == null
        ? null
        : ttGet<Record<string, unknown>[]>(
            `GetNextPredictedRoutesCollection/${firstStopNo}/0/false`,
          ).catch((error) => {
            console.error(
              getTimestamp(),
              "TramTracker board lookup failed for tram",
              tramNo,
              error,
            );
            return null;
          });

    // Recover the scheduled variant + the specific trip from the tram's live stops (with predicted times,
    // so the right run of the day is chosen) — for a trip absent from the static feed. Synchronous (SQLite),
    // and its first call of the day builds the tram variant index — which is the wait `boardPending` is
    // covering.
    // Prefer the fleet-wide assignment: the sweep resolves trips across every running tram at once, so a
    // trip can't be handed to two of them. Matching here in isolation is what allowed that — 16 trips
    // were each claimed by two trams. Falls back to a solo match when the sweep hasn't placed this tram
    // (it isn't running, or the sweep hasn't reached it yet).
    const assigned = assignedTramTrip(String(tramNo));
    // The variant match needs a concrete direction; with none stated it takes the default rather than
    // refusing, since the stop list still carries most of the evidence.
    const match =
      assigned ?? matchVariantByTramRun(routeId, up ?? false, stops);

    let lowFloor: boolean | null = null;
    let airConditioned: boolean | null = null;
    let destination: string | null = null;
    let rawBoard: unknown = null;
    const boardRows = boardPending ? await boardPending : null;
    const row = (boardRows ?? []).find(
      (r) => Number(r.VehicleNo) === Number(tramNo),
    );
    if (row) {
      lowFloor = Boolean(row.IsLowFloorTram);
      airConditioned = Boolean(row.AirConditioned);
      destination = String(row.Destination ?? "").trim() || null;
      rawBoard = row;
    }

    // The route + variant the tram is RUNNING, from the headboard it displays ("72a" → route 72, variant
    // "a"). Prefer a BOARD's headboard over the run object's: the two disagree on a tram mid-service
    // change — one observed run reported RouteNo 72 with headboard 73, while its own board row said
    // 72 / 72a — and the board's comes from the same row as the destination, so it's at least
    // self-consistent.
    //
    // Two board sources, freshest first: the row just fetched at this tram's next stop, then the sweep's
    // last sighting of it. The sweep matters because that single lookup misses often — the board can come
    // back empty, or not list the tram — and the fallback it used to drop to is the least reliable value
    // of the three. Live sampling put all four of forty headboard disagreements on the run object: it
    // called three 6a trams "69" and one "1". See sweptTramHeadboard.
    //
    // ...but only while there is a run to correct. `sightedHeadboards` is kept indefinitely (see
    // sweptTramHeadboard), so for a tram TramTracker has stopped describing altogether — no stops AND no
    // board row — this fallback stops being a correction and becomes the whole answer: tram 6003 was
    // last on a board at 08:03 and still reported "route 11 to West Preston" at 10:10, with nothing
    // current behind it. The run-horizon guards above don't catch that, because both are written against
    // a run that HAS stops; an empty one passes straight through them.
    //
    // The run object's own fields stay in the chain for that case. They are this call's answer, however
    // unreliable — `RouteNo` 35 with an empty run is a City Circle tram TramTracker is placing on route
    // 35 right now (it never describes their runs at all), which is current information. A remembered
    // sighting is not.
    const describesNow = stops.length > 0 || !!row;
    const headBoard =
      String(row?.HeadBoardRouteNo ?? "") ||
      (describesNow ? String(sweptHeadBoard ?? "") : "") ||
      String(obj?.HeadBoardRouteNo ?? "");
    const suffix = headBoard.replace(/^\d+/, "");
    const routeNo =
      headBoard.replace(/\D.*$/, "") ||
      String(obj?.RouteNo ?? "").replace(/\D.*$/, "");
    return {
      stops,
      suffix,
      routeNo,
      up,
      matchedTripId: match?.tripId ?? null,
      matchedShapeId: match?.shapeId ?? null,
      lowFloor,
      airConditioned,
      destination,
      hasDisruption: Boolean(obj?.HasDisruption),
      hasSpecialEvent: Boolean(obj?.HasSpecialEvent),
      specialEventMessage: obj?.SpecialEventMessage?.trim() || null,
      raw: { run: obj, board: rawBoard },
    };
  } catch (error) {
    console.error(
      getTimestamp(),
      "TramTracker run failed for tram",
      tramNo,
      error,
    );
    return null;
  }
}

// ─── Low-level directory calls (used by the offline bridge builder) ─────────────
export type TtRouteStop = {
  lat: number;
  lon: number;
  name: string;
  stopNo: number;
};

export async function getTramTrackerRouteStops(
  routeNo: string,
  up: boolean,
): Promise<TtRouteStop[]> {
  const rows = await ttGet<Record<string, unknown>[]>(
    `GetListOfStopsByRouteNoAndDirection/${routeNo}/${up}`,
  );
  return (rows ?? [])
    .map((x) => ({
      stopNo: Number(x.StopNo ?? 0),
      lat: Number(x.Latitude ?? 0),
      lon: Number(x.Longitude ?? 0),
      name: String(x.Name ?? ""),
    }))
    .filter(
      (s) => s.stopNo > 0 && Number.isFinite(s.lat) && Number.isFinite(s.lon),
    );
}

/** GetStopInformation's row → TtStop. This service answers every field the type has, which is why
 *  everything else about a tram stop in this app ultimately came from here.
 *
 *  0 and "" are dropped rather than carried: ws3 says `StopLength: 0` for a stop it has no length for,
 *  and a length of zero metres is not a fact about a tram stop. Absent reads as "not known", which is
 *  what it is. See TtStop. */
export function ws3StopToTtStop(
  raw: TtStopInformation,
  stopNo: number,
): TtStop {
  return {
    source: "ws3",
    stopNo,
    name: String(raw.StopName ?? ""),
    flagStopNo: String(raw.FlagStopNo ?? "") || undefined,
    cityDirection: String(raw.CityDirection ?? "") || undefined,
    cityStop: Boolean(raw.IsCityStop),
    easyAccess: Boolean(raw.IsEasyAccess),
    freeZone: Boolean(raw.IsInFreeZone),
    platformStop: Boolean(raw.IsPlatformStop),
    shelter: Boolean(raw.IsShelter),
    ytShelter: Boolean(raw.IsYTShelter),
    stopLength: Number(raw.StopLength) || undefined,
    zones: String(raw.Zones ?? "") || undefined,
    lat: Number(raw.Latitude) || undefined,
    lon: Number(raw.Longitude) || undefined,
    connectingTrams: raw.ConnectingTrams || null,
    connectingTrains: raw.ConnectingTrains || null,
    connectingBuses: raw.ConnectingBus || null,
  };
}

// Full stop detail for one TramTracker StopNo. null when the stop doesn't exist (a
// permanent condition — skip it); transient errors propagate so the caller can retry.
export async function getTramTrackerStopInformation(
  stopNo: number,
): Promise<TtStop | null> {
  let rows: TtStopInformation[];
  try {
    rows = await ttGet<TtStopInformation[]>(`GetStopInformation/${stopNo}`);
  } catch (error) {
    if (/does not exist/i.test((error as Error).message)) return null;
    // The web controllers answer the same question with a fifth of the fields and no token (see
    // orAshx). Worth taking: a stop the offline blob doesn't cover — the debug overlay's case — would
    // otherwise show nothing at all while ws3 is down, where this gives it a name, a flag number and a
    // direction. The facilities stay ABSENT rather than false; see TtStop.
    try {
      return ashxStopToTtStop(await ashxStopInformation(stopNo), stopNo);
    } catch {
      throw error; // report ws3's failure, not the fallback's
    }
  }
  const row = rows?.[0];
  return row ? ws3StopToTtStop(row, stopNo) : null;
}

// ─── Stop detail lookup (from the offline stop-info blob) ───────────────────────
let stopInfoCache: Record<string, TtStop> | undefined;
async function loadStopInfo(): Promise<Record<string, TtStop>> {
  if (stopInfoCache !== undefined) return stopInfoCache;
  try {
    const buf = await readFile(TRAM_STOP_INFO_PATH);
    const blob = JSON.parse(zlib.gunzipSync(buf).toString()) as Record<
      string,
      TtStop
    >;
    // The blob is built by asking ws3 directly (scripts/build-tram-stop-info.ts), so every record in it
    // is ws3's — stamped on load because the file predates the field, and regenerating it needs a
    // service that is currently refusing us. See TtStop.source.
    for (const record of Object.values(blob)) record.source ??= "ws3";
    stopInfoCache = blob;
  } catch {
    stopInfoCache = {}; // blob not built — connections simply come back empty
  }
  return stopInfoCache;
}

// Lowercased station name → the key the generated app/lib/stations.ts actually uses.
const STATION_BY_NAME = new Map(
  Object.keys(TRAIN_STATION_ROUTES).map((name) => [name.toLowerCase(), name]),
);

// Assemble the StopInfo (@/types/tramtracker) for a GTFS stop, merged across its StopNo(s):
// physical-stop attributes are OR'd/maxed/unioned across a 2:1 mapping's two platforms, and
// connecting tram/bus route numbers + train station names are resolved to GTFS route_ids
// (trains via the hand-editable TRAIN_STATION_ROUTES), and the stations themselves to their GTFS
// parent-station ids (TRAIN_STATION_IDS). null when the stop isn't mapped.
export async function getTramTrackerStopInfo(
  gtfsStopId: string,
): Promise<StopInfo | null> {
  const bridge = await loadBridge();
  return stopInfoForStopNos(bridge.byGtfs[gtfsStopId] ?? []);
}

/** The same detail for a stop identified by its TramTracker StopNo — a stop the bridge has no GTFS id
 *  for. Everything below answers to the StopNo, so there is nothing the GTFS-keyed form can show that
 *  this cannot. */
export async function getTramTrackerStopInfoByNo(
  stopNo: number,
): Promise<StopInfo | null> {
  return stopInfoForStopNos([stopNo]);
}

/** TramTracker's record for a GTFS stop, merged across the StopNo(s) behind it — one TtStop for what
 *  may be two platform records. Physical attributes are OR'd (true at either platform is true of the
 *  stop), the length is the larger, and the zones and connection lists are unioned; the name, flag
 *  number and coordinate are taken from the first StopNo, which is the representative one.
 *
 *  ABSENT STAYS ABSENT. A field no source answered is left off rather than defaulted, so a stop whose
 *  detail came from the .ashx fallback reports no opinion on accessibility instead of denying it.
 *  `source` is "ws3" unless every contributing record came from .ashx.
 *
 *  Null when the stop has no TramTracker record at all — which is every train and bus stop. */
export async function ttStopForGtfsStopId(
  gtfsStopId: string,
): Promise<TtStop | null> {
  // A `tt:` stop IS a TramTracker stop — the ingest minted its id from the StopNo precisely because no
  // GTFS stop stands behind it, so there is no bridge entry to look it up by. Read the StopNo back out.
  if (gtfsStopId.startsWith(TT_STOP_PREFIX))
    return mergedTtStop([Number(gtfsStopId.slice(TT_STOP_PREFIX.length))]);
  const bridge = await loadBridge();
  return mergedTtStop(bridge.byGtfs[gtfsStopId] ?? []);
}

async function mergedTtStop(stopNos: number[]): Promise<TtStop | null> {
  if (stopNos.length === 0) return null;
  const info = await loadStopInfo();
  let merged: TtStop | null = null;
  const union = (
    a: string | null | undefined,
    b: string | null | undefined,
  ) => {
    const parts = new Set(
      [...(a ?? "").split(","), ...(b ?? "").split(",")]
        .map((part) => part.trim())
        .filter(Boolean),
    );
    return parts.size ? [...parts].join(",") : undefined;
  };
  const or = (a: boolean | undefined, b: boolean | undefined) =>
    a === undefined && b === undefined ? undefined : Boolean(a) || Boolean(b);

  for (const stopNo of stopNos) {
    // The blob only covers StopNos the bridge knows, because that is the list it was built from — so a
    // stop it has no id for (the debug overlay's case) falls through to the service itself.
    const one =
      info[String(stopNo)] ?? (await getTramTrackerStopInformation(stopNo));
    if (!one) continue;
    if (!merged) {
      merged = { ...one, stopNo };
      continue;
    }
    merged = {
      ...merged,
      source: merged.source === "ws3" || one.source === "ws3" ? "ws3" : "ashx",
      name: merged.name || one.name,
      flagStopNo: merged.flagStopNo ?? one.flagStopNo,
      cityDirection: merged.cityDirection ?? one.cityDirection,
      description: merged.description ?? one.description,
      suburb: merged.suburb ?? one.suburb,
      cityStop: or(merged.cityStop, one.cityStop),
      easyAccess: or(merged.easyAccess, one.easyAccess),
      freeZone: or(merged.freeZone, one.freeZone),
      platformStop: or(merged.platformStop, one.platformStop),
      shelter: or(merged.shelter, one.shelter),
      ytShelter: or(merged.ytShelter, one.ytShelter),
      stopLength:
        merged.stopLength == null && one.stopLength == null
          ? undefined
          : Math.max(merged.stopLength ?? 0, one.stopLength ?? 0),
      zones: union(merged.zones, one.zones),
      connectingTrams:
        union(merged.connectingTrams, one.connectingTrams) ?? null,
      connectingTrains:
        union(merged.connectingTrains, one.connectingTrains) ?? null,
      connectingBuses:
        union(merged.connectingBuses, one.connectingBuses) ?? null,
    };
  }
  return merged;
}

/** TramTracker's connection lists, resolved to things the app can link to: tram and bus NUMBERS to GTFS
 *  route_ids, station NAMES to their station ids and the lines that call there — all in one list,
 *  because that is how the grid draws them.
 *
 *  A number with no GTFS route behind it is DROPPED: TramTracker names services this feed has no route
 *  for (bus numbers from before the network reviews renumbered them), and a badge that opens nothing,
 *  for a route that may no longer run, is not worth the cell.
 *
 *  Unordered — orderIcons sorts the grid, so sorting here would only be undone. Null for a stop
 *  TramTracker has no record of, which is every non-tram stop.
 *
 *  Station names are matched case-insensitively: TramTracker writes the same station both ways
 *  ("Flagstaff Station" / "Flagstaff station") and only one spelling would hit. */
export function resolveConnections(
  stop: TtStop | null,
): (RouteId | StationId)[] | null {
  if (!stop) return null;
  const split = (csv: string | null | undefined) => {
    const out = new Set<string>();
    for (const part of (csv ?? "").split(",")) {
      const trimmed = part.trim();
      if (trimmed) out.add(trimmed);
    }
    return out;
  };
  const out: (RouteId | StationId)[] = [];
  const seen = new Set<string>();
  const add = (id: RouteId | StationId | undefined) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };

  const byTram = getRouteIdByNumber(RouteType.Tram);
  const byBus = getRouteIdByNumber(RouteType.Bus);
  for (const number of split(stop.connectingTrams))
    add(byTram.get(number) as RouteId | undefined);
  for (const number of split(stop.connectingBuses))
    add(byBus.get(number) as RouteId | undefined);

  // Trains arrive as station NAMES and resolve to two things at once: the interchange itself, and the
  // lines that call there.
  for (const part of split(stop.connectingTrains)) {
    const station = STATION_BY_NAME.get(stationKey(part).toLowerCase());
    if (!station) continue;
    add(TRAIN_STATION_IDS[station]);
    for (const routeId of TRAIN_STATION_ROUTES[station] ?? []) add(routeId);
  }
  return out;
}

async function stopInfoForStopNos(stopNos: number[]): Promise<StopInfo | null> {
  // Merge TramTracker's own records across the StopNo(s), then resolve the connections — the same two
  // steps /api/stops takes for a stop that HAS a GTFS id, so the two paths cannot drift apart.
  const merged = await mergedTtStop(stopNos);
  if (!merged) return null;
  return { ...merged, connections: resolveConnections(merged) ?? [] };
}
// Every mapped tram stop's display name: GTFS stop_id → TramTracker name (e.g.
// "St Georges Rd & Miller St", "St Kilda Junction"), from the same bridge + offline stop-info blob
// getTramTrackerStopInfo uses — but for all stops at once. Lets the map default tram-stop labels to
// the TramTracker name instead of the cramped GTFS "A/B #n". First StopNo with a name wins on a 2:1
// mapping, matching getTramTrackerStopInfo. Cached (inputs are static offline blobs).
let stopNamesCache: Record<string, string> | undefined;
export async function getTramStopNames(): Promise<Record<string, string>> {
  if (stopNamesCache !== undefined) return stopNamesCache;
  const bridge = await loadBridge();
  const info = await loadStopInfo();
  const out: Record<string, string> = {};
  for (const [gtfsStopId, stopNos] of Object.entries(bridge.byGtfs)) {
    for (const stopNo of stopNos) {
      const name = info[String(stopNo)]?.name;
      if (name) {
        out[gtfsStopId] = name;
        break;
      }
    }
  }
  stopNamesCache = out;
  return out;
}

// ─── Typed 1:1 wrappers over the REST service ──────────────────────────────────
// One function per TramTracker web method, keeping its name and argument order, returning the raw
// response typed (see @/types/tramtracker). The functions above are the app's opinionated views —
// merged across a 2:1 stop mapping, resolved to GTFS ids, cached; these are the wire underneath, for
// callers that want exactly what the service said.
//
// Four documented methods are NOT here because the REST service 500s on them, though its SOAP sibling
// advertises them: GetMainRoutes, GetSchedulesCollection, GetSchedulesForTrip, GetNewClientGuid.

/* THE ASHX FALLBACKS BELOW.
 *
 * Four of this module's methods have an equivalent among the web client's own `.ashx` controllers (see
 * ./ashx), and those need no device token — which is why they still answer while this service refuses
 * our application id. Each one tries ws3 first and falls through on ANY failure, so nothing changes
 * when ws3 comes back and nothing had to be rewired while it is away: the fallback hands back the same
 * ws3 types every caller already reads.
 *
 * Trying ws3 first is nearly free during an outage — getToken replays its cached refusal without going
 * to the wire (TOKEN_RETRY_AFTER_MS), so the cost of the attempt is a thrown error, not a round trip.
 *
 * The method with no equivalent is the one that hurts: GetNextPredictedArrivalTimeAtStopsForTramNo, a
 * tram's whole remaining run. Nothing in the web client asks for it, so while ws3 is down the sweep has
 * boards and no plans. That gap is left visible rather than papered over. */
async function orAshx<T>(
  ws3: () => Promise<T>,
  ashx: () => Promise<T>,
): Promise<T> {
  try {
    return await ws3();
  } catch {
    return ashx();
  }
}

/** Every route, with both terminus names and TramTracker's colour NAME (not a hex). 23 rows, 1 call. */
export const ttGetRouteSummaries = () =>
  orAshx(
    () => ttGet<TtRouteSummary[]>("GetRouteSummaries"),
    async () => asWs3RouteSummaries(await ashxAllRoutes()),
  );

/** One row per route AND direction (49) — the cheapest enumeration of the network's route-directions. */
export const ttGetDestinationsForAllRoutes = () =>
  ttGet<TtRouteDestination[]>("GetDestinationsForAllRoutes");

export const ttGetDestinationsForRoute = (routeNo: string) =>
  ttGet<TtRouteDestinations[]>(
    `GetDestinationsForRoute/${encodeURIComponent(routeNo)}`,
  );

/** Which routes serve a stop. */
export const ttGetMainRoutesForStop = (stopNo: number | string) =>
  orAshx(
    () =>
      ttGet<TtStopRoute[]>(
        `GetMainRoutesForStop/${encodeURIComponent(stopNo)}`,
      ),
    () => asWs3StopRoutes(Number(stopNo)),
  );

/** BOTH directions of a route in one call (~120 rows), with coordinates, sequence and the connection
 *  flags that otherwise cost a GetStopInformation call each — 23 of these cover the whole network. */
export const ttGetRouteStopsByRoute = (routeNo: string) =>
  orAshx(
    () =>
      ttGet<TtRouteStopDetail[]>(
        `GetRouteStopsByRoute/${encodeURIComponent(routeNo)}`,
      ),
    () => asWs3RouteStops(routeNo),
  );

/** One direction of one route. Carries neither StopSequence nor connection flags — prefer
 *  ttGetRouteStopsByRoute for bulk work. This is what the offline bridge builder uses. */
export const ttGetListOfStopsByRouteNoAndDirection = (
  routeNo: string,
  isUpDirection: boolean,
) =>
  ttGet<TtDirectionStop[]>(
    `GetListOfStopsByRouteNoAndDirection/${encodeURIComponent(routeNo)}/${isUpDirection}`,
  );

/** Only the platform (level-access) stops of a route-direction. */
export const ttGetPlatformStopsByRouteAndDirection = (
  routeNo: string,
  isUpDirection: boolean,
) =>
  ttGet<TtPlatformStop[]>(
    `GetPlatformStopsByRouteAndDirection/${encodeURIComponent(routeNo)}/${isUpDirection}`,
  );

/** Full facilities detail for one stop. */
export const ttGetStopInformation = (stopNo: number | string) =>
  ttGet<TtStopInformation[]>(
    `GetStopInformation/${encodeURIComponent(stopNo)}`,
  );

/** A stop's departure board — the ONLY endpoint that reports which physical tram is coming, so the only
 *  way to enumerate what's running without GTFS-R. `routeNo` 0 means all routes. */
export const ttGetNextPredictedRoutesCollection = (
  stopNo: number | string,
  routeNo: number | string = 0,
  lowFloor = false,
) =>
  orAshx(
    () =>
      ttGet<TtNextPredictedRoute[]>(
        `GetNextPredictedRoutesCollection/${encodeURIComponent(stopNo)}/${encodeURIComponent(routeNo)}/${lowFloor}`,
      ),
    async () =>
      asWs3Board(
        await ashxNextPredictionsForStop(Number(stopNo), {
          routeNo: Number(routeNo),
          lowFloorOnly: lowFloor,
        }),
      ),
  );

/** One tram's whole remaining run. Takes NO trailing boolean — adding one 500s the call. */
export const ttGetNextPredictedArrivalTimeAtStopsForTramNo = (
  tramNo: number | string,
) =>
  ttGet<TtTramRun>(
    `GetNextPredictedArrivalTimeAtStopsForTramNo/${encodeURIComponent(tramNo)}`,
  );

/** Change feed for the static directory, so cached stop/route blobs refresh only when something moved.
 *  `since` is ISO yyyy-mm-dd. */
export const ttGetStopsAndRoutesUpdatesSince = (since: string) =>
  ttGet<TtUpdatesSince>(
    `GetStopsAndRoutesUpdatesSince/${encodeURIComponent(since)}`,
  );

// The proxy's dispatch table (see app/api/tramtracker/[...method]/route.ts). Arity is checked against
// the URL segments before dispatch, and `ttlMs` reflects how fast each method's data actually moves:
// the directory ones are static between timetable changes, the two live ones are not.
export const TT_METHODS: Record<
  string,
  { arity: number; call: (args: string[]) => Promise<unknown>; ttlMs: number }
> = {
  GetRouteSummaries: {
    arity: 0,
    ttlMs: ONE_DAY_MS,
    call: () => ttGetRouteSummaries(),
  },
  GetDestinationsForAllRoutes: {
    arity: 0,
    ttlMs: ONE_DAY_MS,
    call: () => ttGetDestinationsForAllRoutes(),
  },
  GetDestinationsForRoute: {
    arity: 1,
    ttlMs: ONE_DAY_MS,
    call: ([r]) => ttGetDestinationsForRoute(r),
  },
  GetMainRoutesForStop: {
    arity: 1,
    ttlMs: ONE_DAY_MS,
    call: ([s]) => ttGetMainRoutesForStop(s),
  },
  GetRouteStopsByRoute: {
    arity: 1,
    ttlMs: ONE_DAY_MS,
    call: ([r]) => ttGetRouteStopsByRoute(r),
  },
  GetListOfStopsByRouteNoAndDirection: {
    arity: 2,
    ttlMs: ONE_DAY_MS,
    call: ([r, up]) => ttGetListOfStopsByRouteNoAndDirection(r, up === "true"),
  },
  GetPlatformStopsByRouteAndDirection: {
    arity: 2,
    ttlMs: ONE_DAY_MS,
    call: ([r, up]) => ttGetPlatformStopsByRouteAndDirection(r, up === "true"),
  },
  GetStopInformation: {
    arity: 1,
    ttlMs: ONE_DAY_MS,
    call: ([s]) => ttGetStopInformation(s),
  },
  GetStopsAndRoutesUpdatesSince: {
    arity: 1,
    ttlMs: ONE_HOUR_MS,
    call: ([d]) => ttGetStopsAndRoutesUpdatesSince(d),
  },
  GetNextPredictedRoutesCollection: {
    arity: 3,
    ttlMs: LIVE_TTL_MS,
    call: ([s, r, lf]) =>
      ttGetNextPredictedRoutesCollection(s, r, lf === "true"),
  },
  GetNextPredictedArrivalTimeAtStopsForTramNo: {
    arity: 1,
    ttlMs: LIVE_TTL_MS,
    call: ([t]) => ttGetNextPredictedArrivalTimeAtStopsForTramNo(t),
  },
};
