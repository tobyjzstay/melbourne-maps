export const dynamic = "force-dynamic";

import { getStopDepartures, getStopPtvId } from "@/app/api/util";
import { getTimestamp } from "@/app/util";
import { StopDeparture, StopDeparturesResponse } from "@/types/departures";
import cache from "memory-cache";
import { gtfsToPtvRouteType, ptvConfigured, ptvGet } from "../ptv";

// Next arriving services at a stop: the GTFS static schedule, overlaid with PTV
// Timetable real-time estimates when the stop carries a PTV id (stop_url) and the
// API is configured. Estimates refresh often, so cache each stop for 20s.
const CACHE_MS = 20_000;

const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "application/json" } });

// Subset of the PTV /v3/departures response we consume.
type PtvDeparture = {
  route_id: number;
  scheduled_departure_utc: string | null;
  estimated_departure_utc: string | null;
};
type PtvDeparturesResponse = {
  departures?: PtvDeparture[];
  routes?: Record<string, { route_number?: string; route_name?: string }>;
};

const minute = (iso: string | null | undefined) => (iso ? iso.slice(0, 16) : ""); // YYYY-MM-DDTHH:MM
const normNum = (s: string | null | undefined) => String(s ?? "").trim().toLowerCase();

// Overlay PTV estimates onto the scheduled rows, matching on departure minute
// (a stop rarely has two same-minute departures) with a route-number tiebreak.
async function withEstimates(stopId: string, scheduled: StopDeparture[]): Promise<{ live: boolean; rows: StopDeparture[] }> {
  const ptvId = getStopPtvId(stopId);
  if (!ptvConfigured() || ptvId == null || scheduled.length === 0) {
    return { live: false, rows: scheduled };
  }

  // One PTV call per distinct mode present in the schedule (usually one).
  const ptvTypes = [...new Set(scheduled.map((d) => gtfsToPtvRouteType(d.routeType)))];
  // minute → list of { estimated, routeNumber } from PTV.
  const byMinute = new Map<string, { estimated: string | null; routeNumber: string }[]>();
  let any = false;
  for (const t of ptvTypes) {
    try {
      const res = await ptvGet<PtvDeparturesResponse>(
        `/v3/departures/route_type/${t}/stop/${ptvId}?max_results=60&include_cancelled=false&expand=Route`,
      );
      any = true;
      for (const d of res.departures ?? []) {
        const key = minute(d.scheduled_departure_utc);
        if (!key) continue;
        const routeNumber = normNum(res.routes?.[String(d.route_id)]?.route_number);
        const list = byMinute.get(key) ?? [];
        list.push({ estimated: d.estimated_departure_utc ?? null, routeNumber });
        byMinute.set(key, list);
      }
    } catch (error) {
      console.error(getTimestamp(), "PTV departures failed for stop", stopId, "route_type", t, error);
    }
  }
  if (!any) return { live: false, rows: scheduled };

  const rows = scheduled.map((d) => {
    const candidates = byMinute.get(minute(d.scheduled));
    if (!candidates || candidates.length === 0) return d;
    const want = normNum(d.routeNumber);
    // Prefer the candidate whose route number matches; else the first with an estimate.
    const match =
      candidates.find((c) => c.routeNumber && want && c.routeNumber === want) ??
      candidates.find((c) => c.estimated) ??
      candidates[0];
    return { ...d, estimated: match.estimated };
  });
  return { live: true, rows };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const stopId = url.searchParams.get("stop_id");
  if (!stopId) return json(JSON.stringify({ error: "stop_id is required" }), 400);

  const windowMin = Number(url.searchParams.get("window") ?? 120) || 120;
  const limit = Number(url.searchParams.get("limit") ?? 100) || 100;

  const cacheKey = `departures:${stopId}:${windowMin}:${limit}`;
  const cached = cache.get(cacheKey) as string | null;
  if (cached) return json(cached);

  try {
    const scheduled = getStopDepartures(stopId, { windowMin, limit });
    const { live, rows } = await withEstimates(stopId, scheduled);
    const body = JSON.stringify({ stopId, live, departures: rows } satisfies StopDeparturesResponse);
    cache.put(cacheKey, body, CACHE_MS);
    return json(body);
  } catch (error) {
    console.error(getTimestamp(), "Failed to build departures for stop", stopId, error);
    return json(JSON.stringify({ stopId, live: false, departures: [] } satisfies StopDeparturesResponse), 500);
  }
}
