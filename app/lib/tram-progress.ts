// Where a tram is BETWEEN two stops, and how that estimate survives TramTracker revising its arrival.
//
// The sweep only ever learns "tram V reaches stop S at time T". Drawing it at S is a stop-accurate lie —
// the tram is somewhere on the way there. Interpolating needs a second anchor (the stop it just left)
// and a rule for turning a moving ETA into a fraction of the leg.
//
// The rule has to be MONOTONIC. A naive "fraction of the scheduled leg elapsed" jumps backwards the
// moment TramTracker pushes the ETA out — the tram appears to reverse, which is worse than not moving.
// So progress only ever advances, by the share of the REMAINING journey that the elapsed time represents:
//
//     p' = p + (1 - p) · dt / (dt + remaining)
//
// where `dt` is time since the last update and `remaining` is (eta - now). Over the interval from the
// last update to the ETA the tram covers all of (1 - p); dt/(dt + remaining) is how much of that interval
// has passed. Two properties fall out of it:
//
//   • Unrevised ETA behaves exactly as you'd expect. Left the stop at 0:00 due 1:00, at 0:30 →
//     dt=30, remaining=30, p = 0 + 1·30/60 = 0.5. Half way.
//   • A pushed-out ETA slows the tram instead of teleporting it. At 0:01 (p≈0.017) the ETA moves to
//     2:00; by 1:00 → p = 0.017 + 0.983·59/119 ≈ 0.50, still half way, having crept forward the whole
//     time rather than snapping back.
//
// If the ETA keeps receding, p keeps rising by ever-smaller steps and converges on the stop without
// arriving — Zeno's dichotomy, which is the honest shape for "it's nearly there and keeps not arriving".
// Arrival is therefore never inferred from p; it's observed, when TramTracker starts naming the NEXT
// stop along. `MAX_PROGRESS` keeps the marker just shy of the stop so it can't sit on top of it while
// still claiming to be en route.

/** Never quite reach the stop — arrival is observed (the next stop changes), never assumed. */
const MAX_PROGRESS = 0.97;
/** TramTracker quantises a LEG's duration to whole minutes, and floors it: sampling 974 live predictions,
 *  every gap between consecutive stops was an exact multiple of 60s (601 × 60s, 185 × 120s … and 123 × 0s,
 *  legs it claims take no time at all). Only the first stop's time is finer, landing on 6-second marks.
 *
 *  So "due at 0:01:00" means "due somewhere in [0:01:00, 0:02:00)", and a leg reported as 0s is really up
 *  to a minute. Treating the stated time as exact makes the tram arrive early and then sit on the stop
 *  waiting for TramTracker to admit it — and makes a 0s leg teleport. */
export const ETA_QUANTUM_MS = 60_000;

/** How much to pad a leg's stated duration by, for MOTION only — the arrival time shown to a rider stays
 *  as TramTracker stated it.
 *
 *  Half the quantum, i.e. the EXPECTED rounding error rather than its worst case. Padding by the full
 *  quantum was the original choice, on the grounds that running slightly behind is the same bias as never
 *  claiming an arrival we haven't observed. Measuring it against GTFS-R positions at matched timestamps
 *  priced that choice: mean along-track error −132 m, i.e. the estimate sits consistently BEHIND the real
 *  tram, and at a tram's ~4.4 m/s that is ~30s — exactly half the quantum, which is what always assuming
 *  the far end of a uniform 0–60s interval costs. Halving it centres the bias near zero.
 *
 *  Not zero: without padding the estimate arrives early and parks on the stop, and the 123-in-936 legs
 *  TramTracker reports as taking no time at all teleport. Half a quantum still spreads those over 30s.
 *
 *  Caveat on the measurement: one ~8 minute window in the PM peak, so it sizes the bias rather than
 *  settling it. Samples are kept in data/vehicle-offset-samples/ so a re-run stays comparable. */
