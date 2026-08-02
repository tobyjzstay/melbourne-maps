import { getTimestamp } from "@/app/util";
import { readFile } from "node:fs/promises";
import zlib from "node:zlib";
import { TRAM_STOPS_PATH } from "./gtfs-data";

// ─── TramTracker (Yarra Trams) client (server-only) ────────────────────────────
// Yarra Trams' own real-time prediction service. Distinct from PTV: it gives tram
// arrival predictions per stop and per physical tram (fleet number), which is the
// default source for tram times (PTV is the fallback). Auth is a device-token flow
// with a fixed application id — no user key. All calls are server-side.
//
// TramTracker uses its own numeric StopNo (the id on the physical stop sign), which
// is neither the GTFS stop_id nor the PTV id, so a coordinate-matched bridge
// (data/tram-stops.json.gz, built offline) maps between them.

const BASE = process.env.TRAMTRACKER_URL ?? "https://ws3.tramtracker.com.au/TramTracker/RestService";
const AID = process.env.TRAMTRACKER_AID ?? "TTIOSJSON";
const CID = process.env.TRAMTRACKER_CID ?? "2";
// Device tokens expire server-side well before this, but the per-call retry below
// re-mints on rejection — so this just caps how long we reuse a good token (and keeps
// token minting rare, which avoids upstream rate-limiting).
const TOKEN_TTL_MS = 30 * 60 * 1000;

type TtEnvelope<T> = { hasError: boolean; errorMessage: string | null; responseObject: T };

let tokenCache: { token: string; at: number } | null = null;
let tokenPending: Promise<string> | null = null;

async function fetchToken(): Promise<string> {
  const res = await fetch(`${BASE}/GetDeviceToken/?aid=${AID}&devInfo=melbourne-maps`, { cache: "no-store" });
  console.info(getTimestamp(), "GET", res.status, `${BASE}/GetDeviceToken`);
  if (!res.ok) throw new Error(`TramTracker GetDeviceToken ${res.status}`);
  const data = (await res.json()) as TtEnvelope<{ DeviceToken: string }[]>;
  if (data.hasError) throw new Error(`TramTracker GetDeviceToken: ${data.errorMessage}`);
  const token = data.responseObject?.[0]?.DeviceToken;
  if (!token) throw new Error("TramTracker: no device token returned");
  tokenCache = { token, at: Date.now() };
  return token;
}

async function getToken(force = false): Promise<string> {
  if (!force && tokenCache && Date.now() - tokenCache.at < TOKEN_TTL_MS) return tokenCache.token;
  // Coalesce concurrent refreshes so a burst of calls mints one token, not many.
  if (!tokenPending) tokenPending = fetchToken().finally(() => (tokenPending = null));
  return tokenPending;
}

// GET a RestService path (without the leading /), returning responseObject. The
// device token expires server-side, so on a token-rejection error ("No or device
// token provided") we re-mint once and retry — otherwise the call would fall back to
// PTV even though TramTracker is available.
async function ttGet<T>(path: string): Promise<T> {
  const call = async (token: string) => {
    const url = `${BASE}/${path}/?aid=${AID}&cid=${CID}&tkn=${token}`;
    const res = await fetch(url, { cache: "no-store" });
    // Log without the token query so calls are visible (like the PTV client) but the
    // device token isn't written to logs.
    console.info(getTimestamp(), "GET", res.status, `${BASE}/${path}`);
    if (!res.ok) throw new Error(`TramTracker ${path} ${res.status}`);
    return (await res.json()) as TtEnvelope<T>;
  };
  let data = await call(await getToken());
  if (data.hasError && /token/i.test(data.errorMessage ?? "")) {
    console.info(getTimestamp(), "TramTracker token rejected, re-minting:", data.errorMessage);
    data = await call(await getToken(true));
  }
  if (data.hasError) throw new Error(`TramTracker ${path}: ${data.errorMessage}`);
  return data.responseObject;
}

// TramTracker times are .NET JSON dates: "/Date(1785625956000+1000)/". The epoch
// milliseconds prefix is absolute UTC, so the trailing offset can be ignored.
export function parseDotNetDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = /\/Date\((\d+)/.exec(value);
  return m ? new Date(Number(m[1])).toISOString() : null;
}

// ─── Stop ↔ StopNo bridge (built offline) ──────────────────────────────────────
type TramStopBridge = { byGtfs: Record<string, number>; byStopNo: Record<string, string> };
let bridgeCache: TramStopBridge | null | undefined;

