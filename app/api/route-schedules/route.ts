export const dynamic = "force-dynamic";

import { getRouteSchedules, gzipJson } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";

// When each route runs: first and last departure per weekday, and the longest run.
//
//   GET /api/route-schedules → { [route_id]: { duration, first[7], last[7] } }
//
// What the filter list's per-route status dot is computed from. Static for the day — the departures
// are the week's active services — so it is built once and cached like everything else derived from
// the store. See RouteSchedule for what it deliberately does not say.
export async function GET(request: Request) {
  const schedules = await getRouteSchedules();
  console.info(
    getTimestamp(),
    request.method,
    200,
    request.url,
    `(${Object.keys(schedules).length} routes)`,
  );
  return gzipJson(schedules);
}
