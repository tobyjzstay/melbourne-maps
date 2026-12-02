import { VEHICLES } from "@/app/constants";
import { alongAcross, bearingDiff } from "@/app/lib/geo";

// Where a tram is BETWEEN two stops, from a physical timeline. The sweep only learns "tram V reaches stop S
// at T", so the leg is modelled. A tram spends about half its in-service time stationary (archived GTFS-R:
// 13.9 and 17.4 km/h against a p90 of 28.3 and 35.3), ~59% of that at stops — so a leg is DWELL then RUN,
// with the stand centred on the stated time because that time is a floor (see ETA_QUANTUM_MS).
//
// Monotonicity is the caller's job: legProgress is a pure function of the clock, and advanceTram never lets
// published progress fall within a leg. Arrival is observed, not assumed: progress 1 parks the marker at the
// stop, but the leg only advances when the plan moves on.

/** TramTracker floors a leg's duration to whole minutes — across 659,864 archived pairs every gap was a
 *  multiple of 60 s, 12.1% of them zero — so "due at 0:01:00" means [0:01:00, 0:02:00). See
 *  dequantisePlan. */
export const ETA_QUANTUM_MS = 60_000;

/** How long a tram stands at a stop, at the END of a leg. Replayed against GTFS-R fixes (~1,730 pairs per
 *  variant), 15 s at the end gave mean +9 m and median |error| 118 m, beating 30 s, no dwell, and any dwell
 *  at the start (TramTracker's time behaves like a departure). The fleet's 51% stationary share suggests 30
 *  s, but much of that is signals and traffic along the leg. Re-run from data/vehicle-offset-samples/ or the
 *  archive before changing this. */
export const DWELL_MS = 15_000;

/** A stale track is dropped rather than extrapolated: a tram unseen this long has probably changed run. */
export const TRACK_TTL_MS = 10 * 60 * 1000;

export type PlanStop = {
  /** TramTracker's stated arrival — what a rider is shown, never adjusted for motion. */
  eta: number;
  /** The time MOTION runs on: `eta` de-quantised when this stop shared its stated time with a neighbour
   *  (see dequantisePlan). Absent on a plan that hasn't been through that, where `eta` stands in. */
  motionEta?: number;
  stopNo: number;
};

const motionTime = (stop: PlanStop) => stop.motionEta ?? stop.eta;

/** Exponent of the trust curve — see driftGain. */
const DRIFT_TRUST_EXPONENT = 0.6;

/** How much of a measured residual to believe, given the fix's age: an autocorrelation, measured on archived
 *  fixes as 0.80 at 45 s, 0.64 at 90 s and 0.45 at 135 s. `(1 - age/stale)^0.6` fits those to within 0.04 and
 *  runs from 1 now to 0 at VEHICLES.staleSeconds, so there's no cliff at the stale gate. At the median fix
 *  age (27 s) it returns 0.91. */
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

/** Whether the feed's position for a vehicle passes every test — the verdict behind TramSighting.fixTrusted,
 *  which draws a tram solid rather than hollow. It fails when STALE, on the WRONG LEG (a heading opposing
 *  ours; route 30's trams carry the reverse leg), OFF THE RUN (too far to the side), or TOO BIG to be drift.
 *  Shared so the live sweep, the archive replay and the scheduled estimates reach the same verdict. */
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

/** Whether a trusted fix says the ESTIMATE is wrong, not merely late: past DRIFT_MAX_METRES no timing
 *  explains the gap. A fix can still be wrong in ways the tests miss (route 30 carries another tram's
 *  position), so it takes DISPUTE_STRIKES in a row to demote. `null` — no comparison possible — clears the
 *  count, so a demotion can't outlive its evidence. */
export function nextDispute(
  residualMetres: number | null,
  strikes: number,
): { disputed: boolean; strikes: number } {
  if (residualMetres == null) return { disputed: false, strikes: 0 };
  const next = Math.abs(residualMetres) > DRIFT_MAX_METRES ? strikes + 1 : 0;
  return { disputed: next >= DISPUTE_STRIKES, strikes: next };
}

/** Whether the vehicle travels against the run the feed says it's on. The feed's tram-to-trip binding is the
 *  weakest claim either source makes: every one of 22 judged disagreements was a direction inversion (route
 *  30 reliably, also 58, 59, 70, 82, 12, 1, 48 and 109). A heading past VEHICLES.reversedBearingDegrees is a
 *  strike; DISPUTE_STRIKES in a row demote, and null clears, as in nextDispute. */
export function nextWrongLeg(
  bearingDiffDegrees: number | null,
  strikes: number,
): { strikes: number; wrongLeg: boolean } {
  if (bearingDiffDegrees == null) return { wrongLeg: false, strikes: 0 };
  const next =
    bearingDiffDegrees > VEHICLES.reversedBearingDegrees ? strikes + 1 : 0;
  return { wrongLeg: next >= DISPUTE_STRIKES, strikes: next };
}

/** "The reported position says we are N metres out" as a correction to the plan's clock, through the leg's
 *  own pace — the measurement planOffset takes from a board, in metres. Positive when we're ahead of the fix,
 *  which pushes the plan later. Shrunk by `gain` (see driftGain); measured against the already-corrected
 *  model each cycle, a gain ≤ 1 converges. Null without a pace, or when too large to be drift. */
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

