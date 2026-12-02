import {
  getRouteVariants,
  getStopNames,
  getTramRouteIdByNumber,
  matchTramServiceTrips,
  matchTramTrip,
  stopTimesForTrip,
} from "@/app/api/util";
import type { HistoryStop } from "@/app/api/tram-history";

// A recorded run: the archive's stops for one tram, cut into journeys and matched against the timetable the
// same way a live tram is. Shared so the splitting rule lives once.
//
// A finished run is the strongest evidence the matcher ever gets (the whole pattern, not a partial one), so
// a wrong match here is a fault in the logic, not in what we saw.

/** A history stop with its place along the route's main pattern, or null when no main pattern serves it. */
export type PlacedStop = HistoryStop & { position: number | null };

export type RecordedRun = {
  from: number;
  routeNo: string;
  /** In call order (predicted time), not the order they were heard in. */
  stops: PlacedStop[];
  to: number;
};

export type StopPositions = (stopId: string) => number | null;

/**
 * Where each stop sits along a route: its index in the outbound main pattern, with inbound stops placed on
 * the same scale by name.
 *
 * One scale for both directions because the two directions carry different stop records for the same kerb
 * (route 30's inbound patterns share 0 to 2 stop ids with its outbound one). Two coordinate systems in one
 * map cut tram 6092's single route 58 inbound leg into five runs. Same rule as the matching chart's axis
 * (rowOf). A stop no main pattern names is unplaced rather than guessed at.
 */
export function mainPatternPositions(routeNo: string): StopPositions {
  const routeId = getTramRouteIdByNumber().get(routeNo);
  if (!routeId) return () => null;
  const mainStops = (direction: number) => {
    const variants = getRouteVariants(routeId, direction);
    const main = variants.find((variant) => variant.isMain) ?? variants[0];
    return main ? stopTimesForTrip(main.tripId).map((stop) => stop.stopId) : [];
  };
  const outbound = mainStops(0);
  const spine = outbound.length > 0 ? outbound : mainStops(1);
  const names = getStopNames();
  const byId = new Map<string, number>();
  const byName = new Map<string, number>();
  spine.forEach((stopId, index) => {
    if (!byId.has(stopId)) byId.set(stopId, index);
    const name = names.get(stopId);
    // First occurrence wins: a name twice on the spine is a loop.
    if (name && !byName.has(name)) byName.set(name, index);
  });
  return (stopId: string) => {
    const own = byId.get(stopId);
    if (own != null) return own;
    const name = names.get(stopId);
    return (name ? byName.get(name) : undefined) ?? null;
  };
}

/** Which way along the positions a run travels: +1 climbing them, −1 descending, 0 when nothing says. */
export function runDirection(
  stops: readonly { at: number; position: number | null }[],
): number {
  // Every real step votes rather than the first deciding: tram 2075's 05:49 run opened with a board
  // speaking about the stop behind it, so the first pair read −1 for a run that then climbed 19 stops.
  let net = 0;
  let previous: { at: number; position: number } | null = null;
  for (const stop of stops) {
    if (stop.position == null) continue;
    if (
      previous &&
      stop.at > previous.at &&
      stop.position !== previous.position
    )
      net += Math.sign(stop.position - previous.position);
    if (!previous || stop.at > previous.at)
      previous = { at: stop.at, position: stop.position };
  }
  return Math.sign(net);
}

/**
 * Put a run's stops in call order, in place. Stops sharing a time are ordered along the run's direction,
 * since the store's order is an artefact (ascending stop_id, backwards on a descending run): tram 2075's
 * inbound leg drew a spike at every tied minute and outOfOrderCount called 53 of its 58 stops out of order.
 * With no direction (a run that is one tie group) the incoming order stands.
 */
export function orderRunStops<
  T extends { at: number; heardAt: number; position: number | null },
>(stops: T[]): T[] {
  const along = runDirection(stops);
  stops.sort(
    (a, b) =>
      a.at - b.at ||
      (along !== 0 && a.position != null && b.position != null
        ? (a.position - b.position) * along
        : 0) ||
      a.heardAt - b.heardAt,
  );
  return stops;
}

