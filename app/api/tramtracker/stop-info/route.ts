export const dynamic = "force-dynamic";

import { getTramTrackerStopInfo } from "@/app/api/tramtracker";

// Full TramTracker detail for a GTFS stop (accessibility, fare zone, shelter, connecting
// services, …), merged across its StopNo(s), from the offline stop-info blob. null when
// the stop isn't mapped or has no info. The client uses whatever fields it displays.
export async function GET(request: Request) {
  const stopId = new URL(request.url).searchParams.get("stop_id");
  if (!stopId) return Response.json(null);
  return Response.json(await getTramTrackerStopInfo(stopId));
}
