export const dynamic = "force-dynamic";

import { getTramTrackerRun } from "@/app/api/tramtracker";
import {
  sweptTramAssignment,
  sweptTramEstimates,
  sweptTramHeadboard,
} from "@/app/api/tram-sweep";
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
    return Response.json({ stops: [], suffix: "", routeNo: "", up: null });

  // Keyed by tram + route so the variant match (route-dependent) isn't served for the wrong route.
  const key = `tramtracker:run:${tramNo}:${routeId ?? ""}`;
  const cached = cache.get(key) as { stops: unknown; suffix: string } | null;
  if (cached) return Response.json(cached);

  const run = await getTramTrackerRun(
    tramNo,
    routeId,
    sweptTramHeadboard(tramNo),
  );
  // The SWEEP's accumulated stops where it has them, the per-tram call's otherwise. Two reasons, and the
  // replay endpoint already works this way (see app/api/history/tramtracker-run):
  //
  //  · They are the same stops the map's markers and status dots are built from, so the panel cannot
  //    describe a tram differently from the marker beside it.
  //  · They are accumulated over the run and cut to it, where a single per-tram call is whatever
  //    TramTracker felt like returning — for tram 6022 at 15:06 that was a run of 35 stops ending at
  //    14:42, an hour finished, which the timeline then overlaid instead of the tram's real position.
  const swept = sweptTramEstimates(tramNo);
  // And the sweep's TRIP verdict, for the same reason. Where it knows the tram its answer wins outright,
  // including "no trip" — otherwise the client re-acquires the representative trip this endpoint offers
  // for shape recovery and prints its schedule as if it were the run's. See sweptTramAssignment.
  const assigned = sweptTramAssignment(tramNo);
  const body = {
    stops: swept ?? run?.stops ?? [],
    suffix: run?.suffix ?? "",
    routeNo: run?.routeNo ?? "",
    up: run?.up ?? null,
    matchedTripId: assigned ? assigned.tripId : (run?.matchedTripId ?? null),
    matchedShapeId: assigned
      ? (assigned.shapeId ?? run?.matchedShapeId ?? null)
      : (run?.matchedShapeId ?? null),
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
