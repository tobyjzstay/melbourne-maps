import { VEHICLES } from "@/app/constants";
import { alongAcross, bearingDiff } from "@/app/lib/geo";

// Where a tram is BETWEEN two stops, from a physical timeline rather than a smooth creep.
//
// The sweep only ever learns "tram V reaches stop S at time T". Drawing it at S is a stop-accurate lie —
// the tram is somewhere on the way there — so the leg has to be modelled. What the model should look
// like was settled by measurement:
//
//   · A tram spends about HALF its in-service time stationary. From the archived GTFS-R fixes (~45s
//     apart; `speed` is a dead field, so this is displacement): overall in-service speed 13.9 km/h in the
//     AM peak and 17.4 km/h interpeak, against a p90 interval speed of 28.3 / 35.3 km/h — 51% of the time
//     not moving, in both windows. On a median 287 m leg scheduled at 60s that is ~30s.
//   · About 59% of that stationary time is AT A STOP, the rest signals, traffic and layovers: of the
//     intervals where a tram moved under 10 m in ~45s, 506 of 861 had both ends within 25 m of a stop,
//     484 of them demonstrably the same stop.
//
// So a leg is DWELL then RUN, not a constant crawl. Each stop holds the tram for DWELL_MS and the running
// phase gets what is left. The stand is CENTRED on the stated time — T + ½·dwell to T + 1½·dwell —
// because the stated time is a floor (see ETA_QUANTUM_MS) and the true arrival is uniform in [T, T+60):
// centring puts the middle of the stand on the expected arrival. That is also why there is no separate
// padding constant any more; `ETA_PADDING_MS` was half a quantum added to the target, the same bias
// correction expressed as a fudge factor, and keeping both would double-count it into a ~60s lag.
//
// Two properties the previous model was built around, and where they live now:
//
//   MONOTONICITY. A timeline read off a REVISABLE ETA is not monotonic — push the ETA out and the
//   computed position drops backwards, and a tram appearing to reverse is worse than one not moving.
//   `legProgress` is therefore a pure function of the clock, and the CALLER holds the guarantee: it never
//   lets published progress fall within a leg (see advanceTram). The old model got monotonicity from its
//   shape — p' = p + (1-p)·dt/(dt+remaining), which can only rise — and paid for it with a Zeno asymptote
//   that never arrived, a floor under the remaining-time horizon so an overdue tram didn't stall, and a
//   0.97 cap to keep the marker off a stop it was never allowed to reach. All three are gone with it.
//
//   ARRIVAL IS OBSERVED, NOT ASSUMED. Progress reaching 1 means "the timeline says it should be there",
//   and the marker sits at the stop — but the LEG only advances when the plan itself moves on. A tram
//   held at a light past its stated time waits at the stop rather than sailing through it.

/** TramTracker quantises a LEG's duration to whole minutes, and floors it: across 659,864 consecutive
 *  pairs in 25,323 archived plans, EVERY gap was an exact multiple of 60s — 63.7% at 60s, 20.3% at 120s,
 *  3.8% at 180s, and 12.1% at ZERO, legs it claims take no time at all. Only the anchor (the first stop's
 *  time) is finer, and only slightly: ten distinct second values, all multiples of 6.
 *
 *  So "due at 0:01:00" means "due somewhere in [0:01:00, 0:02:00)", and a leg reported as 0s is really up
 *  to a minute — which is what dequantisePlan undoes. */
export const ETA_QUANTUM_MS = 60_000;

