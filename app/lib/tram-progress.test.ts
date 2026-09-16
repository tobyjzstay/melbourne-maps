import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DRIFT_GAIN,
  DRIFT_MAX_METRES,
  DWELL_MS,
  ETA_QUANTUM_MS,
  RUN_START_LEAD_MS,
  awaitingRunStart,
  currentLeg,
  currentRunEstimates,
  dequantisePlan,
  interpolate,
  legProgress,
  planOffset,
  positionDrift,
  runPlanEnd,
} from "./tram-progress";

const SECOND = 1000;
const at = (s: number) => s * SECOND;

const stop = (stopNo: number, eta: number) => ({ stopNo, eta });

describe("legProgress", () => {
  // A 60s leg. With a 15s stand at the far end the tram runs 0:00 → 0:45 and then waits at the stop.
  const prev = stop(1, at(0));
  const next = stop(2, at(60));

  test("runs from the stop behind, arriving a dwell before the stated time", () => {
    assert.equal(legProgress(prev, next, 0, at(0)), 0);
    assert.equal(legProgress(prev, next, 0, at(22.5)), 0.5);
    assert.equal(legProgress(prev, next, 0, at(45)), 1);
  });

  test("stands at the stop for the last dwell of the leg", () => {
    // Where the stand goes is the whole finding: at the FAR end (stated time = departure), not the near
    // end. Measured, a near-end stand put the marker 51-74 m behind the real tram.
    assert.equal(legProgress(prev, next, 0, at(46)), 1);
    assert.equal(legProgress(prev, next, 0, at(59)), 1);
    assert.equal(DWELL_MS, at(15));
  });

  test("holds at the next stop once it should be there — arrival is observed, not assumed", () => {
    assert.equal(legProgress(prev, next, 0, at(90)), 1);
    assert.equal(legProgress(prev, next, 0, at(600)), 1);
  });

  test("shifts with the run's drift", () => {
    assert.equal(legProgress(prev, next, at(30), at(30)), 0);
    assert.equal(legProgress(prev, next, at(30), at(52.5)), 0.5);
    assert.equal(legProgress(prev, next, at(30), at(75)), 1);
  });

  test("a leg with no room to stand in is run through whole", () => {
    // 30s legs come out of dequantisePlan, and a plan can carry shorter; a stand would swallow the leg.
    const short = stop(2, at(15));
    assert.equal(legProgress(prev, short, 0, at(0)), 0);
    assert.equal(legProgress(prev, short, 0, at(7.5)), 0.5);
    assert.equal(legProgress(prev, short, 0, at(15)), 1);
  });

  test("progress is 1 before currentLeg hands over, so the marker waits at the stop", () => {
    const plan = [prev, next, stop(3, at(120))];
    assert.equal(currentLeg(plan, 0, at(50))?.next.stopNo, 2); // still this leg
    assert.equal(legProgress(prev, next, 0, at(50)), 1); // ...and already at the stop
    const handed = currentLeg(plan, 0, at(61));
    assert.equal(handed?.prev?.stopNo, 2);
    // A second into the new leg, so barely under way — 1s of a 45s run.
    assert.equal(
      Number(legProgress(handed!.prev!, handed!.next, 0, at(61)).toFixed(3)),
      0.022,
    );
  });

  test("is pure — the same clock always gives the same answer", () => {
    assert.equal(
      legProgress(prev, next, 0, at(31)),
      legProgress(prev, next, 0, at(31)),
    );
  });
});