export const ETA_PADDING_MS = ETA_QUANTUM_MS / 2;

/** Floor on the remaining-time horizon, so a due or overdue tram converges on its stop instead of
 *  stalling part-way. Small enough that "due now" reads as "essentially there". */
const MIN_HORIZON_MS = 5_000;
/** A stale track is dropped rather than extrapolated: a tram unseen this long has probably changed run. */
export const TRACK_TTL_MS = 10 * 60 * 1000;

/** One stop of a tram's plan: where, and when it was predicted to get there when the plan was captured. */
export type PlanStop = { eta: number; stopNo: number };

/**
 * How far ahead a tram's first known call may be before it counts as not having started.
 *
 * Chosen from the gap in the data rather than from a round number. Over a full snapshot and a live sweep,
 * the minutes between now and each non-layover tram's EARLIEST known call sat at p95 = −3.4 and −8.9
 * (i.e. comfortably behind it, which is what a tram mid-run looks like) and p99 at +5.0 and +1.1. Above
 * that there was nothing at all until +11, so five minutes falls in empty space on both — it is not a
 * knife-edge that a minute of jitter could tip either way.
 */
export const RUN_START_LEAD_MS = 5 * 60_000;

/**
 * Is this tram waiting to START its run, rather than running it?
 *
 * The map hides a tram TramTracker flags `AtLayover`, because a tram parked at a terminus is clutter.
 * But the flag only covers trams TramTracker itself calls parked, and a tram can be just as stationary
 * without it: tram 6045 at 20:01 on 11/09 sat at Docklands Stadium with its first call 13.6 minutes
 * away, no plan, no stop behind it — a marker on the map for a tram that would not move for a quarter
 * of an hour.
 *
 * The test is the stop timeline's, applied to the whole run: the timeline colours the stops a tram has
 * passed and marks the first one it hasn't as current. A tram with NOTHING behind it has no current stop
 * — it has not reached the first row yet — and if its first call is not imminent either, it has not
 * begun. Both halves are needed: a tram mid-run on a long leg also has no imminent call, but it has
 * stops behind it.
 *
 * `calls` is everything TramTracker has said this tram is due at (its accumulated estimates), and
 * `predicted` the soonest board sighting — the only thing known about a tram with no published plan.
 * With neither, this returns false: hiding a tram takes positive evidence that it is parked.
 */
export function awaitingRunStart(
  calls: readonly { estimated: string }[],
  predicted: string | null | undefined,
  now: number,
): boolean {
  let earliest = Infinity;
  for (const call of calls) {
    const at = Date.parse(call.estimated);
    if (!Number.isNaN(at) && at < earliest) earliest = at;
  }
  if (predicted) {
    const at = Date.parse(predicted);
    if (!Number.isNaN(at) && at < earliest) earliest = at;
  }
  if (!Number.isFinite(earliest)) return false;
  return earliest > now + RUN_START_LEAD_MS;
}

/** The leg a tram is on: the first plan stop it hasn't reached yet, and the one before it.
 *
 *  This is what makes the position independent of the sweep's sampling. The board sweep only visits every
 *  8th stop, so the stop it SEES a tram heading for is up to seven stops beyond the tram's real next stop
 *  — anchoring to it drew trams several stops ahead of themselves. The plan already carries a predicted
 *  time for every stop, so "which leg is it on" is answerable from the clock alone.
 *
 *  `offsetMs` shifts the whole plan to absorb the run drifting late or early — see planOffset. Returns
 *  null once every stop is behind us, i.e. the plan no longer describes where the tram is. */
export function currentLeg(
  plan: PlanStop[],
  offsetMs: number,
  now: number,
): { next: PlanStop; prev: PlanStop | null } | null {
  for (let index = 0; index < plan.length; index++)
    if (plan[index].eta + offsetMs > now)
      return { prev: index > 0 ? plan[index - 1] : null, next: plan[index] };
  return null;
}

