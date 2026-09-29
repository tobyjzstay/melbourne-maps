import { getTimestamp } from "@/app/lib/timestamp";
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
  const response = await fetch(url, { cache: "no-store" });
  console.info(getTimestamp(), "GET", response.status, `${BASE}/${path}`);
  if (!response.ok) throw new Error(`TramTracker ${path} ${response.status}`);
  const data = (await response.json()) as TtAshxEnvelope<T>;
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
  const response = await fetch(url, { cache: "no-store" });
  console.info(
    getTimestamp(),
    "GET",
    response.status,
    `${BASE}/GetNextPredictionsForStop.ashx`,
  );
  if (!response.ok)
    throw new Error(`TramTracker GetNextPredictionsForStop ${response.status}`);
  const data = (await response.json()) as TtAshxPredictionsEnvelope<
    TtAshxPrediction[]
  >;
  if (data.hasError)
    throw new Error(
      `TramTracker GetNextPredictionsForStop: ${data.errorMessage}`,
    );
  return data.responseObject ?? [];
}