describe("dequantisePlan", () => {
  test("spreads a shared pair across the minute it was floored into", () => {
    const plan = dequantisePlan([
      stop(1, at(0)),
      stop(2, at(60)),
      stop(3, at(60)),
      stop(4, at(120)),
    ]);
    assert.deepEqual(
      plan.map((s) => s.motionEta),
      [at(0), at(60), at(90), at(120)],
    );
    // The stated times a rider sees are untouched.
    assert.deepEqual(
      plan.map((s) => s.eta),
      [at(0), at(60), at(60), at(120)],
    );
  });

  test("spreads a triple into thirds of the quantum", () => {
    const plan = dequantisePlan([
      stop(1, at(0)),
      stop(2, at(0)),
      stop(3, at(0)),
    ]);
    assert.deepEqual(
      plan.map((s) => s.motionEta),
      [at(0), at(20), at(40)],
    );
  });

  test("never moves a stop past the next stated time", () => {
    const plan = dequantisePlan([
      stop(1, at(0)),
      stop(2, at(0)),
      stop(3, at(60)),
    ]);
    for (const s of plan)
      assert.ok(s.motionEta! < at(0) + ETA_QUANTUM_MS || s.eta >= at(60));
    assert.ok(plan[1].motionEta! < plan[2].motionEta!);
  });

  test("leaves a plan with no shared times alone", () => {
    const plan = dequantisePlan([
      stop(1, at(0)),
      stop(2, at(60)),
      stop(3, at(180)),
    ]);
    assert.deepEqual(
      plan.map((s) => s.motionEta),
      [at(0), at(60), at(180)],
    );
  });

  test("a shared pair becomes a leg currentLeg can actually be on", () => {
    // Before the spread both stops fell behind at the same instant, so the leg between them was never
    // current and the marker jumped a whole stop spacing.
    const plan = dequantisePlan([
      stop(1, at(0)),
      stop(2, at(60)),
      stop(3, at(60)),
    ]);
    const leg = currentLeg(plan, 0, at(75));
    assert.equal(leg?.prev?.stopNo, 2);
    assert.equal(leg?.next.stopNo, 3);
  });
});

describe("interpolate", () => {
  test("returns the midpoint at half progress", () => {
    const p = interpolate({ lat: 0, lon: 0 }, { lat: 10, lon: 20 }, 0.5);
    assert.deepEqual(p, { lat: 5, lon: 10 });
  });

  test("returns the endpoints at 0 and 1", () => {
    const from = { lat: -37.8, lon: 144.9 };
    const to = { lat: -37.7, lon: 145.0 };
    assert.deepEqual(interpolate(from, to, 0), from);
    assert.deepEqual(interpolate(from, to, 1), to);
  });
});

describe("currentLeg", () => {
  const plan = [
    { stopNo: 1, eta: at(60) },
    { stopNo: 2, eta: at(120) },
    { stopNo: 3, eta: at(180) },
  ];

  test("picks the first stop still ahead, with the one before it", () => {
    const leg = currentLeg(plan, 0, at(90));
    assert.equal(leg?.next.stopNo, 2);
    assert.equal(leg?.prev?.stopNo, 1);
  });

  test("has no previous stop before the plan's first arrival", () => {
    const leg = currentLeg(plan, 0, at(30));
    assert.equal(leg?.next.stopNo, 1);
    assert.equal(leg?.prev, null);
  });

  test("is independent of which stop the sweep happened to sample", () => {
    // the board might only have seen stop 3; the leg is still 1->2 at this time
    assert.equal(currentLeg(plan, 0, at(90))?.next.stopNo, 2);
  });

  test("shifts with the offset when the run is late", () => {
    // Unshifted, stop 1 is reached at 1:00 and by 2:20 the tram would be on the 2->3 leg. Running 90s
    // late it hasn't even made stop 1 yet (now due 2:30).
    assert.equal(currentLeg(plan, 0, at(140))?.next.stopNo, 3);
    assert.equal(currentLeg(plan, at(90), at(140))?.next.stopNo, 1);
  });

  test("returns null once the whole plan is behind", () => {
    assert.equal(currentLeg(plan, 0, at(999)), null);
  });
});

