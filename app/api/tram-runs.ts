import {
  getRouteVariants,
  getStopNames,
  getTramRouteIdByNumber,
  matchTramServiceTrips,
  matchTramTrip,
  stopTimesForTrip,
} from "@/app/api/util";
import type { HistoryStop } from "@/app/api/tram-history";

// A recorded run: the archive's stops for one tram, cut into the journeys they belong to, and matched
// against the timetable the same way a live tram is.
//
// Both debug views need this and they needed it identically — /debug/vehicle to list a tram's day and
// /debug/matching to draw the part of the chart that has already happened — so the splitting rule lives
// once, here, rather than being re-derived per view with its own off-by-one.
//
// The point of matching a FINISHED run is that it is the strongest evidence the matcher will ever get: a
// live tram is judged on a partial pattern (we joined mid-journey, or it hasn't got there yet), while a
// recorded run is the whole thing. Whatever the matcher concludes here, it concluded with complete
// knowledge — so a wrong answer is a fault in the logic and not in what we happened to have seen.

/** A history stop with its place along the route's main pattern, or null when no main pattern serves it. */
export type PlacedStop = HistoryStop & { position: number | null };

export type RecordedRun = {
  /** Predicted time of the first and last stop of the run. */
  from: number;
  routeNo: string;
  /** In the order the tram called at them (predicted time), not the order they were heard in. */
  stops: PlacedStop[];
  to: number;
};

/** A stop's place along a route, or null when the route's main pattern doesn't reach it. */
export type StopPositions = (stopId: string) => number | null;

/**
 * Where each stop sits along a route: its index in the OUTBOUND main pattern, with inbound stops placed
 * on the same scale by name.
 *
 * One scale for both directions is the whole point, and the reason this isn't two patterns concatenated.
 * The two directions of a Melbourne tram route carry DIFFERENT stop records for the same kerb — route
 * 30's inbound patterns share 0 to 2 stop ids with its outbound one — so indexing each direction
 * separately gives two coordinate systems and mixes them in one map: an inbound run then reads as stop 41
 * (outbound index, a shared record) followed by stop 3 (inbound index), and the run splitter cuts it to
 * shreds. Measured on route 58, tram 6092's single inbound leg came back as five runs of two to twelve
 * stops. By name the twins collapse onto one place and an inbound run simply walks the scale downwards,
 * which is what the direction-aware splitter expects — and it is the same rule the matching chart's axis
 * uses (see rowOf), so the two views agree about where a stop is.
 *
 * A stop no main pattern names is unplaced rather than guessed at. Nothing downstream needs a position
 * for every stop: the splitter skips the ones it can't place and the chart counts them as off-axis.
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
    // First occurrence wins: a name twice on the spine is a loop, and there is no third thing to do
    // about that here.
    if (name && !byName.has(name)) byName.set(name, index);
  });
  return (stopId: string) => {
    const own = byId.get(stopId);
    if (own != null) return own;
    const name = names.get(stopId);
    return (name ? byName.get(name) : undefined) ?? null;
  };
}

/**
 * Put a run's stops in the order the tram called at them, IN PLACE.
 *
 * By time first. Stops sharing a time are then ordered ALONG the run, because nothing else can order them
 * and the store's own order is an artefact — for tram 2075's inbound leg it was ascending stop_id, which
 * on a run descending the axis is backwards. Every reader saw a sawtooth: the debug chart plots position
 * against time and drew a spike at each tied minute, and outOfOrderCount, which takes a run's direction
 * from its first differing pair, read that spike as "climbing" and called 53 of its 58 stops out of order.
 *
 * Shared rather than done at each reader, because the two that existed disagreed: the builder sorted the
 * split's own output while the per-run chart re-queried the calls with `ORDER BY at, heard_at`, so the
 * table said a run was in order and the picture of it was not.
 *
 * The direction is derived here from the first pair that differs across a real time step — a tie group
 * cannot state one. With none stated (a run that is one tie group) the incoming order stands: inventing
 * an order would be worse than admitting there isn't one.
 */