/** How long a tram stands at a stop before its stated time.
 *
 *  Measured, by replaying archived plans against the raw GTFS-R fixes (20 min of AM peak, ~1,730 matched
 *  pairs per variant; negative = the marker sits behind the real tram):
 *
 *    dwell 15s at the END      mean   +9 m   median |error| 118 m   ← this
 *    dwell 30s at the END      mean  +33 m   median |error| 119 m
 *    no dwell at all           mean  -19 m   median |error| 120 m
 *    dwell 15s at the START    mean  -51 m   median |error| 126 m
 *    dwell 30s at the START    mean  -74 m   median |error| 135 m
 *    the old creep + padding   mean   -7 m   median |error| 135 m
 *
 *  Two things fell out of that. The stand belongs at the END of a leg, because TramTracker's stated time
 *  behaves like a departure rather than an arrival — a stand at the near end double-counts the standing
 *  time already inside the interval between two predictions. And 30s, the figure the fleet-wide stationary
 *  share suggested (51% of in-service time, ~30s of a 60s leg), is too long for THIS purpose: the rest of
 *  that stationary time is signals and traffic spread along the leg, not standing at the stop.
 *
 *  Re-run it from data/vehicle-offset-samples/ or the archive before changing this. */
export const DWELL_MS = 15_000;

/** A stale track is dropped rather than extrapolated: a tram unseen this long has probably changed run. */
export const TRACK_TTL_MS = 10 * 60 * 1000;

/** One stop of a tram's plan: where, and when it was predicted to get there when the plan was captured. */
export type PlanStop = {
  /** TramTracker's stated arrival — what a rider is shown, never adjusted for motion. */
  eta: number;
  /** The time MOTION runs on: `eta` de-quantised when this stop shared its stated time with a neighbour
   *  (see dequantisePlan). Absent on a plan that hasn't been through that, where `eta` stands in. */
  motionEta?: number;
  stopNo: number;
};

/** The clock a stop's motion runs on — its spread time where it has one, else its stated one. */
const motionTime = (stop: PlanStop) => stop.motionEta ?? stop.eta;

/** Exponent of the trust curve — see driftGain. */
const DRIFT_TRUST_EXPONENT = 0.6;

/** How much of a measured residual to believe, given how old the fix that measured it is.
 *
 *  The gain IS an autocorrelation. The residual was measured at the fix's own instant and is being
 *  applied `age` seconds later, so what we need is how much of a residual still holds after that long —
 *  and that was measured on archived fixes: 0.80 at 45s, 0.64 at 90s, 0.45 at 135s.
 *
 *  Two endpoints are stipulated rather than measured. A fix taken NOW is fully predictive of itself, so
 *  the curve starts at 1. And trust reaches exactly zero where the sweep stops believing the fix at all
 *  (VEHICLES.staleSeconds, which applyPositionDrift gates on), so there is no cliff at that gate — the
 *  last fix before it is worth almost nothing, rather than 0.6 of everything.
 *
 *  `(1 - age/stale)^0.6` is the one-parameter family that fits the three measurements between those two
 *  endpoints: 0.841 / 0.660 / 0.435 against 0.80 / 0.64 / 0.45, so at worst 0.04 out. Least squares
 *  picks the exponent — 0.55 and 0.65 are both worse. A straight line misses by up to 0.20, and every
 *  exponential shifted to reach zero at 180s misses by 0.26 or more, because the true correlation there
 *  is still ~0.4: forcing it to zero has to bend the curve late, which is what the exponent does and a
 *  decaying exponential cannot.
 *
 *  The exponent being 0.6, the same number as the flat gain this replaced, is a coincidence — that was a
 *  gain, this is the shape of one. In practice it corrects harder than the old constant did, because
 *  most fixes are fresh: at the observed median age of 27s it returns 0.91, and only past ~100s does it
 *  fall below the old 0.6. */
export function driftGain(ageSeconds: number, staleSeconds: number): number {
  if (!(staleSeconds > 0)) return 0;
  const remaining = 1 - ageSeconds / staleSeconds;
  // Covers a fix from the future (negative age) as well as one already past the gate.
  if (remaining >= 1) return 1;
  if (remaining <= 0) return 0;
  return remaining ** DRIFT_TRUST_EXPONENT;
}
/** Beyond this, a residual is not drift. Two stops' spacing: a disagreement that big means the fix is on
 *  another run, another lap of a loop, or another tram — not this tram running early or late. */
