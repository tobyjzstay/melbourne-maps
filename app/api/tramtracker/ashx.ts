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
// The backend of tramtracker.com.au's own page — the `.ashx` handlers its pid.html calls through
// js/dataService.js. A SECOND service from the same operator, not a second path into ./ws3:
//
//  · NO AUTH. No device token, no application id, no headers. Which is why it still answers: ws3 began
//    refusing our application id on 29 Sep 2026 while this kept serving the public site.
//  · MORE PER TRAM. A board row here carries the tram's own Latitude/Longitude, its AVMTimestamp, its
//    class and an occupancy field — none of which ws3 ever returned. That makes it the only public
//    source of a tram position keyed by fleet number outside GTFS-R, which sees about a third of them.
//  · LESS ELSEWHERE. There is no per-tram run endpoint (ws3's GetNextPredictedArrivalTimeAtStopsForTramNo
//    has no equivalent), the stop rows carry no coordinates, and GetStopInformation states neither
//    accessibility nor shelter. Anything needing those still needs ws3 or the offline bridge.
//
// It is the site's own backend rather than a published API, so treat the cost the way ws3's was treated:
// no caching here, callers decide, and a network-wide sweep is ~380 calls a cycle either way.

const BASE =
  process.env.TRAMTRACKER_ASHX_URL ?? "https://tramtracker.com.au/Controllers";

/** ONE retry, and a slow one, because of what a failure here usually is.
 *
 *  A 500 from this service is rarely the service: its body is an HTML block page from the firewall in
 *  front of it — "Web Page Blocked!", an Attack ID, our address — returned in tens of milliseconds
 *  because the application never ran. It is rate protection, and it is shallow: across 80,251 logged
 *  requests it let a median of 77 through before cutting in, within a second or two, and waiting longer
 *  bought little more (68 allowed after a 3-5s pause, 116 after 30-120s).
 *
 *  So retrying hard is the wrong instinct — it feeds the thing refusing us. The answer is not to trip it
 *  in the first place, which is what the paced board pass does (see BOARD_SPREAD_MS in tram-sweep;
 *  since it landed, 0 of 1,245 requests were blocked). This retry is for the ordinary blip that any
 *  service has, so it is one attempt, a second later, and no more.
 *
 *  An earlier version of this comment called the 500s transient server errors and retried three times
 *  on that basis. They were blocks, and the "recovery" it measured was the limiter refilling. */
const ATTEMPTS = 2;
const RETRY_PAUSE_MS = 1_000;

async function fetchAshx(url: string, path: string): Promise<unknown> {
  // The same switch the ws3 twin applies — see offUnlessEnabled there. Both halves must refuse, or
  // `orAshx` would simply fall through to this one.
  if (!TRAMTRACKER_ENABLED)
    throw new Error(`TramTracker disabled (TRAMTRACKER_ENABLED): ${path}`);
  let last: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const response = await fetch(url, {
        cache: "no-store",
        signal: AbortSignal.timeout(TRAMTRACKER_TIMEOUT_MS),
      });
      // Logged per attempt, not per call: a run of 500s in the log is the firewall shutting us out,
      // and hiding the retries would make a blocked sweep look like a clean one.
      console.info(getTimestamp(), "GET", response.status, `${BASE}/${path}`);
      if (!response.ok)
        throw new Error(`TramTracker ${path} ${response.status}`);
      return await response.json();
    } catch (error) {
      last = error;
      // A timeout is not worth retrying. The retry exists for the intermittent 500 the firewall
      // serves; a host that would not complete a handshake in TRAMTRACKER_TIMEOUT_MS will not
      // complete one a second later, and retrying it doubles the wait a stop board pays.
      if (error instanceof Error && error.name === "TimeoutError") break;
      if (attempt < ATTEMPTS)
        await new Promise((resolve) =>
          setTimeout(resolve, RETRY_PAUSE_MS * attempt),
        );
    }
  }
  throw last;
}

/** GET a controller and return its ResponseObject.
 *
 *  Two envelopes are in play (see TtAshxEnvelope): everything here answers in the PascalCase one except
 *  the predictions call below, which answers in ws3's lowercase one. `HasError` has not been seen true;
 *  it is checked anyway, because a service that states an error field will eventually use it. */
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

