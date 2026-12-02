import { TRAM_STOP_INFO_PATH, TRAM_STOPS_PATH } from "@/app/api/gtfs-data";
import { getPlanCalls, getSweptBoard } from "@/app/api/tram-boards";
import { assignedTramTrip } from "@/app/api/tram-sweep";
import { takeRequestBudget } from "@/app/api/tramtracker/request-budget";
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

// TramTracker (Yarra Trams): live tram predictions per stop and per fleet number — the default source
// for tram times, with PTV as the fallback.
//
// TramTracker identifies stops by its own StopNo (the number on the stop sign), which is neither the GTFS
// stop_id nor the PTV id; data/tram-stops.json.gz (built offline, matched by coordinates) bridges them.

const BASE =
  process.env.TRAMTRACKER_URL ??
  "https://ws3.tramtracker.com.au/TramTracker/RestService";
const AID = process.env.TRAMTRACKER_AID ?? "4997245C-6D85-11E1-8E28-84224924019B";
const CID = process.env.TRAMTRACKER_CID ?? "2";
// Tokens expire upstream sooner than this; ttGet re-mints on rejection, so this only limits reuse and
// keeps minting rare.
const TOKEN_TTL_MS = 30 * 60 * 1000;
// A failed mint is replayed for this long instead of retried by every caller: in the 29 Sep 2026
// "Invalid auth id" outage each stop board earned its own refusal, thousands an hour.
const TOKEN_RETRY_AFTER_MS = 60 * 1000;
// Proxy cache lifetimes (see TT_METHODS). LIVE_TTL_MS matches the run endpoint's 20 s cache, so a proxied
// board and the app's own calls agree within a poll.
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const LIVE_TTL_MS = 20 * 1000;

type TtEnvelope<T> = {
  errorMessage: string | null;
  hasError: boolean;
  responseObject: T;
};

/** On globalThis because Turbopack gives the poller and the route handlers separate copies of this module
 *  (see app/lib/process-shared.ts); per-copy state meant each copy minted, and was refused, on its own. */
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

/** Every TramTracker request passes through here or its ashx twin, which is what makes TRAMTRACKER_ENABLED
 *  mean "no TramTracker calls". Throws rather than returning empty because every caller already handles a
 *  failed call. */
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
  // Forced re-mints too, so a rejection mid-outage can't send every caller back to the wire.
  if (
    tokenState.failure &&
    Date.now() - tokenState.failure.at < TOKEN_RETRY_AFTER_MS
  )
    throw tokenState.failure.error;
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

/** Whether TramTracker will take calls at all, for callers about to fan out. Holding a device token is the
 *  whole check: when ws3 rejected our application id (29 Sep 2026) it refused every method. */
export async function tramTrackerReachable(): Promise<
  { ok: true } | { ok: false; reason: string }