export const DRIFT_MAX_METRES = 600;

/** How far to the SIDE a fix may sit and still be a measurement of this run. Beyond it, another street. */
export const MAX_FIX_OFFSET_METRES = 80;

/** IS ANYTHING TRUSTWORTHY SEEING THIS VEHICLE? — the verdict behind `TramSighting.fixTrusted`, which is
 *  what draws a tram solid rather than hollow (see observedIds in app/map/maps.tsx).
 *
 *  Not "the feed has a recent timestamp for it" but "the feed's position passed every test we have",
 *  asked of where WE said the vehicle was at the fix's own instant:
 *
 *   · STALE — older than VEHICLES.staleSeconds, and we no longer know anything current about it.
 *   · WRONG LEG — a heading that opposes ours condemns the entry outright. This is the route 30 case:
 *     its trams are tagged with the reverse leg, and a fix pointing the other way is not corroboration
 *     of anything. Skipped when either side states no heading.
 *   · OFF THE RUN — a fix that far to the SIDE is describing another street.
 *   · TOO BIG TO BE DRIFT — past DRIFT_MAX_METRES the fix condemns our estimate rather than supporting
 *     it, and a fix that condemns the estimate is not evidence for it.
 *
 *  Written out once because three callers have to reach the SAME verdict about the same fix or the map
 *  disagrees with itself: the live sweep (measureResidual, which keeps its own copy of the first three
 *  so it can count why each one failed), the archive replay, and the schedule-derived tram estimates. */
export function fixCorroborates(
  past: { bearing: number; lat: number; lon: number },
  fix: { bearing?: number | null; lat: number; lon: number },
  ageSeconds: number,
): boolean {
  if (ageSeconds < 0 || ageSeconds > VEHICLES.staleSeconds) return false;
  if (
    fix.bearing != null &&
    bearingDiff(fix.bearing, past.bearing) > VEHICLES.reversedBearingDegrees
  )
    return false;
  const { along, across } = alongAcross(past, fix);
  return across <= MAX_FIX_OFFSET_METRES && Math.abs(along) <= DRIFT_MAX_METRES;
}

/** How many consecutive comparisons must condemn the estimate before the map stops preferring it. Two,
 *  at the 15s recompute cadence, is ~30s of sustained disagreement. */
export const DISPUTE_STRIKES = 2;

/** Does a trustworthy observation say the ESTIMATE is wrong — not merely that the run is running late?
 *
 *  positionDrift is for small disagreements: it converts them into a few seconds of clock. This is the
 *  other end of the same measurement. Past DRIFT_MAX_METRES the two sources are not disagreeing about
 *  TIMING at all — no amount of early or late puts a tram two stops from where it is — so there is
 *  nothing to convert, and one of the two is simply wrong about where the tram is. The fix reached this
 *  point having passed every test we have for it (fresh, heading with us, close enough to our own line to
 *  be about this run), so the one left to doubt is the estimate.
 *
 *  It has to be said twice. A single fix can be wrong in ways those tests don't catch — route 30's
 *  entries carry another tram's position while agreeing about both heading and trip — so one
 *  disagreement buys a strike, and only DISPUTE_STRIKES consecutive ones demote.
 *
 *  `null` means no comparison was possible this cycle: no fix, a stale one, no published position at its
 *  instant, or a fix too far to the side to be about this run. That CLEARS the count rather than holding
 *  it. A demotion draws the reported position in place of the estimate, so one outliving the evidence
 *  for it would leave the map showing a fix nothing has confirmed for minutes — the exact failure the
 *  estimate is there to avoid. */
export function nextDispute(
  residualMetres: number | null,
  strikes: number,
): { disputed: boolean; strikes: number } {
  if (residualMetres == null) return { disputed: false, strikes: 0 };
  const next = Math.abs(residualMetres) > DRIFT_MAX_METRES ? strikes + 1 : 0;
  return { disputed: next >= DISPUTE_STRIKES, strikes: next };
}