/** One direction of one route, its stops in running order. No coordinates — see TtAshxStop. */
export async function ashxStopsByRouteAndDirection(
  routeNo: string | number,
  isUpDirection: boolean,
): Promise<TtAshxStop[]> {
  return ashxGet<TtAshxStop[]>("GetStopsByRouteAndDirection.ashx", {
    r: routeNo,
    u: isUpDirection,
  });
}

/** Which routes serve a stop. */
export async function ashxPassingRoutes(
  stopNo: number,
): Promise<TtAshxPassingRoute[]> {
  return ashxGet<TtAshxPassingRoute[]>("GetPassingRoutes.ashx", { s: stopNo });
}

/** One stop's name, flag number and city direction. Thinner than ws3's GetStopInformation, which also
 *  stated accessibility and shelter — those come from the offline stop-info file instead. */
export async function ashxStopInformation(stopNo: number): Promise<TtAshxStop> {
  return ashxGet<TtAshxStop>("GetStopInformation.ashx", { s: stopNo });
}

/** An .ashx stop row → TtStop, the shape both services answer in (see types/tramtracker/tt-stop).
 *
 *  This service fills FIVE of TtStop's fields and cannot answer the rest, so the rest are left absent
 *  rather than defaulted: a stop is not "not accessible" because the service that knows is down.
 *  Which five depends on which call you made — the single-stop lookup states the flag number and city
 *  direction but reports StopNo as 0, while the route listing states the StopNo, description and suburb
 *  and leaves the other two null — so `stopNo` is passed in by the caller, which always knows it.
 *
 *  Latitude/Longitude are dropped unconditionally: both callers answer 0.0, which is the Gulf of Guinea,
 *  not a tram stop. */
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

/** The board for one stop: the next trams due, each with its fleet number, destination, flags — and its
 *  own position.
 *
 *  `routeNo` 0 means every route serving the stop, which is what the site asks for. `ts` is the
 *  cache-buster its own client appends; kept because a shared cache in front of this service would
 *  otherwise be free to answer a board from minutes ago. */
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
// Restoring what the app already had, rather than giving it something new to learn: every consumer
// downstream — the sweep, the boards, the departures, the offline builders — speaks the ws3 types, so
// the ashx rows are mapped into those and nothing else changes. Where ws3 stated something this service
// does not, the field is filled with the emptiest honest value and noted below; where it states
// something ws3 never did (a tram's position, its class, its occupancy), that is dropped here, because
// restoring is not the moment to start carrying it.

/** A stop board, as GetNextPredictedRoutesCollection would have returned it.
 *
 *  Field for field the same, bar two: `__type` is cosmetic (the ws3 service's own discriminator, which
 *  nothing here reads), and SpecialEventMessage is "" rather than null when empty, which every consumer
 *  already treats alike. */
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

/** The route directory, as GetRouteSummaries would have returned it — one row per ROUTE, where this
 *  service lists one per route-direction.
 *
 *  Only RouteNo survives intact, and that is the only field the sweep reads (see getTramDirectory). The
 *  destinations are carried across because they cost nothing; everything ws3 stated and this does not —
 *  the route's description, its colour NAME, IsMainRoute, LastModified — is left empty rather than
 *  guessed, so a caller that needs one fails visibly instead of believing a fabrication. */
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

/** Both directions of a route's stops, as GetRouteStopsByRoute would have returned them — two calls
 *  here where ws3 took one.
 *
 *  NO COORDINATES, which sounds worse than it is: the sweep bridges every StopNo to its GTFS coordinate
 *  and only falls back to TramTracker's for the ~20 StopNos with no bridge entry (see getTramDirectory,
 *  which explains why GTFS is preferred anyway). Those 20 now go unplaced. Also absent: the connection
 *  and platform flags, which no runtime path reads — the Connections grid is built offline into
 *  data/tram-stop-info.json.gz — and StopLength, suburb and turn messages, which nothing reads at all.
 *  StopSequence is the order the service lists them in, which is the order they are run in. */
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
