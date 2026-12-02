export const dynamic = "force-dynamic";

import { getStopRecords, getStopsData } from "@/app/api/util";
import {
  resolveConnections,
  ttStopForGtfsStopId,
} from "@/app/api/tramtracker/ws3";

//   GET /api/stops                → every stop the map draws and search matches on (getStopsData)
//   GET /api/stops?stop_id=11215  → those stops in full (comma-separated), TramTracker's record
//                                   included; unknown ids are absent
//
// The detail half is assembled here rather than in util: TramTracker's client imports util, so util
// cannot import it back.
export async function GET(request: Request) {
  const idParam = new URL(request.url).searchParams.get("stop_id");
  if (idParam == null) return getStopsData(request);

  const ids = idParam
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const records = getStopRecords(ids);
  // Merged across the StopNo(s) behind the stop. Null for every stop no tram serves (most of them).
  const detailed = await Promise.all(
    records.map(async (stop) => {
      const tramTracker = await ttStopForGtfsStopId(stop.id);
      // Resolved server-side: turning "109,11,12,48" into route_ids needs the route tables.
      return {
        ...stop,
        tramTracker,
        connections: resolveConnections(tramTracker),
      };
    }),
  );
  return Response.json(detailed);
}
