import type { Route } from "@/types/route";
import type { ShapeDetail } from "@/types/shape";
import { RouteType, Direction } from "@/types/gtfs";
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
  shapeDetails: Map<string, ShapeDetail> | null,
): ShapeDetail | null {
  if (!routeNo || !routeMap || !shapeDetails) return null;
  const direction = up ? Direction.Inbound : Direction.Outbound;
  // The tram route with this code, then its best-scoring shape in this direction among the ones
  // LOADED. Callers ask for the route's shapes first (ensureRouteShapes); until they arrive this
  // answers null, which reads as "no destination known yet" rather than naming the wrong terminus.
  //
  // One route_id per tram code — 24 tram routes under 24 distinct codes — so there is nothing to
  // choose between across routes.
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

/** The route a tram run belongs to — findTramRun's answer names its own route. */
export const tramRunRouteId = (run: ShapeDetail | null): string | null =>
  run?.routeId ?? null;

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

/**
 * The minimum these rules actually read.
 *
 * Declared rather than taking the sweep's own record types, because two callers now feed them from
 * different places: the information panel from the TramTracker sweep it already holds, and the search
 * list from /api/sync's `trams` section — which exists because the list must answer for a tram whose
 * MODE IS SWITCHED OFF, and so cannot read a sweep the map only runs when trams are visible.
 */
type RunSource = {
  destination?: string;
  // Absent is the same claim as null for both of these — "this source does not say" — so they are
  // normalised at the three read sites rather than forcing every caller to spell out a null.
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
    /** True when another source already has this tram on the map, which is what licenses rule 4. */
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
      // Named by the same rule as rule 2, so the row reads like a normal one.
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

/** Whether a tram's headboard already names its NEXT run rather than the one it is on.
 *
 *  TramTracker flips a tram's destination before the tram finishes its run, so near the end of a trip the
 *  headboard — which the sweep reports as the tram's `destination` — is the next run's. The tell is that
 *  the sweep's own first later run (`upcoming[0]`, a separate board sighting) says the same route and
 *  destination: one tram does not run the same journey twice back to back. Measured 28/11 on trams 2076
 *  (67), 2130 (70), 292 (109), 2021 and 2009 (59) and 5009 (6), every one at the last stop or two of
 *  its trip with that later run starting off the trip, where the next one begins.
 *
 *  The one route where back-to-back runs DO repeat is the City Circle, whose laps all read "City Circle".
 *  It answers true there too, harmlessly: the caller then keeps the trip's own headsign, which on route
 *  35 is "City Circle" for every trip. */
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
