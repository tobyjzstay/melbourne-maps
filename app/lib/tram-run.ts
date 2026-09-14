import { RouteType, Direction, Route } from "@/types/gtfs";
import { ShapeMeta } from "../util";
import { getRouteCode } from "./routes";
import { routeRepScore } from "./variants";

// The scheduled pattern a physical tram is running, from the route number + direction TramTracker
// reports for it: the busiest "main" shape of that route in that direction. A representative pattern,
// not the tram's exact variant — TramTracker's live stops refine it afterwards (see
// applyTramTrackerPattern), marking the ones this run doesn't serve.
//
// Shared by the fleet panel (which uses it to hand a located tram to the info panel) and the info panel
// itself (which re-derives it when the tram turns around onto its next run).
export function findTramRun(
  routeNo: string,
  up: boolean,
  routeMap: Map<string, Route> | null,
  shapeMetaMap: Map<string, ShapeMeta> | null,
): { meta: ShapeMeta; routeId: string; shapeId: string } | null {
  if (!routeNo || !routeMap || !shapeMetaMap) return null;
  const dir = up ? Direction.Inbound : Direction.Outbound;
  let best: { meta: ShapeMeta; routeId: string; shapeId: string } | null = null;
  let bestScore = -1;
  for (const [shapeId, meta] of shapeMetaMap) {
    if (meta.direction !== dir) continue;
    const route = routeMap.get(meta.route_id);
    if (!route || route.route_type !== RouteType.Tram) continue;
    if ((getRouteCode(route) ?? "") !== routeNo) continue;
    const score = routeRepScore(meta);
    if (score > bestScore) {
      bestScore = score;
      best = { routeId: meta.route_id, shapeId, meta };
    }
  }
  return best;
}