/** Which way along the positions a run travels: +1 climbing them, −1 descending, 0 when nothing says. */
export function runDirection(
  stops: readonly { at: number; position: number | null }[],
): number {
  // Every real step votes, rather than the first one deciding. A run's first step is as likely as any
  // other to be the odd one, and on tram 2075's 05:49 run it was: a board spoke about Camberwell
  // Junction, one stop BEHIND the tram, so the first pair read −1 for a run that then climbed 19 stops.
  // Taking the first pair called 19 of its 21 stops out of order and sorted every tie backwards.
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
 * The archive's stops for one tram, split into the runs they belong to. A run ends where the route
 * changes, or where the tram's place along that route turns back and STAYS back.
 *
 * Direction is established by the run itself, not assumed. Positions come from the route's OUTBOUND main
 * pattern (see mainPatternPositions), so an inbound run walks them backwards — and a rule that reads
 * "position decreased" as a reversal cuts such a run into one fragment per stop. Measured on route 58,
 * tram 2056's inbound leg came back as seven runs of one to three stops. So the first decisive step sets
 * the run's direction and only a step AGAINST that direction can end it.
 *
 * "Stays back" is the other half. A tram cannot run back up its own trip, so a reversal means a new run —
 * but a single stop out of place doesn't: TramTracker's names are transposed against its own coordinates
 * on four pairs network-wide, a loop gives one place two records, and either can put one stop a position
 * early. Splitting on the first reversal turned tram 6080's single route 86 run into two at "Mitchell St
 * #32 → Northcote Town Hall #31" — adjacent stops — and cut three stops out of 279's run into fragments of
 * two and three. So a reversal only ends the run when the NEXT placed stop is also behind the furthest
 * point reached: one step of lookahead, no threshold to tune.
 *
 * `stops` must arrive in RECEIPT order (see readTramHistory), which is the order the run was described in.
 * Prediction order can't do this job: a stop's last word sometimes belongs to the NEXT run, because
 * TramTracker re-predicts a stop once a following lap is due there.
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
  // The furthest the current run has got ALONG ITSELF, and which way along the positions that is: +1 for
  // a run climbing them, −1 for one descending, 0 until a step says which. `extremeAt` is when that
  // furthest stop was due, which is what makes a later stop a STEP rather than a sibling.
  let extreme: number | null = null;
  let extremeAt: number | null = null;
  let direction = 0;
  // The last real step's sign, waiting to be confirmed by another agreeing with it — see below.
  let pending = 0;
  for (const [index, stop] of placed.entries()) {
    const current = runs[runs.length - 1];
    let start = !current || current.routeNo !== stop.routeNo;
    const behind = (position: number) =>
      extreme != null &&
      direction !== 0 &&
      (position - extreme) * direction < 0;
    // Stops sharing a predicted minute carry no order between them — about 18% of consecutive pairs do,
    // and TramTracker gives no tie-break — so one cannot be "after" another, and a reversal across a tie
    // is not a movement. Only a stop due strictly later than the run's furthest point can end it.
    const isStep = (at: number) => extremeAt == null || at > extremeAt;
    if (
      !start &&
      stop.position != null &&
      isStep(stop.at) &&
      behind(stop.position)
    ) {
      // Behind the furthest point of this run. Sustained if the next stop we can place, on the same
      // route and due later still, is behind it too.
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
      extreme = null;
      extremeAt = null;
      direction = 0;
      pending = 0;
      runs.push({
        routeNo: stop.routeNo,
        from: stop.at,
        to: stop.at,
        stops: [],
      });
    }
    runs[runs.length - 1].stops.push(stop);
    if (stop.position != null) {
      if (extreme == null) {
        extreme = stop.position;
        extremeAt = stop.at;
      } else {
        // Direction is learned from TWO real steps that agree, and never from a tie group.
        //
        // Not a tie group, because its internal order is arbitrary: tram 2075's turnaround stops arrived
        // three-to-a-minute in ascending position order, so the run "learned" it was climbing and then
        // read each genuinely-further-back minute as another reversal, cutting one leg into slivers.
        //
        // Not one step, because the first step is as likely as any other to be the odd one: that tram's
        // 05:49 run opened with a board speaking about the stop BEHIND it, which set the direction to
        // "descending" for a run that went on to climb nineteen stops — and the reversal test then ended
        // the run at its third stop. The lookahead below tolerates one anomaly INSIDE a run; this is the
        // same tolerance applied to establishing it.
        if (direction === 0 && stop.position !== extreme && isStep(stop.at)) {
          const step = Math.sign(stop.position - extreme);
          if (pending === step) direction = step;
          else pending = step;
        }
        if (direction !== 0 && (stop.position - extreme) * direction > 0) {
          extreme = stop.position;
          extremeAt = stop.at;
        }
      }
    }
  }
  // Within a run, the order the tram called at the stops — which is what every reader of a run wants,
  // and what the matcher requires, since containment is checked in order.
  //
  // Stops sharing a time are ordered ALONG THE RUN, because nothing else can order them and the store's
  // own order is an artefact — for tram 2075's inbound leg it was ascending stop_id, which on a run
  // descending the axis is backwards. Every reader then saw a sawtooth: the debug chart plots position
  // against time and drew a spike at each tied minute, and outOfOrderCount, which takes the run's
  // direction from its first differing pair, read that spike as "climbing" and called 53 of 58 stops out
  // of order. The times are unchanged — only the order among stops that share one.
  for (const run of runs) {
    orderRunStops(run.stops);
    run.from = run.stops[0]?.at ?? run.from;
    run.to = run.stops[run.stops.length - 1]?.at ?? run.to;
  }
  return runs;
}

