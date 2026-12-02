import type { Route } from "@/types/route";
import type { ShapeDetail } from "@/types/shape";
import { RouteType, Direction } from "@/types/gtfs";
import { getName } from "../filters/format";
import { getRouteCode } from "./routes";
import { routeRepScore } from "./variants";

// The scheduled pattern a physical tram is running, from TramTracker's route number + direction: the
// route's busiest main shape in that direction. Representative, not the tram's exact variant;
// applyTramTrackerPattern refines it from TramTracker's live stops.
export function findTramRun(
  routeNo: string,
  up: boolean,
  routeMap: Map<string, Route> | null,
  shapeDetails: Map<string, ShapeDetail> | null,
): ShapeDetail | null {
  if (!routeNo || !routeMap || !shapeDetails) return null;
  const direction = up ? Direction.Inbound : Direction.Outbound;
  // Only among loaded shapes: until ensureRouteShapes delivers them this answers null ("no destination
  // yet") rather than naming the wrong terminus. Each tram code has exactly one route_id.
  for (const route of routeMap.values()) {
    if (route.type !== RouteType.Tram) continue;
    if ((getRouteCode(route) ?? "") !== routeNo) continue;
    let best: ShapeDetail | null = null;
    let bestScore = -1;
    for (const detail of shapeDetails.values()) {
      if (detail.routeId !== route.id) continue;
      if (detail.direction !== direction) continue;
      const score = routeRepScore(detail);
      if (score > bestScore) {
        bestScore = score;
        best = detail;
      }
    }
    if (best) return best;
  }
  return null;
}

export const tramRunRouteId = (run: ShapeDetail | null): string | null =>
  run?.routeId ?? null;

/** What a physical tram is running, as every surface should read it (there were three resolvers, and
 *  tram 6003 read "N/A" in the list and "route 11" in the panel). In order:
 *
 *   1. The sweep places the tram: its route, headboard suffix, direction and board destination. With no
 *      board destination, the representative variant's headsign for that direction (findTramRun); never
 *      without a direction, since `up` is null when a board serves both ways and a guess names the
 *      opposite terminus.
 *   2. TramTracker names the tram but only with a run it has finished or not started (tram 6080 at 20:29
 *      showed a 13:17 run, in TramTracker's own app too): identity like rule 1, but callers must not place
 *      it (no marker, leg or timeline). A tram TramTracker says nothing about stays unknown.
 *   3. `remembered`, only when something else already places the tram (`placed`, e.g. a GTFS-R vehicle), to
 *      supply the variant and destination a trip can't state ("96d" vs "96a"). Those sightings are kept for
 *      hours (median age 72 min), so alone they mean last-seen-today; same rule as `describesNow` in
 *      getTramTrackerRun.
 *   4. Otherwise null. The caller shows N/A or (the panel) asks TramTracker about this tram. */
export type TramRunIdentity = {
  destination: string;
  /** Which rule above answered. */
  from: "remembered" | "sweep" | "unplaced";
  routeNo: string;
  /** For `from: "unplaced"`, when the run the identity came from ended; null when there was no run.
   *  Not rendered yet, but the only record of how out of date the claim is. */
  staleSince: string | null;
  suffix: string;
  up: boolean | null;
};

/**
 * The minimum these rules read. Not the sweep's own types: the search list feeds it from /api/sync's
 * `trams` section, because it must answer for trams while the tram mode (and so the map's sweep) is off.
 */
type RunSource = {
  destination?: string;
  // Absent means the same as null: "this source does not say".
  endedAt?: string | null;
  headBoardRouteNo: string;
  routeNo: string;
  up?: boolean | null;
};

export function tramRunIdentity(
  vehicleId: string,
  live: {
    byFleet: Map<string, RunSource>;
    remembered: Map<string, RunSource>;
    unplaced: Map<string, RunSource>;
  },
  context: {
    /** Another source already has this tram on the map, which licenses rule 3. */
    placed?: boolean;
    routeMap: Map<string, Route> | null;
    shapeDetails: Map<string, ShapeDetail> | null;
  },
): TramRunIdentity | null {
  const { placed = false, routeMap, shapeDetails } = context;
  const headboardSuffix = (headboard: string) => headboard.replace(/^\d+/, "");
  const sighting = live.byFleet.get(vehicleId);
  if (sighting)
    return {
      from: "sweep",
      staleSince: null,
      routeNo: sighting.routeNo,
      suffix: headboardSuffix(sighting.headBoardRouteNo),
      up: sighting.up ?? null,
      destination:
        sighting.destination ||
        runHeadsign(
          sighting.routeNo,
          sighting.up ?? null,
          routeMap,
          shapeDetails,
        ),
    };
  const unplaced = live.unplaced.get(vehicleId);
  if (unplaced && unplaced.routeNo)
    return {
      from: "unplaced",
      staleSince: unplaced.endedAt ?? null,
      routeNo: unplaced.routeNo,
      suffix: headboardSuffix(unplaced.headBoardRouteNo),
      up: unplaced.up ?? null,
      // As in rule 1, so the row reads like a normal one.
      destination: runHeadsign(
        unplaced.routeNo,
        unplaced.up ?? null,
        routeMap,
        shapeDetails,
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
        destination: remembered.destination ?? "",
      }
    : null;
}

/** The representative variant's headsign for a route + direction, tram-formatted. "" when there is no
 *  direction to pick a variant with, or no variant to pick. */
function runHeadsign(
  routeNo: string,
  up: boolean | null,
  routeMap: Map<string, Route> | null,
  shapeDetails: Map<string, ShapeDetail> | null,
): string {
  if (up == null) return "";
  const headsign = findTramRun(routeNo, up, routeMap, shapeDetails)?.headsign;
  // getName strips the " - Stop D123" tail tram headsigns carry.
  return headsign ? getName(RouteType.Tram, headsign) : "";
}

/** Whether a tram's headboard already names its next run rather than the one it is on.
 *
 *  TramTracker flips the destination before a run ends, so near the end of a trip the sweep's
 *  `destination` is the next run's. The tell: `upcoming[0]` says the same route and destination, and a tram
 *  doesn't run the same journey twice back to back (measured 28/11 on trams 2076, 2130, 292, 2021, 2009,
 *  5009, all at the last stop or two). City Circle laps do repeat, harmlessly: the caller then keeps the
 *  trip's headsign, also "City Circle". */
export function headboardNamesNextRun(tram: {
  destination: string;
  routeNo: string;
  upcoming?: readonly { destination: string; routeNo: string }[] | null;
}): boolean {
  const next = tram.upcoming?.[0];
  return (
    !!next &&
    !!tram.destination &&
    next.routeNo === tram.routeNo &&
    next.destination.trim() === tram.destination.trim()
  );
}
