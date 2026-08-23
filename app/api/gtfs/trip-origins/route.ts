export const dynamic = "force-dynamic";

import { getTripOrigins } from "@/app/api/util";

// Real GTFS origin (first-stop time on today's service day) + scheduled/unscheduled status for a batch of
// trip_ids. POSTed because the id list can be large (many live vehicles). Used by the Services board to
// place a live off-schedule run at its true origin rather than the unreliable realtime start_time.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    trip_ids?: unknown;
  } | null;
  const ids = Array.isArray(body?.trip_ids)
    ? body.trip_ids.filter(
        (x): x is string => typeof x === "string" && x.length > 0,
      )
    : [];
  return Response.json(getTripOrigins(ids));
}
