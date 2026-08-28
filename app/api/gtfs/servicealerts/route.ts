export const dynamic = "force-dynamic";

import { ServiceAlertsResponse } from "@/types/disruptions";
import { getServiceAlerts } from "./feed";
import { getPtvDisruptions } from "./ptv";

// Disruptions across all modes, from BOTH sources — the GTFS-R Service Alerts feed (./feed.ts, tram and
// metro only; the bus and V/Line feeds 403 for our key) and the PTV Timetable API (./ptv.ts, every mode).
// The client indexes them by route_id / stop_id to flag affected services.
//
// The two are unioned, not deduped: they share no identifier and aren't one-to-one (see ./ptv.ts). Items
// carry a `source` so the UI can label which feed each came from. Empty array when neither is configured.
export async function GET() {
  const [alerts, ptv] = await Promise.all([
    getServiceAlerts(),
    getPtvDisruptions(),
  ]);
  return Response.json({
    disruptions: [...alerts, ...ptv],
  } satisfies ServiceAlertsResponse);
}