/** Is the vehicle travelling AGAINST the run the feed says it is on — the wrong leg?
 *
 *  The sibling of nextDispute, asked of a heading instead of a distance, and demoting on the same
 *  evidence: `DISPUTE_STRIKES` consecutive disagreements. It exists because the feed's tram-to-trip
 *  binding is the weakest thing either source states — measured against TramTracker's own stop patterns,
 *  of 46 disagreements it could judge, TramTracker's trip was supported 22 times and the feed's none, and
 *  every one of those 22 was a DIRECTION INVERSION (route 30 reliably, but also 58, 59, 70, 82, 12, 1, 48
 *  and 109). The sweep used to overrule those; with TramTracker unavailable nothing does, and a tram drawn
 *  on the return leg is a tram drawn at the wrong end of its route.
 *
 *  A heading opposed by more than VEHICLES.reversedBearingDegrees is not lateness or a bend in the
 *  street: it is the other direction. One reading still buys only a strike — a tram reversing at a
 *  terminus, or a shape that doubles back on itself, can produce a single honest disagreement — and only
 *  two running demote.
 *
 *  `null` means no comparison was possible (the vehicle hasn't moved far enough for its travel to have a
 *  direction, or its position doesn't sit near the run's own line) and CLEARS the count, for the reason
 *  nextDispute clears: acting on evidence nothing has renewed is the failure this is here to avoid. */
export function nextWrongLeg(
  bearingDiffDegrees: number | null,
  strikes: number,
): { strikes: number; wrongLeg: boolean } {
  if (bearingDiffDegrees == null) return { wrongLeg: false, strikes: 0 };
  const next =
    bearingDiffDegrees > VEHICLES.reversedBearingDegrees ? strikes + 1 : 0;
  return { wrongLeg: next >= DISPUTE_STRIKES, strikes: next };
}

/** Turn "the reported position says we are N metres out" into a correction to the plan's clock.
 *
 *  The sweep already re-times a plan from a BOARD sighting (planOffset): the board says a stop is due at
 *  T while the plan said T', so the run has drifted by T−T'. A reported position is the same measurement
 *  taken in metres instead of seconds, from an independent source, and it converts through the leg's own
 *  pace — the leg knows both how far it is and how long it is meant to take.
 *
 *  Sign follows offsetMs: ahead of the fix ⇒ a POSITIVE correction, which pushes the plan's times later
 *  and so drags the estimate back.
 *
 *  Two things keep it honest. It is SHRUNK by `gain` rather than applied whole, because a residual is
 *  only partly predictive of the one that will apply when the correction lands — see driftGain, which is
 *  where that number comes from and why it depends on the fix's age. And because each cycle measures the
 *  residual against the ALREADY-corrected model, a gain at or below 1 makes this a first-order filter
 *  that converges rather than a loop that compounds.
 *
 *  Null when the leg has no pace to convert through, or the residual is too large to be drift. */
export function positionDrift(
  residualMetres: number,
  legMetres: number,
  legMs: number,
  gain: number,
): number | null {
  if (
    !Number.isFinite(residualMetres) ||
    Math.abs(residualMetres) > DRIFT_MAX_METRES
  )
    return null;
  if (legMetres <= 0 || legMs <= 0) return null;
  const msPerMetre = legMs / legMetres;
  return Math.round(residualMetres * msPerMetre * gain);
}

/** Spread runs of stops sharing one stated time across the quantum they were floored into.
 *
 *  12.1% of consecutive pairs come back with the SAME time, and 99% of those runs are exactly two stops.
 *  Left alone they read as a teleport: currentLeg jumps from "approaching A" to "B to C" the instant the
 *  shared time passes, so the marker crosses a whole stop spacing at once — a median 232 m, up to 662 m.
 *
 *  A shared time is a floor, not a claim that two stops are simultaneous, so the run is spread evenly
 *  inside the minute it was floored into: two stops become T and T+30s, three become T, T+20s, T+40s. The
 *  first member never moves and the last stays inside the quantum, so the stop after the run (T+60s or
 *  later) keeps its own time and the ordering holds.
 *
 *  Written to `motionEta`, never to `eta`: the arrival SHOWN to a rider stays as TramTracker stated it. */
