export const dynamic = "force-dynamic";

import { archivedRunAt, sweptTramAt } from "@/app/api/history-sweep";

// One tram's TramTracker run as it stood at `?at=`, standing in for /api/tramtracker/run. Without it a
// frozen map asked the live endpoint, mixing the snapshot's run with tonight's (tram 2006 read 19:55 …
// 20:11 then 00:33). From the snapshot's own sweep, so the panel can't disagree with the marker.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const at = Number(params.get("at"));
  const tramNo = params.get("tram_no");
  const empty = {
    stops: [],
    suffix: "",
    routeNo: "",
    // Unknown, not "down" — see TramTrackerRun.up.
    up: null,
    matchedTripId: null,
    matchedShapeId: null,
    lowFloor: null,
    airConditioned: null,
    destination: null,
    hasDisruption: false,
    hasSpecialEvent: false,
    specialEventMessage: null,
    raw: null,
  };
  if (!Number.isFinite(at) || !tramNo) return Response.json(empty);

  const tram = await sweptTramAt(at, Number(tramNo));
  // The boards did not name this tram at that instant (depot, or between runs).
  if (!tram) return Response.json(empty);

  // Direction from the tram's own run (TramTracker's `Up`, as live reports), not from the sighting:
  // that's inferred from the stop that saw it and null wherever the stop serves both ways (tram 2075 at
  // 20:01 read "down" for a tram TramTracker called up). Null when neither knows.
  const run = archivedRunAt(at, Number(tramNo));

  return Response.json({
    // GTFS stop ids in run order, accumulated as the live sweep does.
    stops: tram.estimates,
    suffix: tram.headBoardRouteNo.replace(/^\d+/, ""),
    routeNo: tram.routeNo,
    up: run?.up ?? tram.up ?? null,
    matchedTripId: tram.tripId,
    matchedShapeId: tram.shapeId,
    lowFloor: tram.lowFloor,
    airConditioned: tram.airConditioned,
    destination: tram.destination || null,
    hasDisruption: tram.hasDisruption,
    hasSpecialEvent: tram.hasSpecialEvent,
    // The live endpoint reads this off the board's message field, which archived board rows don't carry.
    specialEventMessage: null,
    // The archived scan, which the upstream response was reduced from.
    raw: { run, board: null },
  });
}
