import { getTimestamp } from "@/app/util";
import { Departure, PtvDeparturesResponse } from "@/types/departures";
import cache from "memory-cache";
import { PTV_TRAM_ROUTE_TYPE, ptvConfigured, ptvGet } from "../ptv";

// Real-time tram departure predictions for a stop, via the PTV Timetable API.
// Predictions refresh roughly every ~30–60s, so we cache per query for 20s to
// stay well within rate limits.
const CACHE_MS = 20_000;

const json = (body: BodyInit, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "application/json" } });

export async function GET(request: Request) {
  const url = new URL(request.url);
  const stopId = url.searchParams.get("stop_id");
  const routeId = url.searchParams.get("route_id"); // optional Timetable route_id
  const maxResults = url.searchParams.get("max_results") ?? "5";

  if (!stopId) {
    return json(JSON.stringify({ error: "stop_id is required" }), 400);
  }
  if (!ptvConfigured()) {
    console.warn(getTimestamp(), "Timetable API not configured; returning empty departures.");
    return json(JSON.stringify({ departures: [] as Departure[] }));
  }

  const cacheKey = `departures:${stopId}:${routeId ?? ""}:${maxResults}`;
  const cached = cache.get(cacheKey);
  if (cached) return json(cached);

  // Filtering by route uses the /route/{id} path form; otherwise all routes.
  const base = `/v3/departures/route_type/${PTV_TRAM_ROUTE_TYPE}/stop/${stopId}`;
  const path = routeId ? `${base}/route/${routeId}` : base;
  const query = `?max_results=${encodeURIComponent(maxResults)}`;

  try {
    const data = await ptvGet<PtvDeparturesResponse>(`${path}${query}`);
    const departures: Departure[] = (data.departures ?? []).map((d) => ({
      stopId: d.stop_id,
      routeId: d.route_id,
      runRef: d.run_ref,
      directionId: d.direction_id,
      scheduled: d.scheduled_departure_utc,
      // Prefer the real-time estimate; fall back to the scheduled time.
      estimated: d.estimated_departure_utc ?? d.scheduled_departure_utc,
      atPlatform: d.at_platform,
    }));
    const body = JSON.stringify({ departures });
    cache.put(cacheKey, body, CACHE_MS);
    return json(body);
  } catch (error) {
    console.error(getTimestamp(), "Failed to fetch PTV departures.", error);
    return json(JSON.stringify({ departures: [] as Departure[] }));
  }
}
