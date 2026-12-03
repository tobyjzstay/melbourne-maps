export const dynamic = "force-dynamic";

import { registerCache } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import { getTramTrackerRun } from "@/app/api/tramtracker/ws3";
import { once, takeRequestBudget } from "@/app/api/tramtracker/request-budget";
import { sweptTram, sweptTramHeadboard } from "@/app/api/tram-sweep";
import { getRouteIdSet } from "@/app/api/util";
import { getFleet } from "@/app/lib/fleet";
import { RouteType } from "@/types/gtfs";
import { cache } from "@/app/api/shared-cache";

// Predicted arrival (ISO UTC) at each upcoming GTFS stop for a physical tram, overlaid on the
// selected tram's stop timeline. `tram_no` is the fleet number (= GTFS-R vehicle.id).
const CACHE_MS = 20_000;

export async function GET(request: Request) {
  const p = new URL(request.url).searchParams;
  const tramNo = p.get("tram_no");
  // Only real trams and routes reach the cache key and the upstream.
  const asked = p.get("route_id");
  const routeId = asked && getRouteIdSet().has(asked) ? asked : null;
  if (!tramNo || !getFleet(RouteType.Tram, tramNo))
    return Response.json({ stops: [], suffix: "", routeNo: "", up: null });

  // Keyed by route too: the variant match depends on it.
  const key = `tramtracker:run:${tramNo}:${routeId ?? ""}`;
  const cached = cache.get(key) as { stops: unknown; suffix: string } | null;
  if (cached) return Response.json(cached);
  return Response.json(await once(key, () => buildRun(key, tramNo, routeId)));
}

async function buildRun(key: string, tramNo: string, routeId: string | null) {
  // The sweep answers this where it knows the tram: it already asks about every roster number each
  // cycle, so the panel is built from the same data as the map marker, and gets the sweep's
  // accumulated stops cut to this run rather than whatever one per-tram call returns (tram 6022 at
  // 15:06: a run ending at 14:42). A tram the sweep has never seen falls through to the live call.
  const swept = sweptTram(tramNo);
  const body = swept
    ? {
        stops: swept.estimates,
        // Whether these stops are the whole run or the handful the boards caught. The timeline
        // trims its stop list to TramTracker's (see app/information/useTimelineStops), which is
        // only safe when TramTracker named them all; without the run endpoint a 69-stop journey can
        // arrive as 17 board sightings.
        planKnown: swept.planKnown,
        // The headboard's variant letter ("58a" → "a").
        suffix: swept.headBoardRouteNo.replace(/^\d+/, ""),
        routeNo: swept.routeNo,
        up: swept.up,
        matchedTripId: swept.tripId,
        matchedShapeId: swept.shapeId,
        lowFloor: swept.lowFloor,
        airConditioned: swept.airConditioned,
        destination: swept.destination || null,
        hasDisruption: swept.hasDisruption,
        hasSpecialEvent: swept.hasSpecialEvent,
        specialEventMessage: swept.specialEventMessage,
        // Printed verbatim by the debug panel: the sighting the answer was built from.
        raw: { sweep: swept },
      }
    : await (async () => {
        // Two upstream calls; past the budget, answer empty and uncached so the next poll retries.
        if (!takeRequestBudget(2)) return null;
        const run = await getTramTrackerRun(
          tramNo,
          routeId,
          sweptTramHeadboard(tramNo),
        );
        return {
          stops: run?.stops ?? [],
          // The run endpoint lists the whole run ahead.
          planKnown: (run?.stops.length ?? 0) > 0,
          suffix: run?.suffix ?? "",
          routeNo: run?.routeNo ?? "",
          up: run?.up ?? null,
          matchedTripId: run?.matchedTripId ?? null,
          matchedShapeId: run?.matchedShapeId ?? null,
          lowFloor: run?.lowFloor ?? null,
          airConditioned: run?.airConditioned ?? null,
          destination: run?.destination ?? null,
          hasDisruption: run?.hasDisruption ?? false,
          hasSpecialEvent: run?.hasSpecialEvent ?? false,
          specialEventMessage: run?.specialEventMessage ?? null,
          raw: run?.raw ?? null,
        };
      })();
  if (!body) return { stops: [], suffix: "", routeNo: "", up: null };
  cache.put(key, body, CACHE_MS);
  return body;
}

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  cache.clear();
});

// Sizes for /api/debug/memory.
registerCache("tramtracker/run", cache);