/**
 * The archive's stops for one tram, split into runs. A run ends where the route changes, or where the
 * tram's place along the route turns back and stays back.
 *
 * Positions come from the outbound pattern (see mainPatternPositions), so an inbound run walks them
 * backwards: the first decisive steps set the run's direction and only a step against it can end the run.
 * Reading every decrease as a reversal cut tram 2056's route 58 inbound leg into seven runs.
 *
 * "Stays back": a single stop out of place (TramTracker's four transposed pairs, a loop giving one place
 * two records) must not split a run, as it did tram 6080's route 86 run at Mitchell St #32 → Northcote Town
 * Hall #31. So a reversal ends the run only when the next placed stop is also behind: one step of
 * lookahead.
 *
 * `stops` must arrive in receipt order (see readTramHistory): a stop's last prediction can belong to the
 * next lap.
 */
export function splitRecordedRuns(
  stops: HistoryStop[],
  positionsOf: (routeNo: string) => StopPositions,
): RecordedRun[] {
  const placed: PlacedStop[] = stops.map((stop) => ({
    ...stop,
    position: positionsOf(stop.routeNo)(stop.stopId),
  }));
  const runs: RecordedRun[] = [];
  // The furthest the current run has got along itself; `direction` is +1 climbing the positions, −1
  // descending, 0 until steps say. `extremeAt` is when that stop was due, so a later stop is a step rather
  // than a sibling.
  let furthest: number | null = null;
  let furthestAt: number | null = null;
  let direction = 0;
  // The last real step's sign, waiting for a second agreeing step.
  let unconfirmedStep = 0;
  for (const [index, stop] of placed.entries()) {
    const current = runs[runs.length - 1];
    let start = !current || current.routeNo !== stop.routeNo;
    const behind = (position: number) =>
      furthest != null &&
      direction !== 0 &&
      (position - furthest) * direction < 0;
    // Stops sharing a predicted minute (about 18% of consecutive pairs) have no order, so a reversal across
    // a tie is not a movement.
    const isStep = (at: number) => furthestAt == null || at > furthestAt;
    if (
      !start &&
      stop.position != null &&
      isStep(stop.at) &&
      behind(stop.position)
    ) {
      // Behind the furthest point. Sustained if the next placeable stop, same route and due later, is
      // behind too.
      const next = placed
        .slice(index + 1)
        .find(
          (later) =>
            later.routeNo === stop.routeNo &&
            later.position != null &&
            later.at > stop.at,
        );
      if (next && behind(next.position!)) start = true;
    }
    if (start) {
      furthest = null;
      furthestAt = null;
      direction = 0;
      unconfirmedStep = 0;
      runs.push({
        routeNo: stop.routeNo,
        from: stop.at,
        to: stop.at,
        stops: [],
      });
    }
    runs[runs.length - 1].stops.push(stop);
    if (stop.position != null) {
      if (furthest == null) {
        furthest = stop.position;
        furthestAt = stop.at;
      } else {
        // Direction is learned from two real steps that agree, never from a tie group (tram 2075's
        // turnaround arrived three-to-a-minute in ascending order and cut one leg into slivers) or a single
        // step (its 05:49 run, see runDirection, then ended at its third stop).
        if (direction === 0 && stop.position !== furthest && isStep(stop.at)) {
          const step = Math.sign(stop.position - furthest);
          if (unconfirmedStep === step) direction = step;
          else unconfirmedStep = step;
        }
        if (direction !== 0 && (stop.position - furthest) * direction > 0) {
          furthest = stop.position;
          furthestAt = stop.at;
        }
      }
    }
  }
  // Call order within each run: the matcher checks containment in order (see orderRunStops).
  for (const run of runs) {
    orderRunStops(run.stops);
    run.from = run.stops[0]?.at ?? run.from;
    run.to = run.stops[run.stops.length - 1]?.at ?? run.to;
  }
  return runs;
}

export type RunMatch = {
  /** How far the matched trip's schedule sits from the run: its first prediction for a pattern match,
   *  the mean over the naming stops for stop + time. */
  deltaMs: number;
  /** Stops the match rests on: the whole run for a pattern match, the stops that named the winning trip
   *  for stop + time. */
  planStops: number;
  score: number | null;
  scoreAhead: number | null;
  scoreBehind: number | null;
  shapeId: string | null;
  tier: "today" | "catalogue" | null;
  tripId: string;
  /** The direction the run was matched as; null when the stop + time winner has no direction_id. */
  up: boolean | null;
  /** Which matcher answered: the live sweep's two tiers, in the same order. */
  via: "stop pattern" | "stop + time";
};

