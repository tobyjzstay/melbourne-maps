export const dynamic = "force-dynamic";

import { getServiceAlerts } from "@/app/api/gtfs/servicealerts/feed";
import { getPtvDisruptions } from "@/app/api/gtfs/servicealerts/ptv";
import { gzipJson } from "@/app/api/util";
import { compareDisruptions } from "@/app/lib/disruptions";
import type { Disruption } from "@/types/disruptions";

/** Current or upcoming: planned works are shown in advance, so only fully-past alerts are dropped.
 *
 *  PTV's own `status` outranks its dates: about a tenth of its "Current" disruptions carry a passed
 *  `to_date` (an extended closure never revised). */
function isRelevant(disruption: Disruption, nowSeconds: number): boolean {
  if (disruption.status === "Current") return true;
  if (disruption.activePeriods.length === 0) return true;
  return disruption.activePeriods.some(
    (period) => period.end == null || nowSeconds <= period.end,
  );
}

/**
 * The disruptions for one selection (a route, a set of stops, or both), asked for rather than pushed:
 * /api/sync used to carry all of it (211 KB per poll) and now carries only which route ids have
 * something active. Scoped server-side so the wire carries what the panel renders.
 *
 *  GET /api/disruptions?route_id=3-109&stop_ids=19691,19694
 *
 * `stop_ids` should include a platform's parent_station: rail alerts name the parent station
 * (location_type=1), not the platform.
 *
 * Both sources unioned (GTFS-R alerts, tram and metro only; the PTV Timetable API, every mode), not
 * deduped: they share no identifier, so each item carries a `source`. Mode-wide alerts (a route_type
 * and no route_id) are not matched.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const routeId = searchParams.get("route_id");
  const stopIds = new Set(
    (searchParams.get("stop_ids") ?? "")
      .split(",")
      .map((stopId) => stopId.trim())
      .filter(Boolean),
  );
  if (!routeId && stopIds.size === 0)
    return gzipJson({ disruptions: [] as Disruption[] });

  const [alerts, ptv] = await Promise.all([
    getServiceAlerts(),
    getPtvDisruptions(),
  ]);
  const nowSeconds = Math.floor(Date.now() / 1000);
  const matched = [...alerts, ...ptv].filter(
    (disruption) =>
      isRelevant(disruption, nowSeconds) &&
      ((routeId != null && disruption.routeIds.includes(routeId)) ||
        disruption.stopIds.some((stopId) => stopIds.has(stopId))),
  );
  // Active first, newest first within each group.
  matched.sort((a, b) => compareDisruptions(a, b, nowSeconds));
  return gzipJson({ disruptions: matched });
}
