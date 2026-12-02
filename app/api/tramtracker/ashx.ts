import {
  TRAMTRACKER_ENABLED,
  TRAMTRACKER_TIMEOUT_MS,
} from "@/app/constants";
import { getTimestamp } from "@/app/lib/timestamp";
import type {
  TtNextPredictedRoute,
  TtRouteStopDetail,
  TtRouteSummary,
  TtStop,
  TtStopRoute,
} from "@/types/tramtracker";
import type {
  TtAshxEnvelope,
  TtAshxPassingRoute,
  TtAshxPrediction,
  TtAshxPredictionsEnvelope,
  TtAshxRoute,
  TtAshxStop,
} from "@/types/tramtracker-ashx";

// ─── TramTracker web controllers (server-only) ────────────────────────────────
// The `.ashx` handlers behind tramtracker.com.au's own pid.html (via js/dataService.js): a second service
// from the same operator, not a second path into ./ws3. No auth, which is why it kept answering after ws3
// began refusing our application id on 29 Sep 2026. Board rows carry the tram's own lat/lon, AVMTimestamp,
// class and occupancy, which ws3 never did. Missing: a per-tram run endpoint, stop coordinates, and
// accessibility/shelter in GetStopInformation.
//
// The site's backend, not a published API: no caching here, callers decide; a network-wide sweep is ~380
// calls a cycle.

const BASE =
  process.env.TRAMTRACKER_ASHX_URL ?? "https://tramtracker.com.au/Controllers";

/** One slow retry. A 500 here is usually the firewall in front of the service (an HTML "Web Page Blocked!"
 *  page in tens of ms), shallow rate protection that cut in after a median 77 of 80,251 logged requests.
 *  Hammering it feeds the block; the paced board pass avoids tripping it (see BOARD_SPREAD_MS in
 *  tram-sweep: 0 of 1,245 blocked since), so this retry is only for an ordinary blip. */
const ATTEMPTS = 2;
const RETRY_PAUSE_MS = 1_000;

async function fetchAshx(url: string, path: string): Promise<unknown> {
  // Same switch as ws3's offUnlessEnabled; both must refuse, or `orAshx` would fall through to this one.
  if (!TRAMTRACKER_ENABLED)
    throw new Error(`TramTracker disabled (TRAMTRACKER_ENABLED): ${path}`);
  let last: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const response = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(TRAMTRACKER_TIMEOUT_MS),
      });
      // Logged per attempt: a run of 500s is the firewall shutting us out, which a per-call log would hide.
      console.info(getTimestamp(), "GET", response.status, `${BASE}/${path}`);
      if (!response.ok)
        throw new Error(`TramTracker ${path} ${response.status}`);
      return await response.json();
    } catch (error) {
      last = error;
      // A host that won't handshake in TRAMTRACKER_TIMEOUT_MS won't a second later; retrying only doubles a
      // board's wait.
      if (error instanceof Error && error.name === "TimeoutError") break;
      if (attempt < ATTEMPTS)
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_PAUSE_MS * attempt),
        );
    }
  }
  throw last;
}

/** GET a controller and return its ResponseObject. Everything answers in the PascalCase envelope (see
 *  TtAshxEnvelope) except the predictions call, which uses ws3's lowercase one. `HasError` has never been
 *  seen true but is checked anyway. */
async function ashxGet<T>(
  path: string,
  params: Record<string, string | number | boolean> = {},
): Promise<T> {
  const query = new URLSearchParams(
    Object.entries(params).map(([key, value]) => [key, String(value)]),
  );
  const url = `${BASE}/${path}${query.size ? `?${query}` : ""}`;
  const data = (await fetchAshx(url, path)) as TtAshxEnvelope<T>;
  if (data.HasError)
    throw new Error(`TramTracker ${path}: ${data.ResponseString ?? "error"}`);
  return data.ResponseObject;
}

/** Every route, one row per direction, each naming that direction's destination. */
export async function ashxAllRoutes(): Promise<TtAshxRoute[]> {
  return ashxGet<TtAshxRoute[]>("GetAllRoutes.ashx");
}

/** One direction of one route, its stops in running order. No coordinates (see TtAshxStop). */
export async function ashxStopsByRouteAndDirection(
  routeNo: string | number,
  isUpDirection: boolean,
): Promise<TtAshxStop[]> {
  return ashxGet<TtAshxStop[]>("GetStopsByRouteAndDirection.ashx", {
    r: routeNo,
    u: isUpDirection,
  });
}

export async function ashxPassingRoutes(
  stopNo: number,
): Promise<TtAshxPassingRoute[]> {
  return ashxGet<TtAshxPassingRoute[]>("GetPassingRoutes.ashx", { s: stopNo });
}

/** Name, flag number and city direction only; accessibility and shelter come from the offline stop-info
 *  file. */
export async function ashxStopInformation(stopNo: number): Promise<TtAshxStop> {
  return ashxGet<TtAshxStop>("GetStopInformation.ashx", { s: stopNo });
}

/** An .ashx stop row → TtStop (see types/tramtracker/tt-stop). Only five fields are filled; the rest stay
 *  absent rather than defaulted, so a stop isn't "not accessible" because the service that knows is down.
 *  The single-stop lookup reports StopNo as 0, so the caller passes `stopNo`. Latitude/Longitude are
 *  dropped: both callers answer 0.0. */
export function ashxStopToTtStop(raw: TtAshxStop, stopNo: number): TtStop {
  return {
    source: "ashx",
    stopNo,
    name: raw.StopName ?? "",
    flagStopNo: raw.FlagStopNo ?? undefined,
    cityDirection: raw.CityDirection ?? undefined,
    description: raw.Description ?? undefined,
    suburb: raw.Suburb ?? undefined,
  };
}

