export const dynamic = "force-dynamic";

import { buildStopTimes, getVariantStops } from "@/app/api/util";
import type { StopTime } from "@/types/stop-time";

// The app's own stop_times endpoint — a trip's scheduled calls, in order.
//
//   GET /api/stop-times?trip_id=X      that trip's calls, with the stations it runs past (`skipped`)
//   GET /api/stop-times?shape_id=a,b   ONE ordered list for a merged variant: every pattern's stops
//                                      in physical order, so the timeline shows them all as served
//                                      rather than greying an express member's skips
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;

  const shapeIds = (params.get("shape_id") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (shapeIds.length) {
    return Response.json(
      getVariantStops(shapeIds).map((row): StopTime => ({
        stopId: row.stop_id,
        sequence: row.stop_sequence,
      })),
    );
  }

  return Response.json(buildStopTimes(request));
}