/** Spreads runs of stops sharing one stated time across the minute they were floored into (two stops become T
 *  and T+30 s): 12.1% of pairs share a time, and left alone the marker teleports a stop spacing (median 232
 *  m). Written to `motionEta` only; the time shown to a rider stays as TramTracker stated it. */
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

/** From the gap in the data: earliest-call leads sat at p99 +5.0 and +1.1 minutes, then nothing until +11, so
 *  five minutes falls in empty space. */
export const RUN_START_LEAD_MS = 5 * 60_000;

/** Whether a tram is waiting to start its run: nothing behind it, and its first call not imminent. AtLayover
 *  only covers trams TramTracker calls parked (tram 6045 sat at Docklands Stadium 13.6 minutes from its first
 *  call without it). Both halves are needed, since a tram on a long leg has no imminent call either. With no
 *  calls and no prediction this is false: hiding a tram takes positive evidence. */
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

/** The leg a tram is on — the first plan stop it hasn't reached, and the one before — from the clock alone,
 *  so it doesn't depend on which stop the boards sampled. `offsetMs` absorbs drift (see planOffset); null
 *  once the plan is exhausted. */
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

/** How much of a captured plan is still the current run. TramTracker's plan continues past the turnaround,
 *  and on an out-and-back route (route 58 at Peel St) the next run's entries overwrite this one's times: tram
 *  2116's first two stops showed its next trip's 21:08 and 21:09. Cut where the positions step backward along
 *  the trip; entries the trip can't place are passed over. */
export function runPlanEnd(positions: readonly (number | undefined)[]): number {
  let highWater = -1;
  for (let index = 0; index < positions.length; index++) {
    const position = positions[index];
    if (position == null) continue;
    if (position < highWater) {
      // Sustained, or it isn't a turnaround: a single step back is a transposed pair (tram 2075's Through Rd
      // before Union Rd cut a 58-stop run to six). One step of lookahead, as splitRecordedRuns uses.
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
  // Longest non-decreasing run by position; quadratic over one run's tens of stops.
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
  // The run starts at its first stop the trip can place: an unplaced stop after that (a short-working tail, a
  // diversion) is this run's, one before it is the previous run's. Route 30's two legs share no stop records,
  // so a tram at its turnaround held the leg it had just finished at the top of its list (tram 6057) — which
  // the sweep's direction filter can't catch, since tramRouteStops unions both legs' records.
  const firstPlaced = Math.min(...keep);
  return estimates.filter(
    (estimate, index) =>
      keep.has(index) ||
      (index > firstPlaced && positionOf(estimate.stopId) == null),
  );
}

export type TramTrack = {
  /** TramTracker said the tram was at a layover when this plan was captured. Cleared once the plan puts a
   *  stop behind the tram (its own account of departing), since a working plan isn't recaptured. */
  atLayover: boolean;
  /** Whether a trusted fix condemned the estimate DISPUTE_STRIKES times running (see nextDispute); while it
   *  has, the map prefers the reported position. */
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
  /** The tram's own stops on this run with their predicted arrivals: the previous stop must come from these,
   *  not the route's full list, and the times make the current leg derivable from the clock. */
  plan: PlanStop[];
  planCapturedAt: string;
  /** The leg being travelled. `prevStopNo` is null at the very start of a plan, where there's no leg yet. */
  prevStopNo: number | null;
  /** 0 = at the previous stop, 1 = at the next. Only ever increases within a leg. */
  progress: number;
  /** The run the plan belongs to. A change means the tram started something else and the plan is void. */
  routeNo: string;
  /** Synthesised from a board sighting rather than captured: its times are arithmetic, enough to place the
   *  tram along a leg but never to be published as TramTracker's predictions. */
  synthetic?: boolean;
  up: boolean;
};

/** How far along the leg the timeline puts the tram: 0 standing at the stop behind, 1 when it should be at
 *  the next. Pure; the caller holds monotonicity. A leg too short to stand in (30 s after dequantisePlan) is
 *  run through linearly. */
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
  // Run, then stand: the stand is at the far end, as measured for DWELL_MS (the stated time behaves like a
  // departure).
  const runFor = Math.max(leg - DWELL_MS, 0);
  if (runFor === 0) return clamp01((now - left) / leg);
  return clamp01((now - left) / runFor);
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** `progress` of the way from `from` to `to`, in a straight line. */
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

/** How far a sighting may step backwards along the trip and still be the same run. TramTracker predicts to
 *  the minute, so neighbouring stops tie constantly (six pairs on one route 109 trip), and times with seconds
 *  can disagree by a few. A genuine new lap comes back minutes later. */
export const RUN_BACKSTEP_TOLERANCE_MS = 2 * 60_000;

/** One tram's board sightings split into runs: the sightings that START a run, soonest first (the first is
 *  the run in progress), and the run in progress's sightings after its first.
 *
 *  A run ends when the route and destination change, or, for a tram with a trip, when a sighting lands off
 *  the trip or steps back before a stop already counted — which is what separates City Circle laps. That
 *  second test only runs inside the first run, since past the trip's end every sighting is off it (tram 6071
 *  came back as seven "Central Pier Docklands" runs).
 *
 *  Sorted by time, then by position on the trip: boards arrive in the sweep's stop-list order, and on a tie a
 *  later stop read first made the earlier one look like a step back. StopNo 1727 is read before 1729, which
 *  gave route 109 trams a phantom "Port Melbourne" run and tram 6065 three St Vincents Plaza runs. Off-trip
 *  stops sort last within an instant, and back-steps inside RUN_BACKSTEP_TOLERANCE_MS are ignored. */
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