describe("planOffset", () => {
  const plan = [
    { stopNo: 1, eta: at(60) },
    { stopNo: 2, eta: at(120) },
  ];

  test("reports how late the run is running", () => {
    assert.equal(planOffset(plan, 2, at(150)), at(30));
  });

  test("is negative when the run is early", () => {
    assert.equal(planOffset(plan, 1, at(45)), at(-15));
  });

  test("is null for a stop the plan doesn't contain", () => {
    assert.equal(planOffset(plan, 99, at(10)), null);
  });
});

describe("currentRunEstimates", () => {
  const due = (stopId: string, minute: number) => ({
    stopId,
    estimated: `2026-09-04T05:${String(minute).padStart(2, "0")}:00Z`,
  });
  // stopId → its position on the assigned trip.
  const on = (positions: Record<string, number>) => (stopId: string) =>
    positions[stopId];

  test("1010: drops the next lap's stops and keeps this lap's second visit", () => {
    // The City Circle gives New Quay Prom two records: 18037 is seq 26 of the lap ending, 18039 is seq 2
    // of the next. Both 05:52 entries are the same minute, so only the trip's order separates them.
    const estimates = [
      due("18183", 50), // seq 25, this lap
      due("18038", 52), // seq 1, next lap
      due("18037", 52), // seq 26, this lap
      due("18039", 53), // seq 2, next lap
    ];
    const kept = currentRunEstimates(
      estimates,
      on({ "18183": 25, "18038": 1, "18037": 26, "18039": 2 }),
    );
    assert.deepEqual(
      kept.map((estimate) => estimate.stopId),
      ["18183", "18037"],
    );
  });

  test("2118: drops a stale entry that came FIRST rather than the fresh ones", () => {
    // Queen Victoria Market #9 is further along the trip than the two stops predicted after it, so a
    // greedy walk from the earliest entry would have kept the leftover and dropped the live pair.
    const estimates = [
      due("qvm", 30),
      due("queensberry", 32),
      due("victoria", 33),
    ];
    const kept = currentRunEstimates(
      estimates,
      on({ qvm: 27, queensberry: 25, victoria: 26 }),
    );
    assert.deepEqual(
      kept.map((estimate) => estimate.stopId),
      ["queensberry", "victoria"],
    );
  });

  test("keeps a run that only ever goes forward", () => {
    const estimates = [due("a", 10), due("b", 12), due("c", 15)];
    assert.equal(
      currentRunEstimates(estimates, on({ a: 3, b: 4, c: 9 })).length,
      3,
    );
  });

  test("keeps a stop the trip doesn't have — it contradicts nothing", () => {
    const estimates = [due("a", 10), due("x", 11), due("b", 12)];
    const kept = currentRunEstimates(estimates, on({ a: 3, b: 4 }));
    assert.deepEqual(
      kept.map((estimate) => estimate.stopId),
      ["a", "x", "b"],
    );
  });

  test("6057: drops the previous leg's stops from the top of the list", () => {
    // Route 30's legs are stop-disjoint, so the leg the tram just finished contributes stops the current
    // trip cannot place — and they sort earliest. Docklands #D1 and Central Pier #D2 (the inbound
    // records, 20981/18183) came before the outbound run's own first stop.
    const estimates = [
      due("20981", 48), // previous leg, no position on this trip
      due("18183", 51), // previous leg, no position on this trip
      due("18052", 54), // this run's first stop, seq 1
      due("18040", 55), // seq 2
      due("46864", 58), // seq 3
    ];
    const kept = currentRunEstimates(
      estimates,
      on({ "18052": 1, "18040": 2, "46864": 3 }),
    );
    assert.deepEqual(
      kept.map((estimate) => estimate.stopId),
      ["18052", "18040", "46864"],
    );
  });

  test("keeps an unplaced stop AFTER the run's first placed one (a short-working tail)", () => {
    // The counterpart to the case above: the tail beyond the pattern's end is the tram's own, and must
    // survive. Only stops ahead of the run's first placed stop are previous-leg leftovers.
    const estimates = [due("a", 10), due("b", 12), due("tail", 15)];
    const kept = currentRunEstimates(estimates, on({ a: 3, b: 4 }));
    assert.deepEqual(
      kept.map((estimate) => estimate.stopId),
      ["a", "b", "tail"],
    );
  });

  test("leaves a list of one alone", () => {
    const estimates = [due("a", 10)];
    assert.equal(currentRunEstimates(estimates, on({ a: 3 })).length, 1);
  });
});

