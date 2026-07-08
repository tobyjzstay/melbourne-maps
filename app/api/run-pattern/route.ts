import { getTimestamp } from "@/app/util";
import { RunPattern } from "@/types/runpattern";
import cache from "memory-cache";
import { ptvConfigured } from "../ptv";
import { resolveRunPattern } from "../runpattern";

// Real-time stopping pattern for a live tram's run. Estimates update as the
// tram runs, so cache each run for 20s.
const CACHE_MS = 20_000;

const json = (body: BodyInit, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "application/json" } });

export async function GET(request: Request) {
  const url = new URL(request.url);
  const routeNumber = url.searchParams.get("route");
  const headsign = url.searchParams.get("headsign") ?? "";
  const startDate = url.searchParams.get("start_date");
  const startTime = url.searchParams.get("start_time");

  if (!routeNumber || !startDate || !startTime) {
    return json(JSON.stringify({ error: "route, start_date and start_time are required" }), 400);
  }
  if (!ptvConfigured()) {
    return json(JSON.stringify({ pattern: null }));
  }

  const cacheKey = `run-pattern:${routeNumber}:${startDate}:${startTime}:${headsign}`;
  const cached = cache.get(cacheKey);
  if (cached) return json(cached);

  try {
    const pattern: RunPattern | null = await resolveRunPattern({
      routeNumber,
      headsign,
      startDate,
      startTime,
    });
    const body = JSON.stringify({ pattern });
    cache.put(cacheKey, body, CACHE_MS);
    return json(body);
  } catch (error) {
    console.error(getTimestamp(), "Failed to resolve run pattern.", error);
    return json(JSON.stringify({ pattern: null }));
  }
}