/** How far a recorded prediction may sit from a scheduled call to be a candidate; the sweep's figure
 *  (see matchTramServiceTrips). */
const STOP_TIME_TOLERANCE_MS = 10 * 60_000;

/**
 * The trip a recorded run was running, by the same matcher as the live sweep, with two differences that
 * follow from the run being over:
 *
 *  · Direction isn't recorded, so the match is tried both ways and the better score wins. Containment is
 *    direction-specific, so the wrong way usually fails outright.
 *  · Every stop is behind the tram, so `scoreAhead` is 0 and nothing is vetoed on it. The passed-stops
 *    list is complete, so a variant with stops the run never called at is genuinely wrong.
 */
export function matchRecordedRun(run: RecordedRun): RunMatch | null {
  const routeId = getTramRouteIdByNumber().get(run.routeNo);
  if (!routeId) return null;
  // Unrounded: consecutive stops sharing an exact prediction are what the matcher reads as "no order
  // stated", and rounding would invent groups.
  const ttStops = run.stops.map((stop) => ({
    stopId: stop.stopId,
    estimated: new Date(stop.at).toISOString(),
  }));
  // Anchored on the run's own time, not the clock: resolving service days against today left 22,455 of
  // 36,683 archive runs with no trip, every one from an older day.
  const anchor = run.from;
  const attempts = [false, true]
    .map((up) => ({
      up,
      match: matchTramTrip(routeId, up, ttStops, { at: anchor }),
    }))
    .filter(
      (
        attempt,
      ): attempt is {
        match: NonNullable<ReturnType<typeof matchTramTrip>>;
        up: boolean;
      } => attempt.match != null && attempt.match.candidates.length > 0,
    );
  // Best score, then closest in time: only matters for a run short enough to fit both directions.
  const best = attempts.sort(
    (a, b) =>
      (b.match.score ?? -Infinity) - (a.match.score ?? -Infinity) ||
      a.match.candidates[0].deltaMs - b.match.candidates[0].deltaMs,
  )[0];
  if (best)
    return {
      tripId: best.match.candidates[0].tripId,
      shapeId: best.match.shapeId,
      up: best.up,
      via: "stop pattern",
      tier: best.match.tier,
      score: best.match.score,
      scoreAhead: best.match.scoreAhead,
      scoreBehind: best.match.scoreBehind,
      planStops: best.match.planStops,
      deltaMs: best.match.candidates[0].deltaMs,
    };

  // No variant contained the run's stops in order, so fall through to the sweep's second tier, stop + time.
  // Common for recorded runs: the archive keeps only the last word per stop, and re-predictions for a
  // following lap routinely invert two adjacent stops, which rejects every variant.
  //
  // Every stop votes: a trip is credited for each stop whose prediction falls within tolerance of its
  // scheduled call, and the most-credited trip wins (mean lateness breaks ties), so a trip that fits all of
  // the run beats one that fits part.
  const votes = new Map<
    string,
    {
      directionId: number | null;
      hits: number;
      shapeId: string | null;
      totalDelta: number;
    }
  >();
  for (const stop of run.stops)
    for (const call of matchTramServiceTrips(
      routeId,
      stop.stopId,
      new Date(stop.at).toISOString(),
      { toleranceMs: STOP_TIME_TOLERANCE_MS, at: anchor },
    )) {
      const vote = votes.get(call.tripId);
      if (vote) {
        vote.hits++;
        vote.totalDelta += call.deltaMs;
      } else
        votes.set(call.tripId, {
          hits: 1,
          totalDelta: call.deltaMs,
          shapeId: call.shapeId,
          directionId: call.directionId,
        });
    }
  const winner = [...votes.entries()].sort(
    (a, b) =>
      b[1].hits - a[1].hits ||
      a[1].totalDelta / a[1].hits - b[1].totalDelta / b[1].hits,
  )[0];
  if (!winner) return null;
  return {
    tripId: winner[0],
    shapeId: winner[1].shapeId,
    up: winner[1].directionId == null ? null : winner[1].directionId === 1,
    via: "stop + time",
    tier: null,
    score: null,
    scoreAhead: null,
    scoreBehind: null,
    planStops: winner[1].hits,
    deltaMs: Math.round(winner[1].totalDelta / winner[1].hits),
  };
}