/** How far the run has drifted from its captured plan, from a fresh sighting of a stop the plan contains.
 *  Applied to the whole remaining plan, so one board sighting re-times every leg rather than just its own. */
export function planOffset(
  plan: PlanStop[],
  stopNo: number,
  observedEta: number,
): number | null {
  const planned = plan.find((stop) => stop.stopNo === stopNo);
  return planned ? observedEta - planned.eta : null;
}

/**
 * How much of a tram's captured plan belongs to the run it is on NOW.
 *
 * TramTracker's per-tram plan keeps going past the tram's turnaround into its next run. That is usually
 * harmless — the stop history is keyed by stop id, and the next run's stops are different places. It is
 * not harmless on a route that comes back the way it went: route 58 turns at the top of Peel St, so
 * Queensberry St and Victoria St are the second and third stops of BOTH consecutive runs, and the plan's
 * next-run entry for them OVERWRITES the current run's.
 *
 * Tram 2116 showed it exactly. Its whole run was seven minutes down, and its first two stops fourteen:
 *
 *     Queensberry St & Peel St   sched 20:54   shown 21:08     <- the NEXT run's 21:08
 *     Victoria St & Peel St      sched 20:55   shown 21:09     <- the NEXT run's 21:09
 *     Queen Victoria Market      sched 20:55   shown 21:02
 *     Flagstaff Station          sched 20:58   shown 21:05
 *
 * 21:08 and 21:09 are that tram's next trip's scheduled times at those two stops, to the minute.
 *
 * currentRunEstimates cannot catch this: those stops ARE on the current trip, so they are placeable and
 * never a cut candidate, and by then the damage is a wrong TIME on a right stop rather than an extra row.
 * The corruption even sorts itself into a plausible ascending list. So the plan has to be cut before it
 * is merged, and the cut is where it steps BACKWARD along the trip — a run only ever goes forward, so a
 * position lower than one already seen is the turnaround and everything after it is the next run.
 *
 * Entries the trip cannot place are passed over rather than ending the run: a diversion or a short-working
 * tail has no position and contradicts nothing. Returns the plan's full length when nothing steps back,
 * which is the normal case and also what a tram with no assigned trip gets.
 */
export function runPlanEnd(positions: readonly (number | undefined)[]): number {
  let highWater = -1;
  for (let index = 0; index < positions.length; index++) {
    const position = positions[index];
    if (position == null) continue;
    if (position < highWater) {
      // Sustained, or it is not a turnaround. A single step back is a transposition, not a new run:
      // TramTracker's names disagree with its own coordinates on four pairs network-wide, and a pair one
      // minute apart is enough to put two stops in the wrong order. Tram 2075's inbound run held exactly
      // one — Through Rd at 19:05:00 before Union Rd at 19:05:12 — and cutting on it reduced a 58-stop
      // run to its first six stops, so the timeline showed two minutes of a journey that took an hour.
      //
      // One step of lookahead, the same tolerance splitRecordedRuns applies to the same question.
      const next = positions.slice(index + 1).find((later) => later != null);
      if (next == null || next < highWater) return index;
      continue;
    }
    highWater = position;
  }
  return positions.length;
}

