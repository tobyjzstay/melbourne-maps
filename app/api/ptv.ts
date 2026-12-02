import { createHmac } from "crypto";
import { processShared } from "../lib/process-shared";
import { getTimestamp } from "../lib/timestamp";

// ─── PTV Timetable API v3 client (server-only) ─────────────────────────────
//
// The HMAC-signed REST API, not the GTFS-Realtime feed: real-time departure predictions
// (`estimated_departure_utc`) but no vehicle GPS. Credentials (numeric devid + GUID key) live in
// .env.local and never reach the client.
//
// @see https://timetableapi.ptv.vic.gov.au/swagger/ui/index

const BASE = process.env.PTV_API_URL ?? "https://timetableapi.ptv.vic.gov.au";
const DEV_ID = process.env.PTV_DEV_ID;
const KEY = process.env.PTV_API_KEY;

/** Timetable API route_type for trams (NB: differs from GTFS, where tram = 0). */
export const PTV_TRAM_ROUTE_TYPE = 1;

/** PTV numbering: 0=Metro Train, 1=Tram, 2=Bus, 3=V/Line (train+coach), 4=Night Bus. */
export function gtfsToPtvRouteType(gtfsRouteType: number): number {
  switch (gtfsRouteType) {
    case 0:
      return 1; // Tram
    case 400:
      return 0; // Metro Train (UrbanRail)
    case 2:
      return 3; // Rail → V/Line
    case 102:
      return 3; // LongDistanceRail → V/Line
    case 204:
      return 3; // RegionalCoach → V/Line
    case 3:
      return 2; // Bus
    case 701:
      return 2; // RegionalBus
    case 714:
      return 2; // Rail replacement bus (no PTV real-time; the departures board skips it anyway)
    default:
      return 2;
  }
}

export function ptvConfigured(): boolean {
  return Boolean(DEV_ID && KEY);
}

/** The signature is HMAC-SHA1 of the path *including* the devid query param, keyed by the API key,
 *  hex-uppercased. */
function signPtvUrl(pathWithQuery: string): string {
  const sep = pathWithQuery.includes("?") ? "&" : "?";
  const request = `${pathWithQuery}${sep}devid=${DEV_ID}`;
  const signature = createHmac("sha1", KEY!)
    .update(request)
    .digest("hex")
    .toUpperCase();
  return `${BASE}${request}&signature=${signature}`;
}

// Undici's default connect timeout is 10s, so an unreachable PTV API would stall
// every call and freeze the info panel (which awaits the run pattern). Fail fast
// and fall back to the schedule.
const REQUEST_TIMEOUT_MS = 6_000;

// After BREAKER_FAILURES consecutive outages (a timeout, a network error, a 5xx), every caller fails fast
// for BREAKER_OPEN_MS: a down API otherwise costs each request its full timeout, a run lookup up to seven.
const BREAKER_FAILURES = 3;
const BREAKER_OPEN_MS = 60_000;
const breaker = processShared("ptv:v1", "breaker", () => ({
  failures: 0,
  openUntil: 0,
}));

/** Throws on transport/HTTP error (incl. timeout), and at once while the API is marked down. */
export async function ptvGet<T>(pathWithQuery: string): Promise<T> {
  if (!ptvConfigured()) {
    throw new Error(
      "PTV Timetable API not configured (set PTV_DEV_ID and PTV_API_KEY).",
    );
  }
  if (Date.now() < breaker.openUntil)
    throw new Error("PTV Timetable API marked down; not asking");
  let res: Response;
  try {
    res = await fetch(signPtvUrl(pathWithQuery), {
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    noteOutage();
    throw error;
  }
  // The unsigned path only: never the signature or key.
  console.info(getTimestamp(), "GET", res.status, `${BASE}${pathWithQuery}`);
  if (res.status >= 500) noteOutage();
  else breaker.failures = 0;
  if (!res.ok) {
    throw new Error(`PTV Timetable API ${res.status} for ${pathWithQuery}`);
  }
  return (await res.json()) as T;
}

function noteOutage() {
  breaker.failures++;
  if (breaker.failures < BREAKER_FAILURES) return;
  if (Date.now() >= breaker.openUntil)
    console.warn(
      getTimestamp(),
      `PTV Timetable API: ${breaker.failures} failures in a row; not asking for ${BREAKER_OPEN_MS / 1000}s`,
    );
  breaker.openUntil = Date.now() + BREAKER_OPEN_MS;
}
