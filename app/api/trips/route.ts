export const dynamic = "force-dynamic";

import { buildTrips } from "@/app/api/util";

// The app's own trips endpoint — see buildTrips.
//
//   GET /api/trips?trip_id=a,b,c   those trips
//   GET /api/trips?block_id=X      a vehicle's run chain
//   GET /api/trips?route_id=X      what is running on a route today (bounded to the service day)
//   GET /api/trips?shape_id=a,b    the trips running those shapes
//
// A trip's scheduled calls are their own resource, at /api/stop-times. GET throughout: the client
// chunks id lists to stay under URL limits (app/util.ts).
export async function GET(request: Request) {
  return Response.json(await buildTrips(request));
}
