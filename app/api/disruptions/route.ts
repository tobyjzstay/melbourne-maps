export const dynamic = "force-dynamic";

import { getServiceAlerts } from "@/app/api/gtfs/servicealerts/feed";
import { getPtvDisruptions } from "@/app/api/gtfs/servicealerts/ptv";
import { gzipJson } from "@/app/api/util";
import { compareDisruptions } from "@/app/lib/disruptions";
import type { Disruption } from "@/types/disruptions";

/**
 * The disruptions informing one selection — a route, a set of stops, or both.
 *
 * ASKED FOR, NOT PUSHED. This text used to be a section of /api/sync: 211 KB on every client's poll,
 * forever, to render a banner on the one route someone had open. /api/sync now carries only which
 * route ids have something active (see SyncSections.disruptions), which is what a filter row and the
 * line hatch need, and this answers the one selection that needs the words.
 *
 * SCOPED SERVER-SIDE, deliberately. The filtering is a handful of set lookups, so doing it here costs
 * nothing and means the wire carries what the panel renders rather than the whole network's worth.
 *
 *   GET /api/disruptions?route_id=3-109&stop_ids=19691,19694
 *
 * `stop_ids` should include a platform's parent_station as well as its own id — rail alerts name the
 * parent station (location_type=1), not the platform. That is the caller's business because only the
 * caller knows which stops its selection stands for.
 *
 * Both sources, unioned: the GTFS-R Service Alerts feed (tram and metro only — the bus and V/Line
 * feeds 403 for our key) and the PTV Timetable API, which covers every mode. Not deduped — they share
 * no identifier and are not one-to-one, and each item carries a `source` so the UI can say which feed
 * it came from.
 *
 * Mode-wide alerts (a route_type and no route_id) are not matched, which is what the client already
 * did: every lookup went through route id or stop id.
 */

/** Current OR upcoming. Planned works are shown in advance, so only fully-past alerts are dropped.
 *
 *  PTV's own `status` outranks its dates: about a tenth of the disruptions it calls "Current" carry a
 *  `to_date` that has already passed (an extended closure whose end date was never revised), and
 *  going by the window alone would drop them while PTV is still advertising them as live. */
function isRelevant(disruption: Disruption, nowSeconds: number): boolean {
  if (disruption.status === "Current") return true;
  if (disruption.activePeriods.length === 0) return true;
  return disruption.activePeriods.some(
    (period) => period.end == null || nowSeconds <= period.end,
  );
}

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
  // Display order — active first, newest first within each group. The same ordering the client's
  // index applied, kept here so every caller gets it without re-sorting.
  matched.sort((a, b) => compareDisruptions(a, b, nowSeconds));
  return gzipJson({ disruptions: matched });
}
