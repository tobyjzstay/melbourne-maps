export const dynamic = "force-dynamic";

import { getTramTrackerRun } from "@/app/api/tramtracker";
import { sweptTramHeadboard } from "@/app/api/tram-sweep";
import cache from "memory-cache";

// Predicted arrival (ISO UTC) at each upcoming GTFS stop for a physical tram, from
// TramTracker (Yarra Trams). `tram_no` is the fleet number = GTFS-RT vehicle.id.
// The client overlays these onto the selected tram's stop timeline. Cached 20s.
const CACHE_MS = 20_000;

export async function GET(request: Request) {
  const p = new URL(request.url).searchParams;
  const tramNo = p.get("tram_no");
  const routeId = p.get("route_id");
  if (!tramNo)
    return Response.json({ stops: [], suffix: "", routeNo: "", up: false });

  // Keyed by tram + route so the variant match (route-dependent) isn't served for the wrong route.
  const key = `tramtracker:run:${tramNo}:${routeId ?? ""}`;
  const cached = cache.get(key) as { stops: unknown; suffix: string } | null;
  if (cached) return Response.json(cached);

  const run = await getTramTrackerRun(
    tramNo,
    routeId,
    sweptTramHeadboard(tramNo),
  );
  const body = {
    stops: run?.stops ?? [],
    suffix: run?.suffix ?? "",
    routeNo: run?.routeNo ?? "",
    up: run?.up ?? false,
    matchedTripId: run?.matchedTripId ?? null,
    matchedShapeId: run?.matchedShapeId ?? null,
    // Live per-vehicle low-floor / air-con (from the stop board) + raw upstream JSON for the debug panel.
    lowFloor: run?.lowFloor ?? null,
    airConditioned: run?.airConditioned ?? null,
    // The tram's headboard destination — titles the panel for a tram with no GTFS trip.
    destination: run?.destination ?? null,
    // Live service-alert flags (disruption ranks higher than special event).
    hasDisruption: run?.hasDisruption ?? false,
    hasSpecialEvent: run?.hasSpecialEvent ?? false,
    specialEventMessage: run?.specialEventMessage ?? null,
    raw: run?.raw ?? null,
  };
  cache.put(key, body, CACHE_MS);
  return Response.json(body);
}