// Route 30's two legs share NOT ONE of their ten stop ids, so once the history crosses the turnaround
// every new prediction is unplaceable by the trip — indistinguishable, by position alone, from the
// short-working tail the rule above deliberately keeps. Tram 6021 listed St Vincents → Docklands and then
// the whole way back, twenty rows for a ten-stop run. The next run's own stops are what separate them.
describe("currentRunEstimates — a later run's stops", () => {
  const OUTBOUND = [
    "18052",
    "18040",
    "46864",
    "46865",
    "18045",
    "18046",
    "46867",
    "18049",
    "18050",
    "18051",
  ];
  const RETURN = [
    "17895",
    "18009",
    "18010",
    "46868",
    "18030",
    "46866",
    "18033",
    "46863",
    "20981",
    "18183",
  ];
  const tripOrder = new Map(OUTBOUND.map((stopId, index) => [stopId, index]));
  const positionOf = (stopId: string) => tripOrder.get(stopId);
  // Time-ordered, as the sweep builds it: this leg, then the next one.
  const estimates = [...OUTBOUND, ...RETURN].map((stopId, index) => ({
    stopId,
    estimated: `2026-09-11T10:${String(10 + index).padStart(2, "0")}:00Z`,
  }));

  test("6021: cuts the next leg off the current run", () => {
    const kept = currentRunEstimates(
      estimates,
      positionOf,
      new Set(RETURN),
    ).map((e) => e.stopId);
    assert.deepEqual(kept, OUTBOUND, "the outbound leg alone");
  });

  test("without the next run's stops it still appends the whole leg", () => {
    // The behaviour being fixed — kept as the record of why the extra argument exists.
    const kept = currentRunEstimates(estimates, positionOf).map(
      (e) => e.stopId,
    );
    assert.equal(kept.length, 20);
  });

  test("keeps a short-working tail, which is the case that looks the same", () => {
    // Unplaced stops trailing the run, but NOT belonging to a later run: the tram continuing past the
    // pattern's end. These must survive — dropping them is what this rule exists to avoid.
    const withTail = [
      ...estimates.slice(0, 10),
      { stopId: "99001", estimated: "2026-09-11T10:21:00Z" },
      { stopId: "99002", estimated: "2026-09-11T10:22:00Z" },
    ];
    const kept = currentRunEstimates(withTail, positionOf, new Set(RETURN)).map(
      (e) => e.stopId,
    );
    assert.deepEqual(kept, [...OUTBOUND, "99001", "99002"]);
  });

  test("a later-run stop the current trip also serves is not a cut point", () => {
    // Loop routes where the legs DO share stops: the trip can place it, so it is this run's, and cutting
    // there would truncate a run mid-way.
    const shared = new Set([...RETURN, "18049"]); // 18049 is on the outbound trip
    const kept = currentRunEstimates(estimates, positionOf, shared).map(
      (e) => e.stopId,
    );
    assert.deepEqual(kept, OUTBOUND);
  });

  test("an empty later-run set changes nothing", () => {
    assert.deepEqual(
      currentRunEstimates(estimates, positionOf, new Set()).map(
        (e) => e.stopId,
      ),
      currentRunEstimates(estimates, positionOf).map((e) => e.stopId),
    );
  });
});

