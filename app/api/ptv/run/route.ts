import { registerCache } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import { getGtfsTripContext, getRouteRunContext } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import { RunPattern } from "@/types/runpattern";
import { cache } from "@/app/api/shared-cache";
import { putBounded } from "../../bounded-cache";
import { gtfsToPtvRouteType, ptvConfigured } from "../../ptv";
import { resolveRunPattern } from "../../runpattern";

// Real-time stopping pattern for a GTFS trip_id + service date; the GTFS→PTV
// bridge happens server-side. Estimates update as the run progresses, so each run
// is cached for 20s.
const CACHE_MS = 20_000;
/** A lookup with no answer (unknown trip, no matching run, PTV down) is remembered this long. */
const MISS_CACHE_MS = 60_000;
/** Past this the panel falls back to the schedule: the lookup is up to seven sequential PTV calls. */
const DEADLINE_MS = 12_000;
const NO_PATTERN = JSON.stringify({ pattern: null });

const timeout = (ms: number) =>
  new Promise<null>((resolve) => setTimeout(resolve, ms, null).unref?.());

const json = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

export async function GET(request: Request) {
  const url = new URL(request.url);
  const tripId = url.searchParams.get("trip_id");
  const date = url.searchParams.get("date"); // YYYYMMDD service date from GTFS-R
  // For live trips absent from the static feed (V/Line regional): the realtime
  // route_id + run start time are enough to bridge to PTV.
  const routeId = url.searchParams.get("route_id");
  const startTime = url.searchParams.get("start_time");

  if (!tripId || !date || !/^\d{8}$/.test(date)) {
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
    if (!ctx) return json(NO_PATTERN);

    const pattern: RunPattern | null = await Promise.race([
      resolveRunPattern({
        routeNumber: ctx.routeNumber,
        headsign: ctx.headsign,
        startDate: date,
        startTime: ctx.startTime,
        ptvRouteType: gtfsToPtvRouteType(ctx.routeType),
        originPtvId: ctx.originPtvId,
        schedule: ctx.schedule,
      }),
      timeout(DEADLINE_MS),
    ]);
    const body = JSON.stringify({ pattern });
    putBounded(
      "ptv:run",
      cacheKey,
      body,
      pattern ? CACHE_MS : MISS_CACHE_MS,
      2_000,
    );
    return json(body);
  } catch (error) {
    console.error(
      getTimestamp(),
      "Failed to resolve PTV run pattern for trip",
      tripId,
      (error as Error)?.message ?? error,
    );
    putBounded("ptv:run", cacheKey, NO_PATTERN, MISS_CACHE_MS, 2_000);
    return json(NO_PATTERN);
  }
}

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  cache.clear();
});

// Sizes for /api/debug/memory.
registerCache("ptv/run", cache);