> {
  try {
    await getToken();
    return { ok: true };
  } catch (error) {
    // ws3 refusing us still leaves the web controllers (see orAshx): the caller needs to know whether it will
    // get data, not from where.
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

// Tokens expire upstream without notice, so a token rejection re-mints once.
async function ttGet<T>(path: string): Promise<T> {
  offUnlessEnabled(path);
  const call = async (token: string) => {
    const url = `${BASE}/${path}/?aid=${AID}&cid=${CID}&tkn=${token}`;
    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(TRAMTRACKER_TIMEOUT_MS),
    });
    // Logged without the query string, which carries the device token.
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

/** A run starting further ahead than this is a later shift (see runIsStale). */
const RUN_HORIZON_MS = 90 * 60_000;
/** A run that ended longer ago than this is a different journey, not a tram running late. */
const RUN_STALE_MS = 15 * 60_000;

/** Whether a per-tram run's times say it is NOT the journey the tram is on now.
 *
 *  For a tram out of service, GetNextPredictedArrivalTimeAtStopsForTramNo returns its next or last shift
 *  instead: tram 6030 at 09:06 got a run starting 534 minutes later, 6022 at 15:06 one that had ended an
 *  hour before. The thresholds are loose because TramTracker predicts ~40 minutes ahead at most and a
 *  tram at a layover can legitimately be some way off.
 *
 *  An empty run is not stale: it has no times to judge, and City Circle trams always answer that way. */
export function runIsStale(etas: number[], now: number): boolean {
  if (etas.length === 0) return false;
  return (
    Math.min(...etas) - now > RUN_HORIZON_MS ||
    now - Math.max(...etas) > RUN_STALE_MS
  );
}

/** Pulls a prediction back onto today. After midnight the per-tram run endpoint returns its times exactly
 *  24 h ahead — it builds them from a time of day and picks tomorrow — which made the timeline treat the run
 *  as not yet started and drop every estimate (trams 2009, 2020, 6053). TramTracker predicts ~40 minutes
 *  ahead at most, so a whole-day offset is always this defect. */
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
  // A stop can have several StopNos (one per platform record); all are queried and merged.
  byGtfs: Record<string, number[]>;
  byStopNo: Record<string, string>;
};
let bridgeCache: TramStopBridge | undefined;

async function loadBridge(): Promise<TramStopBridge> {
  if (bridgeCache !== undefined) return bridgeCache;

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

export async function getTramTrackerStopNos(
  gtfsStopId: string,
): Promise<number[]> {
  if (gtfsStopId.startsWith(TT_STOP_PREFIX))
    return [Number(gtfsStopId.slice(TT_STOP_PREFIX.length))];
  const bridge = await loadBridge();
  return bridge.byGtfs[gtfsStopId] ?? [];
}

/** TramTracker's own stop directory, at its own coordinates. Pairing with GTFS stops lives in
 *  TRAM_STOP_MAP. */
export type TramTrackerDirectoryStop = {
  connections: { buses: boolean; trains: boolean; trams: boolean };
  description: string;
  isCityStop: boolean;
  isPlatformStop: boolean;
  lat: number;
  lon: number;
  name: string;
  // TramTracker's direction flag, and the stop's position along the route.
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
    // Blob not generated yet (`pnpm generate:tram-stops`): an empty directory, not a 500.
    directoryCache = [];
  }
  return directoryCache;
}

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
  /** Set for a prediction from a tram's plan; TramTracker's own board rows name no trip. */
  tripId: string | null;
  vehicleNo: number;
};

async function fetchStopPredictions(
  stopNo: number,
): Promise<TtStopPrediction[]> {
  // The sweep's reading of this board, else a fresh fetch — unless the fleet's plans already cover the
  // stop. Plans are merged in either way: they reach 91% of stops against the sweep's 23%, and aren't
  // capped at 3 rows per route like a board. The board wins on a tram both name.
  // Only a stop neither source covers asks upstream, and only within the request budget; past it the
  // board is the plans alone.
  const swept = getSweptBoard(stopNo);
  const rows =
    swept ??
    (getPlanCalls(stopNo).length > 0 || !takeRequestBudget()
      ? []
      : ((await ttGetNextPredictedRoutesCollection(
          stopNo,
        )) as unknown as Record<string, unknown>[]));
  const fromBoard = (rows ?? []).map((x) => ({
    // HeadBoardRouteNo carries the variant ("67a"); RouteNo is the bare route.
    routeNo: String(x.HeadBoardRouteNo ?? x.RouteNo ?? ""),
    destination: String(x.Destination ?? ""),
    predicted: parseDotNetDate(x.PredictedArrivalDateTime as string),
    vehicleNo: Number(x.VehicleNo ?? 0),
    tripId: null,
    isLowFloor: Boolean(x.IsLowFloorTram),
    airConditioned: Boolean(x.AirConditioned),
  }));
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
  // The headboard's destination, from the tram's stop-board row — the run endpoint carries none.
  destination: string | null;
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  // From the tram's own stop-board row, since the run endpoint lacks them; null → fall back to the fleet
  // class. Same for airConditioned.
  lowFloor: boolean | null;
  matchedShapeId?: string | null;
  // A representative trip of the variant its live stops match (see matchVariantByTramRun).
  matchedTripId?: string | null;
  // For the debug panel.
  raw: { board: unknown; run: unknown } | null;
  // Bare route number, without the variant suffix.
  routeNo: string;
  specialEventMessage: string | null;
  // ISO UTC, per upcoming GTFS stop.
  stops: { estimated: string; stopId: string }[];
  // The headboard's variant letter: "3a" → "a", "86" → "".
  suffix: string;
  /** TramTracker's Up, which maps exactly to GTFS direction_id (false ↔ 0, true ↔ 1). Null when it states
   *  no direction — not the same as "down": coercing the two judged tram 2075 against the wrong direction. */
  up: boolean | null;
};

