export const dynamic = "force-dynamic";

import { buildStopDepartures } from "@/app/api/departures/route";

// A stop's departures board as it stood at `?at=`, standing in for /api/departures.
//
// The same builder as the live board, given the instant: the GTFS schedule is read against that moment's
// service day, and the TramTracker half comes out of the archived board scan instead of the wire (see
// archivedStopBoardAt). PTV is the one thing that cannot follow — its API only answers about now and none
// of it is stored — so a replayed board carries no PTV estimates and its `source` says `tramtracker` or
// `schedule`, never `ptv`.
//
// What that means per mode: a TRAM stop replays nearly whole, because the archive holds a full-network
// board scan every ~2 minutes and the sweep's plans on top of it. A train or bus stop replays as its
// timetable alone — correct, but with no estimates and no live platform.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const at = Number(params.get("at"));
  const stopId = params.get("stop_id");
  if (!stopId)
    return Response.json({ error: "stop_id is required" }, { status: 400 });
  if (!Number.isFinite(at))
    return Response.json({ error: "at must be epoch ms" }, { status: 400 });

  const windowMin = Number(params.get("window") ?? 120) || 120;
  const limit = Number(params.get("limit") ?? 100) || 100;
  return Response.json(
    await buildStopDepartures(stopId, { windowMin, limit, at }),
  );
}