/** Reduce a tram's accumulated stop estimates to the ONE run they can all belong to.
 *
 *  The estimates are kept per run and ordered by the time TramTracker gave each stop, which is enough
 *  until a tram's runs share a route, a direction and a pattern — a loop. Then the history spans a lap
 *  boundary and the next lap's stops sit among the current lap's, because nothing about them differs
 *  except which trip they're on. City Circle tram 1010 held both of these at 05:52:
 *
 *      05:50  seq 25  Central Pier #D2      this lap
 *      05:52  seq  1  Waterfront City #D11  the NEXT lap
 *      05:52  seq 26  New Quay Prom #D10    this lap
 *      05:53  seq  2  NewQuay Prom #D10     the next lap
 *
 *  TramTracker quantises to the minute, so the two 05:52 entries can't be separated by time at all, and
 *  New Quay Prom appears twice under the two records the loop gives it (18037 at seq 26, 18039 at seq 2).
 *
 *  A run is a walk FORWARD along its trip, so the run is the longest such walk in the list: the longest
 *  subsequence whose positions never decrease. That keeps this lap's seq 26 while dropping the next lap's
 *  seq 1 and 2, and it does so without a rule about time, which the tie makes useless.
 *
 *  It also fixes the reverse case, where the stale entry comes FIRST. Route 58's tram 2118 held a leftover
 *  Queen Victoria Market #9 (seq 27) two minutes BEFORE its live Queensberry #11 and Victoria St #10 (seq
 *  25, 26) — greedily keeping the earliest would have thrown away the two fresh stops and kept the stale
 *  one. The longest walk keeps 25 and 26.
 *
 *  Stops with no position on the trip are kept as they are: they contradict nothing, and dropping them
 *  would discard the stops TramTracker serves that the pattern doesn't have.
 *
 *  `laterRunStops` is the exception to that, and the reason it has to exist. Keeping unplaced stops works
 *  while they are a short-working tail or a diversion — a handful the pattern lacks. It fails when the
 *  whole NEXT RUN is unplaced, which is what a stop-DISJOINT route gives you: route 30's two legs share
 *  not one of their ten stop ids, so once the history crosses the turnaround every new prediction is
 *  unplaceable and the rule above keeps all ten. Tram 6021's timeline listed St Vincents → Docklands and
 *  then the entire way back, twenty rows for a ten-stop run.
 *
 *  Position alone cannot separate those two cases — both are unplaced stops trailing the run — so the
 *  caller supplies the discriminator: the stops of the runs this tram is due to make LATER. The list is
 *  time-ordered, so the first estimate that belongs to a later run and not to this trip is where this run
 *  stopped being described, and everything from there on is the next one's.
 */
export function currentRunEstimates<T extends { stopId: string }>(
  estimates: T[],
  positionOf: (stopId: string) => number | undefined,
  laterRunStops?: ReadonlySet<string>,
): T[] {
  // Cut before the walk, not after: the next run's stops would otherwise pad the list the walk searches
  // and, being unplaced, survive the filter at the end regardless of what the walk chose.
  const crossesInto =
    laterRunStops && laterRunStops.size > 0
      ? estimates.findIndex(
          (estimate) =>
            positionOf(estimate.stopId) == null &&
            laterRunStops.has(estimate.stopId),
        )
      : -1;
  if (crossesInto >= 0) estimates = estimates.slice(0, crossesInto);
  const placed = estimates.flatMap((estimate, index) => {
    const position = positionOf(estimate.stopId);
    return position == null ? [] : [{ index, position }];
  });
  if (placed.length < 2) return estimates;
  // Longest non-decreasing run by position, over the list's own order. Quadratic, over a list that is one
  // tram's stops for one run — tens of entries, and only when a trip is assigned.
  const best = placed.map(() => 1);
  const from = placed.map(() => -1);
  let endAt = 0;
  for (let i = 0; i < placed.length; i++) {
    for (let j = 0; j < i; j++)
      if (placed[j].position <= placed[i].position && best[j] + 1 > best[i]) {
        best[i] = best[j] + 1;
        from[i] = j;
      }
    if (best[i] > best[endAt]) endAt = i;
  }
  const keep = new Set<number>();
  for (let at = endAt; at >= 0; at = from[at]) keep.add(placed[at].index);
  // Where the run demonstrably starts: its first stop the trip can place. An unplaced stop AFTER that is
  // part of this run — the short-working tail or the diversion the pattern lacks, which is the whole
  // reason unplaced stops are kept. One BEFORE it is not: a run cannot have called anywhere ahead of its
  // own first stop, so an unplaced stop there belongs to whatever the tram was doing previously.
  //
  // Route 30 is where this bites, because its two legs are stop-DISJOINT: every stop carries a separate
  // GTFS record per direction, so Docklands→St Vincents is 18052…18051 and the return 17895…18183,
  // sharing none of the ten. A tram sitting out its turnaround holds the leg it just finished as stops
  // that NOTHING on the current trip can place, and they sort to the TOP of its stop list — tram 6057
  // opened on Docklands #D1 17:48 and Central Pier #D2 17:51 while running the 17:54 the other way.
  //
  // The direction filter in the sweep can't catch this: tramRouteStops unions every service period's
  // trips for a route, so it holds both legs' records at once (route 30 direction 0 answers 22 stops
  // where the leg has 10) and calls the previous leg "served".
  const firstPlaced = Math.min(...keep);
  return estimates.filter(
    (estimate, index) =>
      keep.has(index) ||
      (index > firstPlaced && positionOf(estimate.stopId) == null),
  );
}