/** The board for one stop: the next trams due, each with fleet number, destination, flags and its own
 *  position. `routeNo` 0 means every route serving the stop. `ts` is the site client's cache-buster, kept
 *  so a shared cache in front of the service can't answer with a stale board. */
export async function ashxNextPredictionsForStop(
  stopNo: number,
  { routeNo = 0, lowFloorOnly = false } = {},
): Promise<TtAshxPrediction[]> {
  const url = `${BASE}/GetNextPredictionsForStop.ashx?stopNo=${stopNo}&routeNo=${routeNo}&isLowFloor=${lowFloorOnly}&ts=${Date.now()}`;
  const data = (await fetchAshx(
    url,
    "GetNextPredictionsForStop.ashx",
  )) as TtAshxPredictionsEnvelope<TtAshxPrediction[]>;
  if (data.hasError)
    throw new Error(
      `TramTracker GetNextPredictionsForStop: ${data.errorMessage}`,
    );
  return data.responseObject ?? [];
}

// ─── The same data in ws3's shapes ───────────────────────────────────────────
// Every consumer (sweep, boards, departures, offline builders) speaks the ws3 types, so ashx rows are mapped
// into them. Fields ws3 stated and this service doesn't get the emptiest honest value; extras (position,
// class, occupancy) are dropped here.

/** A stop board as GetNextPredictedRoutesCollection returned it. Differs only in `__type` (cosmetic) and
 *  SpecialEventMessage being "" rather than null when empty. */
export function asWs3Board(rows: TtAshxPrediction[]): TtNextPredictedRoute[] {
  return rows.map((row) => ({
    __type: "",
    AirConditioned: row.AirConditioned,
    Destination: row.Destination,
    DisplayAC: row.DisplayAC,
    DisruptionMessage: row.DisruptionMessage,
    HasDisruption: row.HasDisruption,
    HasSpecialEvent: row.HasSpecialEvent,
    HeadBoardRouteNo: row.HeadBoardRouteNo,
    InternalRouteNo: row.InternalRouteNo,
    IsLowFloorTram: row.IsLowFloorTram,
    IsTTAvailable: row.IsTTAvailable,
    PredictedArrivalDateTime: row.PredictedArrivalDateTime,
    RouteNo: row.RouteNo,
    SpecialEventMessage: row.SpecialEventMessage,
    TripID: row.TripID,
    VehicleNo: row.VehicleNo,
  }));
}

/** The route directory as GetRouteSummaries returned it: one row per route, where this service lists one
 *  per route-direction. Only RouteNo survives intact (all the sweep reads, see getTramDirectory);
 *  description, colour name, IsMainRoute and LastModified are left empty rather than guessed. */
export function asWs3RouteSummaries(rows: TtAshxRoute[]): TtRouteSummary[] {
  const byRoute = new Map<string, TtRouteSummary>();
  for (const row of rows) {
    const routeNo = row.AlphaNumericRouteNo ?? String(row.RouteNo);
    let summary = byRoute.get(routeNo);
    if (!summary)
      byRoute.set(
        routeNo,
        (summary = {
          __type: "",
          AlphaNumericRouteNo: row.AlphaNumericRouteNo,
          Description: "",
          DownDestination: "",
          HeadBoardRouteNo: row.RouteNo,
          InternalRouteNo: row.InternalRouteNo,
          IsMainRoute: true,
          LastModified: "",
          MainRouteNo: routeNo,
          RouteColour: "",
          RouteNo: routeNo,
          UpDestination: "",
          VariantDestination: null,
        }),
      );
    if (row.IsUpDestination) summary.UpDestination = row.Destination;
    else summary.DownDestination = row.Destination;
  }
  return [...byRoute.values()];
}

/** Both directions of a route's stops, as GetRouteStopsByRoute returned them (two calls here where ws3
 *  took one). No coordinates: the sweep uses the GTFS bridge anyway, so only the ~20 unbridged StopNos go
 *  unplaced. Connection, platform, StopLength, suburb and turn-message fields are absent; nothing at
 *  runtime reads them. StopSequence is the listed order, which is running order. */
export async function asWs3RouteStops(
  routeNo: string,
): Promise<TtRouteStopDetail[]> {
  const [up, down] = await Promise.all([
    ashxStopsByRouteAndDirection(routeNo, true),
    ashxStopsByRouteAndDirection(routeNo, false),
  ]);
  const detail = (rows: TtAshxStop[], isUp: boolean) =>
    rows.map((row, index) => ({
      __type: "",
      Description: row.Description ?? "",
      HasConnectingBuses: false,
      HasConnectingTrains: false,
      HasConnectingTrams: false,
      IsCityStop: false,
      IsPlatformStop: false,
      Latitude: row.Latitude,
      Longitude: row.Longitude,
      StopLength: 0,
      StopName: row.StopName,
      StopNo: row.StopNo,
      StopSequence: index + 1,
      SuburbName: row.Suburb ?? "",
      TurnMessage: null,
      TurnType: null,
      UpStop: isUp,
    }));
  return [...detail(up, true), ...detail(down, false)];
}

/** Which routes serve a stop, as GetMainRoutesForStop would have returned it. */
export async function asWs3StopRoutes(stopNo: number): Promise<TtStopRoute[]> {
  const rows = await ashxPassingRoutes(stopNo);
  return rows.map((row) => ({ __type: "", RouteNo: row.RouteNo }));
}
