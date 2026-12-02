export const dynamic = "force-dynamic";

import { getRouteSchedules, gzipJson } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";

// First and last departure per route per weekday, and the longest run:
//   GET /api/route-schedules → { [route_id]: { duration, first[7], last[7] } }
// Static for the day (the week's active services), so built once and cached. See RouteSchedule for
// what it deliberately does not say.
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
