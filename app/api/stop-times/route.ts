export const dynamic = "force-dynamic";

import { droppedShapeStops, droppedTripStops } from "@/app/api/gtfs-layers";
import { buildStopTimes, getVariantStops } from "@/app/api/util";
import type { StopTime } from "@/types/stop-time";

// The app's own stop_times endpoint — a trip's scheduled calls, in order.
//
//   GET /api/stop-times?trip_id=X      that trip's calls, with the stations it runs past (`skipped`)
//   GET /api/stop-times?shape_id=a,b   ONE ordered list for a merged variant: every pattern's stops
//                                      in physical order, so the timeline shows them all as served
//                                      rather than greying an express member's skips
//
// THE ARCHIVE FALLBACKS ARE COMPOSED HERE, not in util, because util cannot import the layered store
// (gtfs-layers imports util). Same arrangement as /api/stops and /api/trips.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;

  const shapeIds = (params.get("shape_id") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (shapeIds.length) {
    const live = getVariantStops(shapeIds);
    // A shape the CURRENT feed no longer draws has no stop_times, so the timeline would lay out
    // nothing. All or nothing per request, deliberately: a variant's shapes are either the live feed's
    // or an archived layer's, never a mixture, and merging two stores' sequences would interleave two
    // versions of the same route.
    const rows = live.length > 0 ? live : droppedShapeStops(shapeIds);
    return Response.json(
      rows.map(
        (row): StopTime => ({ stopId: row.stop_id, sequence: row.stop_sequence }),
      ),
    );
  }

  const calls = buildStopTimes(request);
  if (calls.length > 0) return Response.json(calls);
  // An ARCHIVED trip has no stop_times in the live store, so its journey is read from the layered one.
  // Checked by result rather than by asking twice: an empty answer IS the signal that the current feed
  // has never heard of this trip.
  const tripId = params.get("trip_id");
  return Response.json(
    tripId
      ? droppedTripStops(tripId).map(
          (row): StopTime => ({
            stopId: row.stop_id,
            sequence: row.stop_sequence,
          }),
        )
      : [],
  );
}
