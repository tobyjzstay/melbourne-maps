export const dynamic = "force-dynamic";

import { archivedRunAt, sweptTramAt } from "@/app/api/history-sweep";

// One tram's TramTracker run as it stood at `?at=`, standing in for /api/tramtracker/run.
//
// This is the endpoint whose absence was most visible. Frozen at 20:01 last night, selecting a tram
// still asked the LIVE per-tram endpoint what it was doing — so its stop timeline showed the snapshot's
// run for the stops behind it and TONIGHT's run for the stops ahead. Tram 2006 read 19:55 … 20:11 and
// then jumped to 00:33: one vehicle, two runs, four hours apart, in one list.
//
// Answered out of the snapshot's own sweep rather than re-deriving from the archived frames, so a tram's
// panel cannot disagree with the marker and the dot beside it about what it is running.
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
  // The boards did not name this tram at that instant — it was in the depot, or between runs where
  // nothing could see it. An empty run, not an error.
  if (!tram) return Response.json(empty);

  // Direction from the tram's OWN run, which is what the live endpoint reports (TramTracker's `Up`),
  // not from the sighting. The sighting's direction is inferred from the stop that saw it and is null
  // wherever that stop serves both ways — tram 2075 at 20:01 was seen from one of those, so reporting
  // the sighting's direction sent the panel a "down" for a tram TramTracker itself called up. Null when
  // neither knows: an unstated direction must not read as a stated one.
  const run = archivedRunAt(at, Number(tramNo));

  return Response.json({
    // Already GTFS stop ids in run order, accumulated the same way the live sweep accumulates them.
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
    // The live endpoint reads this off the stop board's message field, which the archived board rows
    // don't carry — the flag above survives, the wording doesn't.
    specialEventMessage: null,
    // The debug panel prints the upstream JSON; here that is the archived scan, which is what the
    // upstream response was reduced from.
    raw: { run, board: null },
  });
}
