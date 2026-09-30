export const dynamic = "force-dynamic";

import { getTramTrackerRun } from "@/app/api/tramtracker/ws3";
import { sweptTram, sweptTramHeadboard } from "@/app/api/tram-sweep";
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

  // THE SWEEP ANSWERS THIS, where it knows the tram.
  //
  // It asks TramTracker about every roster number every cycle, so by the time a user clicks a tram we
  // already hold that tram's own run — at most SWEEP_TTL_MS old — and calling the same endpoint again
  // for the same tram bought nothing but a round trip in front of the user and a duplicate of a call we
  // had just made. Stops and the trip verdict already came from here; now the rest of it does too.
  //
  // Two things beyond saving the call. The panel is built from exactly the data the MAP is built from,
  // so it cannot describe a tram differently from the marker beside it — the argument the replay
  // endpoint has always made (see app/api/history/tramtracker-run). And the stops are the sweep's
  // ACCUMULATED list, cut to this run, where a single per-tram call is whatever TramTracker felt like
  // returning: for tram 6022 at 15:06 that was a run of 35 stops ending at 14:42, an hour finished.
  //
  // A tram the sweep has never seen still falls through to the live call — that is the case it cannot
  // answer, and it is also the only case that needs the round trip.
  const swept = sweptTram(tramNo);
  const body = swept
    ? {
        stops: swept.estimates,
        // ARE THESE STOPS THE WHOLE RUN, or the handful the boards caught?
        //
        // The timeline reduces its stop list to the stops TramTracker names, which is only safe when
        // TramTracker named them ALL — as the per-tram run endpoint did, listing every stop ahead. The
        // sweep's accumulated estimates are that list while it can capture plans, and a sparse sample of
        // it when it cannot: with ws3 refusing us there is no run endpoint, and a tram's 69-stop journey
        // arrives here as the 17 stops whose boards happened to catch it. The panel cannot tell those
        // apart by looking, so it is told. See the trim in app/information/useTimelineStops.
        planKnown: swept.planKnown,
        // The headboard's variant letter ("58a" → "a"), the same derivation the fleet panel uses.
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
        // The debug panel prints this verbatim. It is the sighting rather than the upstream envelope,
        // which is the honest thing to show: it IS what the answer was built from.
        raw: { sweep: swept },
      }
    : await (async () => {
        const run = await getTramTrackerRun(
          tramNo,
          routeId,
          sweptTramHeadboard(tramNo),
        );
        return {
          stops: run?.stops ?? [],
          // Straight from the run endpoint, which lists the whole run ahead — so its stops ARE the run.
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
  cache.put(key, body, CACHE_MS);
  return Response.json(body);
}