export type RunMatch = {
  /** How far the matched trip's schedule sits from the run — its first prediction for a pattern match,
   *  the mean over the naming stops for stop + time. */
  deltaMs: number;
  /** Stops the match rests on: the whole run for a pattern match, the stops that named the winning trip
   *  for a stop + time one. */
  planStops: number;
  score: number | null;
  scoreAhead: number | null;
  scoreBehind: number | null;
  shapeId: string | null;
  tier: "today" | "catalogue" | null;
  tripId: string;
  /** Which direction the run was matched as — earned by the match rather than assumed, and null when the
   *  match didn't turn on direction at all (stop + time doesn't). */
  up: boolean | null;
  /** Which matcher answered — the same two the live sweep uses, in the same order. */
  via: "stop pattern" | "stop + time";
};

/** How far a stop's recorded prediction may sit from a scheduled call for that call to be a candidate.
 *  The sweep's own figure for the same question (see matchTramServiceTrips). */
const STOP_TIME_TOLERANCE_MS = 10 * 60_000;

/**
 * The trip a recorded run was running, decided by the SAME matcher the live sweep uses.
 *
 * Two things differ from the live call, both of them consequences of the run being over rather than
 * choices made here:
 *
 *  · Direction is not known. The archive records what TramTracker said about a stop, not which way round
 *    the run was, so the match is attempted BOTH ways and the better score wins. That isn't a guess:
 *    containment is direction-specific, so the wrong direction usually fails outright and the one that
 *    survives has earned it.
 *  · Every stop is behind the tram, so `scoreAhead` is 0 for every variant and nothing can be vetoed on
 *    the ahead half. That is the honest reading — there is no ahead — and it is the case the behind half
 *    was built for: for a finished run our list of stops passed is COMPLETE, so a variant carrying stops
 *    the run never called at is genuinely wrong rather than merely unwatched.
 */
export function matchRecordedRun(run: RecordedRun): RunMatch | null {
  const routeId = getTramRouteIdByNumber().get(run.routeNo);
  if (!routeId) return null;
  // The same shape of input the live path builds: one entry per stop, in call order, with TramTracker's
  // own prediction as the time. Passed through unrounded — consecutive stops sharing an exact prediction
  // are what the matcher reads as "no order stated between these", and rounding would invent groups.
  const ttStops = run.stops.map((stop) => ({
    stopId: stop.stopId,
    estimated: new Date(stop.at).toISOString(),
  }));
  // Both matchers are anchored on the RUN's own time, not the clock. A recorded run is historical by
  // definition, and a matcher resolving service days against today can only place one that happens to be
  // from today or yesterday — everything older falls outside the match horizon and, in the stop + time
  // tier, outside a ten-minute tolerance by days. It showed the moment the runs table was rebuilt over
  // the whole archive rather than the trailing day it had always been built in: 22,455 of 36,683 runs
  // came back with no trip, every one of them from a day the clock had moved past.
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
  // Best total score, then the one whose trip sits closest in time — the tie-break only matters for a run
  // short enough to fit both directions, where the times are the only thing left to separate them.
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

  // Nothing contained the run's stops in order, so fall through to the sweep's second tier: stop + time.
  //
  // This is the tier a recorded run most often needs, and the reason is the archive rather than the tram.
  // The pattern matcher wants the run's stops IN ORDER, and TramTracker's own ordering is the one thing
  // the archive can't keep: it stores the last word said about each stop, and a stop gets re-predicted
  // once a following lap is due there, so two adjacent stops routinely land inverted. One inversion
  // rejects every variant. Order is exactly what stop + time doesn't need.
  //
  // What it does instead of the live tier's single stop: every stop of the run votes. A trip is credited
  // for each stop whose recorded prediction falls within tolerance of that trip's scheduled call there,
  // and the trip credited by the most stops wins, mean lateness breaking the tie. Thirty stops agreeing
  // on one trip is a different quality of evidence from one stop and one minute — and a trip that only
  // fits part of the run loses to the one that fits all of it, which is what separates a run from the
  // service in front of it.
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