export type TramTrack = {
  /** TramTracker said the tram was sitting at a layover when this plan was captured — parked at the
   *  origin of the run the plan describes, not yet running it. Only ever set by a capture, but cleared
   *  as soon as the plan puts a stop BEHIND the tram, which is the plan's own account of it departing.
   *  Without that, a tram would stay flagged for the whole run it left the layover to start, since a
   *  tram with a working plan isn't recaptured. */
  atLayover: boolean;
  /** Wall clock of the last update, and the arrival it was told — for the next interval's maths. */
  lastAt: number;
  lastEta: number | null;
  /** How many legs this tram has been observed completing. Diagnostic. */
  legsSeen: number;
  nextStopNo: number;
  /** Drift of the run against its captured plan, in ms (see planOffset). */
  offsetMs: number;
  /** The tram's own stops when first seen on this run, in order, each with the arrival predicted for it at
   *  capture. Kept because the previous stop must come from the stops this tram actually serves, not the
   *  route's full list — and because the per-stop times make the current leg derivable from the clock,
   *  with no further calls. */
  plan: PlanStop[];
  planCapturedAt: string;
  /** The leg being travelled. `prevStopNo` is null at the very start of a plan, where there's no leg yet. */
  prevStopNo: number | null;
  /** 0 = at the previous stop, 1 = at the next. Only ever increases within a leg. */
  progress: number;
  /** The run the plan belongs to. A change means the tram started something else and the plan is void. */
  routeNo: string;
  up: boolean;
};

/** Advance an existing leg toward `eta`. Pure: returns the new progress, never moves backwards. */
export function advanceProgress(
  progress: number,
  lastAt: number,
  now: number,
  eta: number | null,
): number {
  const dt = now - lastAt;
  if (dt <= 0) return progress;
  // The horizon is floored rather than special-cased, so the curve stays continuous as the ETA runs out.
  // A hard "overdue ⇒ nominal 30s horizon" branch made progress DROP across that boundary — a tram one
  // millisecond early landed near the stop, the same tram a millisecond late fell back to three-quarters
  // of the leg. With a floor, a due-or-overdue tram simply sits just shy of the stop and creeps, which is
  // what being overdue looks like.
  const remaining = eta != null ? eta - now : 0;
  const horizon = Math.max(remaining, MIN_HORIZON_MS);
  const advanced = progress + (1 - progress) * (dt / (dt + horizon));
  return Math.min(advanced, MAX_PROGRESS);
}

/** Position `progress` of the way from `from` to `to`. Straight line — the leg between two adjacent tram
 *  stops is short enough that following the route geometry would add complexity for metres of accuracy. */
export function interpolate(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number },
  progress: number,
): { lat: number; lon: number } {
  return {
    lat: from.lat + (to.lat - from.lat) * progress,
    lon: from.lon + (to.lon - from.lon) * progress,
  };
}
