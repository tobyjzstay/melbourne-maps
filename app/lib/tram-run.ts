import { RouteType, Direction, Route } from "@/types/gtfs";
import type {
  RememberedTram,
  TramSighting,
  UnplacedTram,
} from "@/types/tram-sweep";
import { ShapeMeta } from "../util";
import { getName } from "../filters/format";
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

/** What a physical tram is running, as every surface should read it.
 *
 *  ONE resolver because there were three. The search index merged the sweep with `remembered`, the
 *  search ROW read the sweep alone, and the fleet panel read the sweep then asked TramTracker itself —
 *  so tram 6003 was "N/A" in the list and "route 11" in the panel it opened, and neither was wrong by
 *  its own rules. These are the rules, in one place:
 *
 *   1. THE SWEEP places the tram ⇒ its answer, whole. Route, the headboard's variant suffix, its stated
 *      direction, and the destination the boards gave it.
 *   2. NO BOARD DESTINATION but a stated direction ⇒ the representative variant's headsign for that
 *      route + direction (findTramRun). A tram the sweep found off its own run carries no destination at
 *      all — that is a board field — and naming the run is what the panel already did for the same tram
 *      while the row beside it read "96 · N/A". Never without a direction: `up` is null when a board saw
 *      the tram at a stop serving both ways, and guessing there names the opposite terminus.
 *   3. A TRAM TRAMTRACKER NAMES BUT WON'T PLACE ⇒ identity, rendered like any other route. TramTracker answered about the
 *      tram, but with a run it has finished (or not started), so there is a claim about WHAT it is and
 *      none about where. Tram 6080 at 20:29 is the case, and TramTracker's own app showed that same
 *      13:17 run, so the staleness is upstream's rather than ours. It reads exactly like rule 1 — route,
 *      variant, and the representative variant's headsign — because that is what was asked for; the one
 *      thing it may NOT do is place the tram, which the callers enforce off `from`/`staleSince` (no
 *      marker, no leg, no timeline). Nothing renders `staleSince` today; it is kept because it is the
 *      only record of HOW out of date the claim is.
 *
 *      A tram TramTracker says NOTHING about has no such claim — an empty answer has no times to be out
 *      of sync — so it is not in this rule and stays unknown (tram 6003).
 *   4. REMEMBERED is consulted ONLY when something else is already placing the tram (`placed`) — a
 *      GTFS-R vehicle, say. It then supplies the variant and destination a trip can't state, which is
 *      what keeps one tram from reading "96d" in the panel and "96a" on the map. It may never conjure a
 *      route on its own: those sightings are kept indefinitely (median age 72 min, up to 2h+), so for a
 *      tram nothing is placing they are last-seen-today, not where-it-is-now. Same rule the server's
 *      getTramTrackerRun applies to the same store — see `describesNow` there.
 *   5. Nothing ⇒ null. The caller renders N/A, or (the panel) asks TramTracker about this one tram.
 *      Asking is a request, not a lookup, so it stays with the caller that can await it. */
export type TramRunIdentity = {
  destination: string;
  /** Which rule above answered, for the caller that wants to weigh it. */
  from: "remembered" | "sweep" | "unplaced";
  routeNo: string;
  /** For `from: "unplaced"`, when the run the identity came from ended — null when there was no run at
   *  all (an empty answer carries no times). Nothing renders it today; it is kept because it is the only
   *  record of HOW out of date such a claim is. */
  staleSince: string | null;
  suffix: string;
  up: boolean | null;
};

export function tramRunIdentity(
  vehicleId: string,
  live: {
    byFleet: Map<string, TramSighting>;
    remembered: Map<string, RememberedTram>;
    unplaced: Map<string, UnplacedTram>;
  },
  context: {
    /** True when another source already has this tram on the map, which is what licenses rule 4. */
    placed?: boolean;
    routeMap: Map<string, Route> | null;
    shapeMetaMap: Map<string, ShapeMeta> | null;
  },
): TramRunIdentity | null {
  const { placed = false, routeMap, shapeMetaMap } = context;
  const headboardSuffix = (headboard: string) => headboard.replace(/^\d+/, "");
  const sighting = live.byFleet.get(vehicleId);
  if (sighting)
    return {
      from: "sweep",
      staleSince: null,
      routeNo: sighting.routeNo,
      suffix: headboardSuffix(sighting.headBoardRouteNo),
      up: sighting.up,
      destination:
        sighting.destination ||
        runHeadsign(sighting.routeNo, sighting.up, routeMap, shapeMetaMap),
    };
  const unplaced = live.unplaced.get(vehicleId);
  if (unplaced && unplaced.routeNo)
    return {
      from: "unplaced",
      staleSince: unplaced.endedAt,
      routeNo: unplaced.routeNo,
      suffix: headboardSuffix(unplaced.headBoardRouteNo),
      up: unplaced.up,
      // Named by the same rule as rule 2, so the row reads like a normal one.
      destination: runHeadsign(
        unplaced.routeNo,
        unplaced.up,
        routeMap,
        shapeMetaMap,
      ),
    };
  if (!placed) return null;
  const remembered = live.remembered.get(vehicleId);
  return remembered
    ? {
        from: "remembered",
        staleSince: null,
        routeNo: remembered.routeNo,
        suffix: headboardSuffix(remembered.headBoardRouteNo),
        up: null,
        destination: remembered.destination,
      }
    : null;
}

/** The representative variant's headsign for a route + direction, tram-formatted. "" when there is no
 *  direction to pick a variant with, or no variant to pick. */
function runHeadsign(
  routeNo: string,
  up: boolean | null,
  routeMap: Map<string, Route> | null,
  shapeMetaMap: Map<string, ShapeMeta> | null,
): string {
  if (up == null) return "";
  const headsign = findTramRun(routeNo, up, routeMap, shapeMetaMap)?.meta
    .headsign;
  // getName strips the " - Stop D123" tail tram headsigns carry.
  return headsign ? getName(RouteType.Tram, headsign) : "";
}
