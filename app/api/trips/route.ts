export const dynamic = "force-dynamic";

import { buildTrips } from "@/app/api/util";

// The app's own trips endpoint — see buildTrips.
//
//   GET /api/trips?trip_id=a,b,c   those trips
//   GET /api/trips?block_id=X      a vehicle's run chain
//   GET /api/trips?route_id=X      what is running on a route today (bounded to the service day)
//   GET /api/trips?shape_id=a,b    the trips running those shapes
//
// A trip's scheduled CALLS are their own resource, at /api/stop-times — stop_times is a GTFS entity in
// its own right, like stops and routes, and naming it after the thing it is beats a flag on this one.
//
// GET throughout, including the batch lookups that used to be POSTs: see buildTrips for why the id
// lists that forced that are no longer large, and app/util.ts for the chunking that keeps it true.
export async function GET(request: Request) {
  return Response.json(await buildTrips(request));
}
