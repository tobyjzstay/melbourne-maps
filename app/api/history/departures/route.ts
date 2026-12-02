export const dynamic = "force-dynamic";

import { buildStopDepartures } from "@/app/api/departures/route";

// A stop's departures board as it stood at `?at=`, standing in for /api/departures. The live builder,
// given the instant: the schedule is read against that moment's service day and the TramTracker half
// comes from the archived board scan (archivedStopBoardAt). PTV only answers about now and isn't stored,
// so `source` is never `ptv`: a tram stop replays nearly whole (a full board scan every ~2 minutes), a
// train or bus stop as its timetable alone.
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
