export const dynamic = "force-dynamic";

import { getTramTrackerRun } from "@/app/api/tramtracker";
import cache from "memory-cache";

// Predicted arrival (ISO UTC) at each upcoming GTFS stop for a physical tram, from
// TramTracker (Yarra Trams). `tram_no` is the fleet number = GTFS-RT vehicle.id.
// The client overlays these onto the selected tram's stop timeline. Cached 20s.
const CACHE_MS = 20_000;

export async function GET(request: Request) {
  const tramNo = new URL(request.url).searchParams.get("tram_no");
  if (!tramNo)
    return Response.json({ stops: [], suffix: "", routeNo: "", up: false });

  const key = `tramtracker:run:${tramNo}`;
  const cached = cache.get(key) as { stops: unknown; suffix: string } | null;
  if (cached) return Response.json(cached);

  const run = await getTramTrackerRun(tramNo);
  const body = {
    stops: run?.stops ?? [],
    suffix: run?.suffix ?? "",
    routeNo: run?.routeNo ?? "",
    up: run?.up ?? false,
  };
  cache.put(key, body, CACHE_MS);
  return Response.json(body);
}