export function dequantisePlan(plan: PlanStop[]): PlanStop[] {
  const out = plan.map((stop) => ({ ...stop, motionEta: stop.eta }));
  for (let start = 0; start < out.length;) {
    let end = start;
    while (end + 1 < out.length && out[end + 1].eta === out[start].eta) end++;
    const count = end - start + 1;
    if (count > 1)
      for (let index = start; index <= end; index++)
        out[index].motionEta =
          out[start].eta + ((index - start) * ETA_QUANTUM_MS) / count;
    start = end + 1;
  }
  return out;
}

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
    // Motion times, not stated ones: two stops sharing a stated time would otherwise fall behind at the
    // same instant, and the leg between them would never be current at all (see dequantisePlan).
    if (motionTime(plan[index]) + offsetMs > now)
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
  /** Whether a trusted fix has condemned this tram's estimate on DISPUTE_STRIKES consecutive
   *  comparisons, and the running count — see nextDispute. While `disputed`, the map prefers the
   *  reported position for this tram instead of the estimate. */
  disputed: boolean;
  disputeStrikes: number;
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
  /** The plan was SYNTHESISED from a board sighting, not captured from TramTracker.
   *
   *  Its stops are the route-direction chain and its times are arithmetic — the leg's length at the
   *  fleet's measured pace — which is enough to place the tram along a leg and nothing like enough to
   *  publish. A captured plan's times ARE TramTracker's predictions, and the sweep accumulates them into
   *  the per-stop estimates it presents as TramTracker's; a synthesised one must never reach that list,
   *  or the timeline shows invented times in the column a rider trusts. See the estimate accumulation
   *  in the sweep, which skips these. */
  synthetic?: boolean;
  up: boolean;
};

/** How far along the leg the timeline puts the tram: 0 while it stands at the stop behind, rising through
 *  the running phase, 1 once it should be at the next stop.
 *
 *  Pure — the clock is the only input, so nothing accumulates and nothing needs replaying. The caller
 *  holds the monotonic guarantee (see the header).
 *
 *  A leg with no room to stand in is run through linearly instead. After dequantisePlan the shortest is
 *  30s; at that length the quantum's floor is the whole story, and inventing a stand inside it would hold
 *  the tram still for the entire leg. */