async function loadBridge(): Promise<TramStopBridge | null> {
  if (bridgeCache !== undefined) return bridgeCache;
  try {
    const buf = await readFile(TRAM_STOPS_PATH);
    bridgeCache = JSON.parse(zlib.gunzipSync(buf).toString()) as TramStopBridge;
  } catch {
    bridgeCache = null; // not built yet → TramTracker features fall back to PTV
  }
  return bridgeCache;
}

// ─── High-level API used by the routes ─────────────────────────────────────────

// The TramTracker StopNo mapped to a GTFS stop_id (or null when unmapped). Used by
// the debug panel to surface the bridge.
export async function getTramTrackerStopNo(gtfsStopId: string): Promise<number | null> {
  const bridge = await loadBridge();
  return bridge?.byGtfs[gtfsStopId] ?? null;
}

export type TtStopPrediction = {
  routeNo: string;
  destination: string;
  predicted: string | null; // ISO UTC
  vehicleNo: number;
  isLowFloor: boolean;
  airConditioned: boolean;
};

// Predicted next trams at a GTFS stop (via its TramTracker StopNo). Returns null
// when the stop has no TramTracker mapping or the service is unavailable — the
// caller then falls back to PTV.
export async function getTramTrackerStopBoard(gtfsStopId: string): Promise<TtStopPrediction[] | null> {
  const bridge = await loadBridge();
  const stopNo = bridge?.byGtfs[gtfsStopId];
  if (stopNo == null) return null;
  try {
    const rows = await ttGet<Record<string, unknown>[]>(`GetNextPredictedRoutesCollection/${stopNo}/0/false`);
    return (rows ?? []).map((x) => ({
      // HeadBoardRouteNo is the displayed number and carries the variant suffix
      // ("67a" for a short-working); RouteNo is the bare base ("67"). Prefer the former.
      routeNo: String(x.HeadBoardRouteNo ?? x.RouteNo ?? ""),
      destination: String(x.Destination ?? ""),
      predicted: parseDotNetDate(x.PredictedArrivalDateTime as string),
      vehicleNo: Number(x.VehicleNo ?? 0),
      isLowFloor: Boolean(x.IsLowFloorTram),
      airConditioned: Boolean(x.AirConditioned),
    }));
  } catch (error) {
    console.error(getTimestamp(), "TramTracker stop board failed for", gtfsStopId, error);
    return null;
  }
}

export type TramTrackerRun = {
  // Predicted arrival (ISO UTC) at each upcoming GTFS stop (keyed via the bridge).
  stops: { stopId: string; estimated: string }[];
  // The route-variant suffix from the tram's headboard route number (e.g. "3a" → "a",
  // "86" → ""), so the panel can label the icon with the actual running variant.
  suffix: string;
};

// The selected tram's run from TramTracker (its fleet number = GTFS-RT vehicle.id).
// Null when unavailable.
export async function getTramTrackerRun(tramNo: string): Promise<TramTrackerRun | null> {
  const bridge = await loadBridge();
  if (!bridge) return null;
  try {
    const obj = await ttGet<{
      HeadBoardRouteNo?: string;
      NextPredictedStopsDetails?: { StopNo: number; PredictedArrivalDateTime: string }[];
    }>(`GetNextPredictedArrivalTimeAtStopsForTramNo/${encodeURIComponent(tramNo)}`);
    const stops: { stopId: string; estimated: string }[] = [];
    for (const d of obj?.NextPredictedStopsDetails ?? []) {
      const stopId = bridge.byStopNo[String(d.StopNo)];
      const estimated = parseDotNetDate(d.PredictedArrivalDateTime);
      if (stopId && estimated) stops.push({ stopId, estimated });
    }
    // The non-numeric tail of the headboard route number is the variant suffix.
    const suffix = String(obj?.HeadBoardRouteNo ?? "").replace(/^\d+/, "");
    return { stops, suffix };
  } catch (error) {
    console.error(getTimestamp(), "TramTracker run failed for tram", tramNo, error);
    return null;
  }
}

// ─── Low-level directory calls (used by the offline bridge builder) ─────────────
export type TtRouteStop = { stopNo: number; lat: number; lon: number; name: string };

export async function getTramTrackerRouteStops(routeNo: string, up: boolean): Promise<TtRouteStop[]> {
  const rows = await ttGet<Record<string, unknown>[]>(`GetListOfStopsByRouteNoAndDirection/${routeNo}/${up}`);
  return (rows ?? [])
    .map((x) => ({
      stopNo: Number(x.StopNo ?? 0),
      lat: Number(x.Latitude ?? 0),
      lon: Number(x.Longitude ?? 0),
      name: String(x.Name ?? ""),
    }))
    .filter((s) => s.stopNo > 0 && Number.isFinite(s.lat) && Number.isFinite(s.lon));
}