export async function getTramTrackerRun(
  tramNo: string,
  routeId?: string | null,
  lastSweptHeadboard?: string | null,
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
    // The whole response describes that other run, headboard and direction included, so it counts as no run
    // rather than a trimmed one.
    if (
      runIsStale(
        stops.map((stop) => Date.parse(stop.estimated)),
        now,
      )
    )
      return null;
    const up = obj?.Up == null ? null : obj.Up === true;

    // Started now and awaited after the variant match, so the network wait overlaps the synchronous match.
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

    // The sweep's fleet-wide assignment first: matched alone, 16 trips were each claimed by two trams.
    const assigned = assignedTramTrip(String(tramNo));
    // With no stated direction, match anyway: the stops carry most of the evidence.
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

    // Headboard: this tram's board row first, then the sweep's last sighting, then the run object — the
    // least reliable, which called three 6a trams "69". The sighting only stands in while TramTracker is
    // describing the tram now: sightings are kept indefinitely, and tram 6003 still read "11 to West
    // Preston" two hours after its last board. A City Circle tram's empty run with RouteNo 35 is current.
    const describesNow = stops.length > 0 || !!row;
    const headBoard =
      String(row?.HeadBoardRouteNo ?? "") ||
      (describesNow ? String(lastSweptHeadboard ?? "") : "") ||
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

/** 0 and "" become undefined: ws3 reports StopLength 0 for an unknown length, and absent means "not
 *  known" (see TtStop). */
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

// null when the stop doesn't exist (permanent); other errors throw so the caller can retry.
export async function getTramTrackerStopInformation(
  stopNo: number,
): Promise<TtStop | null> {
  let rows: TtStopInformation[];
  try {
    rows = await ttGet<TtStopInformation[]>(`GetStopInformation/${stopNo}`);
  } catch (error) {
    if (/does not exist/i.test((error as Error).message)) return null;
    // The web controllers answer with a fifth of the fields but no token — better than nothing while ws3
    // refuses us. Facilities stay absent rather than false (see TtStop).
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
    // Every record came from ws3; the blob predates the field, so it is stamped on load.
    for (const record of Object.values(blob)) record.source ??= "ws3";
    stopInfoCache = blob;
  } catch {
    stopInfoCache = {}; // blob not generated yet
  }
  return stopInfoCache;
}

const STATION_BY_NAME = new Map(
  Object.keys(TRAIN_STATION_ROUTES).map((name) => [name.toLowerCase(), name]),
);

export async function getTramTrackerStopInfo(
  gtfsStopId: string,
): Promise<StopInfo | null> {
  const bridge = await loadBridge();
  return stopInfoForStopNos(bridge.byGtfs[gtfsStopId] ?? []);
}

export async function getTramTrackerStopInfoByNo(
  stopNo: number,
): Promise<StopInfo | null> {
  return stopInfoForStopNos([stopNo]);
}

/** TramTracker's record for a GTFS stop, merged across its StopNos: flags are OR'd, the length is the
 *  larger, lists are unioned, and name, flag number and coordinate come from the first StopNo. A field no
 *  record answered stays absent, so an .ashx-sourced stop has no opinion on accessibility rather than
 *  denying it. */
export async function ttStopForGtfsStopId(
  gtfsStopId: string,
): Promise<TtStop | null> {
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

/** TramTracker's connection lists as route and station ids, in one list for the grid. Numbers with no GTFS
 *  route are dropped — TramTracker still names bus numbers retired by network reviews. Station names match
 *  case-insensitively, because TramTracker spells the same station both ways. */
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

  for (const part of split(stop.connectingTrains)) {
    const station = STATION_BY_NAME.get(stationKey(part).toLowerCase());
    if (!station) continue;
    add(TRAIN_STATION_IDS[station]);
    for (const routeId of TRAIN_STATION_ROUTES[station] ?? []) add(routeId);
  }
  return out;
}

async function stopInfoForStopNos(stopNos: number[]): Promise<StopInfo | null> {
  const merged = await mergedTtStop(stopNos);
  if (!merged) return null;
  return { ...merged, connections: resolveConnections(merged) ?? [] };
}
// GTFS stop_id → TramTracker's stop name, which the map labels with instead of GTFS's cramped "A/B #n".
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
// Not wrapped, because the REST service 500s on them (its SOAP sibling lists them): GetMainRoutes,
// GetSchedulesCollection, GetSchedulesForTrip, GetNewClientGuid.

/** ws3 first, then the web client's .ashx twin (see ./ashx), which needs no device token. During a ws3
 *  outage the first attempt costs nothing, since getToken replays its cached refusal. The per-tram run
 *  (GetNextPredictedArrivalTimeAtStopsForTramNo) has no twin, so without ws3 the sweep gets boards but no
 *  plans. */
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

/** Every route with both termini; colours come back as names, not hex. */
export const ttGetRouteSummaries = () =>
  orAshx(
    () => ttGet<TtRouteSummary[]>("GetRouteSummaries"),
    async () => asWs3RouteSummaries(await ashxAllRoutes()),
  );

export const ttGetDestinationsForAllRoutes = () =>
  ttGet<TtRouteDestination[]>("GetDestinationsForAllRoutes");

export const ttGetDestinationsForRoute = (routeNo: string) =>
  ttGet<TtRouteDestinations[]>(
    `GetDestinationsForRoute/${encodeURIComponent(routeNo)}`,
  );

export const ttGetMainRoutesForStop = (stopNo: number | string) =>
  orAshx(
    () =>
      ttGet<TtStopRoute[]>(
        `GetMainRoutesForStop/${encodeURIComponent(stopNo)}`,
      ),
    () => asWs3StopRoutes(Number(stopNo)),
  );

/** Both directions in one call, with coordinates, sequence and connection flags. */
export const ttGetRouteStopsByRoute = (routeNo: string) =>
  orAshx(
    () =>
      ttGet<TtRouteStopDetail[]>(
        `GetRouteStopsByRoute/${encodeURIComponent(routeNo)}`,
      ),
    () => asWs3RouteStops(routeNo),
  );

/** No StopSequence or connection flags — prefer ttGetRouteStopsByRoute. */
export const ttGetListOfStopsByRouteNoAndDirection = (
  routeNo: string,
  isUpDirection: boolean,
) =>
  ttGet<TtDirectionStop[]>(
    `GetListOfStopsByRouteNoAndDirection/${encodeURIComponent(routeNo)}/${isUpDirection}`,
  );

/** Level-access stops only. */
export const ttGetPlatformStopsByRouteAndDirection = (
  routeNo: string,
  isUpDirection: boolean,
) =>
  ttGet<TtPlatformStop[]>(
    `GetPlatformStopsByRouteAndDirection/${encodeURIComponent(routeNo)}/${isUpDirection}`,
  );

export const ttGetStopInformation = (stopNo: number | string) =>
  ttGet<TtStopInformation[]>(
    `GetStopInformation/${encodeURIComponent(stopNo)}`,
  );

/** A stop's board — the only endpoint naming which tram is coming. `routeNo` 0 means all routes. */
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

/** Takes no trailing boolean — adding one 500s the call. */
export const ttGetNextPredictedArrivalTimeAtStopsForTramNo = (
  tramNo: number | string,
) =>
  ttGet<TtTramRun>(
    `GetNextPredictedArrivalTimeAtStopsForTramNo/${encodeURIComponent(tramNo)}`,
  );

/** `since` is yyyy-mm-dd. */
export const ttGetStopsAndRoutesUpdatesSince = (since: string) =>
  ttGet<TtUpdatesSince>(
    `GetStopsAndRoutesUpdatesSince/${encodeURIComponent(since)}`,
  );

// The proxy's dispatch table (app/api/tramtracker/[...method]/route.ts).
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