// Route 58 turns at the top of Peel St, so Queensberry St and Victoria St are the second and third stops
// of consecutive runs. TramTracker's plan keeps going past the turnaround, and because the stop history
// is keyed by stop id, the next run's entry for those two OVERWROTE the current run's — putting the next
// run's 21:08 and 21:09 on tram 2116's first two rows while the rest of its run read a consistent +7.
describe("runPlanEnd", () => {
  // The current run walks the trip: seq 1, 2, 3, … then the plan turns round and starts again at 2.
  const THIS_RUN = [1, 2, 3, 4, 7, 9, 12, 18, 24, 29];
  const NEXT_RUN = [2, 3, 4, 7];

  test("2116: cuts the plan where it steps back into the next run", () => {
    assert.equal(runPlanEnd([...THIS_RUN, ...NEXT_RUN]), THIS_RUN.length);
  });

  test("keeps a plan that only ever goes forward", () => {
    assert.equal(runPlanEnd(THIS_RUN), THIS_RUN.length);
  });

  test("passes over stops the trip cannot place", () => {
    // A diversion or short-working tail has no position and must not end the run.
    assert.equal(runPlanEnd([1, 2, undefined, 3, undefined, 4]), 6);
  });

  test("an unplaceable stop does not hide a step backwards after it", () => {
    assert.equal(runPlanEnd([1, 5, undefined, 2]), 3);
  });

  test("a repeated position is not a step backwards", () => {
    // Two stop_times at the same position is a loop's second record, not a turnaround.
    assert.equal(runPlanEnd([1, 2, 2, 3]), 4);
  });

  test("a plan with no assigned trip is left whole", () => {
    // No trip means no positions at all, so there is nothing to walk — the list stands.
    assert.equal(runPlanEnd([undefined, undefined, undefined]), 3);
  });

  test("an empty plan is length zero", () => {
    assert.equal(runPlanEnd([]), 0);
  });

  test("a plan that turns round immediately keeps only its first stop", () => {
    assert.equal(runPlanEnd([9, 1, 2, 3]), 1);
  });
});

// A tram the map should not draw because it has not started: nothing TramTracker knows about it is
// behind it, and its first call is still minutes away. The sibling of TramTracker's own AtLayover flag —
// see awaitingRunStart, and layoverIds, which unions the two.
describe("awaitingRunStart", () => {
  const NOW = Date.parse("2026-09-11T10:01:00Z"); // 20:01 Melbourne
  const at = (minutes: number) => ({
    estimated: new Date(NOW + minutes * 60_000).toISOString(),
  });

  // Tram 6045 at 20:01: no plan, no stop behind it, first call 13.6 minutes away. It sat on the map at
  // Docklands Stadium looking like a running tram for a quarter of an hour.
  test("6045: a board sighting minutes away, with nothing behind it", () => {
    assert.equal(
      awaitingRunStart([], new Date(NOW + 13.6 * 60_000).toISOString(), NOW),
      true,
    );
  });

  test("a tram with a stop behind it is running, however far off the next one is", () => {
    assert.equal(awaitingRunStart([at(-2), at(14)], null, NOW), false);
  });

  // The common case: a board names a tram at the stop it has just reached, a minute or so in the past.
  test("a call in the past is running", () => {
    assert.equal(
      awaitingRunStart([], new Date(NOW - 80_000).toISOString(), NOW),
      false,
    );
  });

  test("a call inside the lead time is about to depart, not waiting", () => {
    assert.equal(
      awaitingRunStart([], new Date(NOW + 60_000).toISOString(), NOW),
      false,
    );
    assert.equal(
      awaitingRunStart([at(RUN_START_LEAD_MS / 60_000)], null, NOW),
      false,
    );
  });

  test("one second past the lead time is waiting", () => {
    assert.equal(
      awaitingRunStart(
        [{ estimated: new Date(NOW + RUN_START_LEAD_MS + 1000).toISOString() }],
        null,
        NOW,
      ),
      true,
    );
  });

  // Hiding a tram takes positive evidence that it is parked; knowing nothing is not that.
  test("nothing known at all is not a claim", () => {
    assert.equal(awaitingRunStart([], null, NOW), false);
    assert.equal(awaitingRunStart([], undefined, NOW), false);
  });

  test("an unparseable time is ignored rather than believed", () => {
    assert.equal(
      awaitingRunStart([{ estimated: "nonsense" }], null, NOW),
      false,
    );
    assert.equal(
      awaitingRunStart([{ estimated: "nonsense" }, at(20)], null, NOW),
      true,
    );
  });
});

