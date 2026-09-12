import { getGtfsTripContext, getRouteRunContext } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import { RunPattern } from "@/types/runpattern";
import cache from "memory-cache";
import { gtfsToPtvRouteType, ptvConfigured } from "../../ptv";
import { resolveRunPattern } from "../../runpattern";

// Real-time stopping pattern resolved from a GTFS trip_id + service date.
// The GTFS→PTV bridge (route number, headsign, start time) is performed
// server-side so callers only need the trip_id they already have.
// Estimates update as the tram runs, so cache each run for 20s.
const CACHE_MS = 20_000;

const json = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

export async function GET(request: Request) {
  const url = new URL(request.url);
  const tripId = url.searchParams.get("trip_id");
  const date = url.searchParams.get("date"); // YYYYMMDD service date from GTFS-R
  // Fallback context for live trips absent from the static feed (V/Line regional):
  // the realtime feed's route_id + run start time are enough to bridge to PTV.
  const routeId = url.searchParams.get("route_id");
  const startTime = url.searchParams.get("start_time");

  if (!tripId || !date) {
    return json(
      JSON.stringify({ error: "trip_id and date are required" }),
      400,
    );
  }
  if (!ptvConfigured()) {
    return json(JSON.stringify({ pattern: null }));
  }

  const cacheKey = `ptv:run:${tripId}:${date}`;
  const cached = cache.get(cacheKey) as string | null;
  if (cached) return json(cached);

  try {
    const ctx =
      (await getGtfsTripContext(tripId)) ??
      (routeId && startTime ? getRouteRunContext(routeId, startTime) : null);
    if (!ctx) return json(JSON.stringify({ pattern: null }));

    const pattern: RunPattern | null = await resolveRunPattern({
      routeNumber: ctx.routeNumber,
      headsign: ctx.headsign,
      startDate: date,
      startTime: ctx.startTime,
      ptvRouteType: gtfsToPtvRouteType(ctx.routeType),
      originPtvId: ctx.originPtvId,
      schedule: ctx.schedule,
    });
    const body = JSON.stringify({ pattern });
    cache.put(cacheKey, body, CACHE_MS);
    return json(body);
  } catch (error) {
    console.error(
      getTimestamp(),
      "Failed to resolve PTV run pattern for trip",
      tripId,
      error,
    );
    return json(JSON.stringify({ pattern: null }));
  }
}