export function legProgress(
  prev: PlanStop,
  next: PlanStop,
  offsetMs: number,
  now: number,
): number {
  const left = motionTime(prev) + offsetMs;
  const due = motionTime(next) + offsetMs;
  const leg = due - left;
  if (leg <= 0) return 1;
  // RUN, then STAND — the stand is at the far end, and the tram reaches the stop a dwell before its
  // stated time. Which is measured, not assumed: putting the stand at the near end (hold at the stop
  // behind, then run) left the marker 74 m behind the real tram at a 30s dwell and 51 m at 15s, while
  // this way round comes out at +33 m and +9 m. The stated time behaves like a DEPARTURE.
  //
  // A leg with no room to stand in is run through whole: at that length the quantum's floor is the
  // entire story and a stand would swallow the leg.
  const runFor = Math.max(leg - DWELL_MS, 0);
  if (runFor === 0) return clamp01((now - left) / leg);
  return clamp01((now - left) / runFor);
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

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

/** A board sighting of one tram, as far as splitting them into runs needs: when, and which run it said. */
export type RunSighting = { at: number; dest: string; routeNo: string };

/** How far a sighting may step BACKWARDS along the assigned trip and still be the same run.
 *
 *  TramTracker states most predictions to the whole minute, so neighbouring stops tie constantly — on
 *  route 109 at 07:20 on 28/11 positions 9 & 10, 11 & 12, 15 & 16, 19 & 20, 26 & 27 and 29 & 30 all did —
 *  and where the times carry seconds they can disagree by a few the wrong way. Neither is the tram
 *  turning round. A genuine new lap of a loop comes back minutes later, so two minutes is well clear of
 *  both. */
export const RUN_BACKSTEP_TOLERANCE_MS = 2 * 60_000;

/** One tram's board sightings, split into runs.
 *
 *  Returns the sightings that START a run, soonest first — the first is the run the tram is on now, the
 *  rest its later runs — and the sightings of the run in progress after its first (that first one is a
 *  run start, and has always been left out of this list).
 *
 *  Two boundaries:
 *
 *  DESTINATION CHANGE. Consecutive sightings share a route and destination while the tram is on one run,
 *  so a change starts the next — and its first sighting is roughly where that run begins.
 *
 *  END OF THE ASSIGNED TRIP, for a tram that has one (`positionOf` non-null; it gives a sighting's
 *  position on the trip, undefined for a stop the trip doesn't call at). The destination rule can't see a
 *  boundary the destination doesn't announce — every City Circle lap says "City Circle" — so a sighting
 *  that lands off the trip, or back before a stop already counted, is the next run. Only tested while
 *  still inside the first run: the trip describes ONE run, so past its end every sighting is off it by
 *  definition, and testing them all split a single return trip into a run per stop (tram 6071 came back
 *  as seven "Central Pier Docklands" services one stop apart).
 *
 *  ORDERED BY TIME, THEN BY POSITION ON THE TRIP. Sightings arrive in the order the boards were read,
 *  which is the sweep's stop list, not the route. Sorting on time alone left a tie in that order, and
 *  where the list reads a stop before the one preceding it on the route, the earlier stop looked like a
 *  step backwards and split the run in two — the second half listed as a "later run" with the same
 *  destination as the one in progress. Measured 28/11: StopNo 1727 is read just before 1729 (Barkers Rd &
 *  High St, one stop earlier on route 109), the two tie to the minute, and three trams on that route
 *  showed a phantom "Port Melbourne" service minutes behind their own; tram 6065 on route 30 listed
 *  three St Vincents Plaza services 1-14 minutes apart. Within an instant, stops the trip doesn't call at
 *  go last, so they can't interrupt the stops it does. And a step back inside RUN_BACKSTEP_TOLERANCE_MS
 *  is the predictions disagreeing, not a new lap, so it neither splits nor moves the high-water mark. */
export function splitSightingsIntoRuns<T extends RunSighting>(
  sightings: readonly T[],
  positionOf: ((sighting: T) => number | undefined) | null,
): { currentRun: T[]; runStarts: T[] } {
  const rank = (position: number | undefined) =>
    position ?? Number.MAX_SAFE_INTEGER;
  const ordered = sightings
    .map((sighting) => ({ sighting, position: positionOf?.(sighting) }))
    .sort(
      (a, b) =>
        a.sighting.at - b.sighting.at || rank(a.position) - rank(b.position),
    );
  const runStarts: T[] = [];
  const currentRun: T[] = [];
  let lastKey = "";
  let lastPosition = -1;
  let lastPositionAt = Number.NEGATIVE_INFINITY;
  for (const { sighting, position } of ordered) {
    const key = `${sighting.routeNo}|${sighting.dest}`;
    let pastEnd = false;
    if (positionOf && runStarts.length <= 1) {
      if (position == null) pastEnd = true;
      else if (position > lastPosition) {
        lastPosition = position;
        lastPositionAt = sighting.at;
      } else if (sighting.at - lastPositionAt > RUN_BACKSTEP_TOLERANCE_MS)
        pastEnd = true;
    }
    const boundary = key !== lastKey || pastEnd;
    if (runStarts.length <= 1 && !boundary) currentRun.push(sighting);
    if (!boundary) continue;
    lastKey = key;
    runStarts.push(sighting);
  }
  return { runStarts, currentRun };
}