// A single step back is a transposition, not a turnaround. Tram 2075's inbound run held one — Through Rd
// at 19:05:00 before Union Rd at 19:05:12, a pair TramTracker's own names and coordinates disagree on —
// and cutting there reduced a 58-stop run to its first six, so the stop timeline showed two minutes of a
// journey that took an hour.
describe("runPlanEnd — one step back is not a turnaround", () => {
  test("2075: a lone transposition is passed over", () => {
    assert.equal(runPlanEnd([0, 1, 2, 4, 3, 5, 6, 7]), 8);
  });

  test("a sustained reversal still ends the run", () => {
    assert.equal(runPlanEnd([0, 1, 2, 3, 1, 2, 3]), 4);
  });

  // The 2116 case the cut exists for: the plan runs on into the next journey.
  test("2116: the next run's stops are still cut off", () => {
    assert.equal(runPlanEnd([5, 6, 7, 8, 1, 2, 3, 4]), 4);
  });

  test("a reversal at the very end, with nothing after it, still cuts", () => {
    assert.equal(runPlanEnd([0, 1, 2, 1]), 3);
  });

  test("unplaceable stops are passed over rather than ending it", () => {
    assert.equal(runPlanEnd([0, undefined, 1, undefined, 2]), 5);
  });
});

describe("positionDrift", () => {
  // A 300 m leg scheduled to take 60s — 5 m/s, so 100 m of error is 20s of clock.
  const LEG_M = 300;
  const LEG_MS = 60_000;

  test("converts metres of error into milliseconds of plan drift", () => {
    // 100 m ahead × 0.6 gain = 60 m worth of correction = 12s at this leg's pace.
    assert.equal(positionDrift(100, LEG_M, LEG_MS), 12_000);
  });

  test("is signed like offsetMs — ahead of the fix pushes the plan later", () => {
    assert.ok(positionDrift(100, LEG_M, LEG_MS)! > 0);
    assert.equal(positionDrift(-100, LEG_M, LEG_MS), -12_000);
  });

  test("shrinks the residual rather than believing it whole", () => {
    // The uncorrected conversion would be 20s; the gain holds it to 12s because successive residuals
    // only correlate 0.6-0.8.
    assert.ok(Math.abs(positionDrift(100, LEG_M, LEG_MS)!) < 20_000);
    assert.equal(DRIFT_GAIN, 0.6);
  });

  test("refuses a residual too large to be drift", () => {
    assert.equal(positionDrift(DRIFT_MAX_METRES + 1, LEG_M, LEG_MS), null);
    assert.equal(positionDrift(-DRIFT_MAX_METRES - 1, LEG_M, LEG_MS), null);
  });

  test("refuses a leg with no pace to convert through", () => {
    assert.equal(positionDrift(100, 0, LEG_MS), null);
    assert.equal(positionDrift(100, LEG_M, 0), null);
  });

  test("converges rather than compounding when applied repeatedly", () => {
    // Each cycle measures the residual against the already-corrected model, so a gain under 1 is a
    // first-order filter: a standing 100 m error decays instead of oscillating.
    let residual = 100;
    const seen: number[] = [];
    for (let cycle = 0; cycle < 5; cycle++) {
      const correction = positionDrift(residual, LEG_M, LEG_MS)!;
      residual -= (correction / LEG_MS) * LEG_M; // the correction moves us back by that much
      seen.push(Math.round(residual));
    }
    assert.deepEqual(seen, [40, 16, 6, 3, 1]);
  });
});
