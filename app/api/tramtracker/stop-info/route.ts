export const dynamic = "force-dynamic";

import {
  getTramTrackerStopInfo,
  getTramTrackerStopInfoByNo,
} from "@/app/api/tramtracker/ws3";

// Full TramTracker detail for a GTFS stop (accessibility, fare zone, shelter, connecting
// services, …), merged across its StopNo(s), from the offline stop-info blob. null when
// the stop isn't mapped or has no info. The client uses whatever fields it displays.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  // `stop_no` is TramTracker's own id, for a stop the bridge has no GTFS id for — the debug overlay's
  // case. Everything this returns is TramTracker's either way; the GTFS id is only ever a way to find
  // the StopNo behind it.
  const stopNo = Number(params.get("stop_no"));
  if (stopNo) return Response.json(await getTramTrackerStopInfoByNo(stopNo));
  const stopId = params.get("stop_id");
  if (!stopId) return Response.json(null);
  return Response.json(await getTramTrackerStopInfo(stopId));
}
