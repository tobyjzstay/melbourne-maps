import { frameAt } from "@/app/api/archive-store";
import {
  getTramDirectory,
  sweepGeometry,
  sweepRouteNo,
} from "@/app/api/tram-sweep";
import {
  awaitingRunStart,
  currentLeg,
  currentRunEstimates,
  interpolate,
  runPlanEnd,
  type PlanStop,
} from "@/app/lib/tram-progress";
import cache from "memory-cache";
import { mainPatternPositions, splitRecordedRuns } from "@/app/api/tram-runs";
import { readTramHistoryAsAt } from "@/app/api/tram-index";
import { RouteType } from "@/types/gtfs";
import type { TramSighting, TramSweep } from "@/types/tram-sweep";
import type { ScanRun, FleetScan } from "@/scripts/scan-tram-fleet";
import type { StopScan } from "@/scripts/scan-tram-stops";
import {
  getTramTrackerStopNos,
  gtfsStopIdsForStopNos,
  mergePredictions,
  type TtStopPrediction,
} from "./tramtracker";
import {
  coherentShapeForTrip,
  getRouteIdByNumber,
  matchTramServiceTrips,
  matchTramTrip,
  stopOrderForTrip,
} from "./util";

// The tram picture as it was at a past instant, rebuilt from the archive.
//
// The live sweep (app/api/tram-sweep.ts) reads the same two TramTracker endpoints this reads off disk —
// stop boards for WHICH trams exist, the per-tram run for what each one is DOING — so the reduction here
// is deliberately the same shape as the one there, and shares its geometry (see sweepGeometry) and its
// trip matching (matchTramTrip, then the whole-fleet settlement) rather than approximating them.
//
// What it cannot share is the live sweep's memory. That accumulates across sweeps in module state — the
// interpolation track, the per-run estimate history, the last run key — and running a replay through it
// would overwrite the live map's own picture with a reading from last Tuesday. So this is a separate,
// stateless path, and the two differences that follow from that are called out at their sites:
//
//  · POSITION comes from two archived frames rather than a running track. The plan only ever lists stops
//    AHEAD, so an earlier frame supplies the stop the tram has since passed and the leg becomes
//    measurable. Without one the tram sits on its next stop, which is the same fallback the live sweep
//    uses before it has a track.
//  · `runStartKnown` is always false. It means "we watched this run begin", and a snapshot watched
//    nothing. The client uses it to decide whether it may drop the scheduled pattern's earlier rows;
//    false is the conservative answer, so a historical timeline shows the whole pattern.
//
// Trams only: the archive holds the tram GTFS-R feeds and the TramTracker scans, because that is what
// archive-trams.ts was written to capture. There is no stored history for trains or buses.

/** How far back to look for the frame that supplies a tram's PASSED stop. Fleet scans land every ~2
 *  minutes; a tram covers a stop or two in that time, which is exactly the leg we want to measure. Too
 *  far back and the "previous" stop is several stops behind, making the interpolation a long straight
 *  line across a bend. */
const PRIOR_FRAME_MS = 4 * 60_000;
/** Same cap the live sweep puts on how many trips one tram may offer — see MAX_TRIP_CANDIDATES there. */
const MAX_TRIP_CANDIDATES = 3;
const SWEEP_CACHE_PREFIX = "history:sweep:v1:";
const SWEEP_CACHE_MS = 10 * 60_000;

/** What a caller gets for an instant the archive cannot describe: an empty sweep, not an error, so a gap
 *  in the capture reads as "we hold nothing for then" rather than breaking the surface asking. */
export function emptySweep(at: number): TramSweep {
  return {
    trams: [],
    remembered: [],
    // A replay reconstructs what the sweep PUBLISHED; the unplaced-run store is live-process state
    // (see unplacedRuns), so there is nothing archived to rebuild it from.
    unplaced: [],
    stopsPolled: 0,
    stopsFailed: 0,
    sweptAt: new Date(at).toISOString(),
    positionsAt: new Date(at).toISOString(),
    durationMs: 0,
  };
}

/** One tram out of the snapshot, for the per-vehicle endpoints — same reduction, so they cannot disagree. */
export async function sweptTramAt(
  at: number,
  vehicleNo: number,
): Promise<TramSighting | null> {
  const sweep = await sweepFromArchive(at);
  return sweep?.trams.find((tram) => tram.vehicleNo === vehicleNo) ?? null;
}

/** The archived per-tram run behind that sighting, as TramTracker served it — for the debug panel. */
export function archivedRunAt(at: number, vehicleNo: number): ScanRun | null {
  const fleet = parseJsonFrame<FleetScan>(frameAt("tt-fleet", at)?.body);
  return fleet?.runs[String(vehicleNo)] ?? null;
}

/**
 * One stop's TramTracker board as it stood at `at`, in the same shape the live board is served in.
 *
 * Two sources merged, mirroring fetchStopPredictions:
 *
 *  · THE ARCHIVED BOARD for this stop. A full-network scan, so every stop has one — unlike the live
 *    sweep, which polls a curated ~380 of 1658. It is the only source carrying the scheduled rows with
 *    no tram assigned yet (VehicleNo 0/-1), and it wins on a tram both sources describe, being that
 *    stop's own reading.
 *  · THE FLEET'S PLANS, inverted by stop, from the snapshot's sweep. A board is capped at three rows per
 *    route; the plans are not, which on the shared city corridors is the difference between one tram
 *    heading your way and all of them. They also carry the trip the sweep placed each call on, which is
 *    what tells a terminating call from a departing one.
 */
export async function archivedStopBoardAt(
  at: number,
  gtfsStopId: string,
): Promise<TtStopPrediction[] | null> {
  const stopNos = await getTramTrackerStopNos(gtfsStopId);
  if (stopNos.length === 0) return null;
  const boards = parseJsonFrame<StopScan>(frameAt("tt-boards", at)?.body);
  const fromBoard: TtStopPrediction[] = [];
  for (const stopNo of stopNos)
    for (const row of boards?.boards[String(stopNo)] ?? []) {
      if (!row.predicted) continue;
      fromBoard.push({
        // HeadBoardRouteNo is the displayed number and carries the variant suffix ("67a" for a
        // short-working); RouteNo is the bare base. Prefer the former, as the live board does.
        routeNo: String(row.headBoardRouteNo || row.routeNo || ""),
        destination: row.destination,
        predicted: row.predicted,
        vehicleNo: row.vehicleNo,
        tripId: null, // TramTracker's own board names no trip
        isLowFloor: row.lowFloor,
        airConditioned: row.airConditioned,
      });
    }

  const sweep = await sweepFromArchive(at);
  const listed = new Set(fromBoard.map((row) => row.vehicleNo).filter(Boolean));
  const fromPlans: TtStopPrediction[] = [];
  for (const tram of sweep?.trams ?? []) {
    if (listed.has(tram.vehicleNo)) continue;
    for (const estimate of tram.estimates) {
      if (estimate.stopId !== gtfsStopId) continue;
      fromPlans.push({
        routeNo: tram.headBoardRouteNo || tram.routeNo,
        destination: tram.destination,
        predicted: estimate.estimated,
        vehicleNo: tram.vehicleNo,
        tripId: tram.tripId,
        isLowFloor: tram.lowFloor,
        airConditioned: tram.airConditioned,
      });
    }
  }
  // Reduced by the live path's own merge: deduped per tram (or per route+time for a row with no tram
  // assigned yet) and time-sorted, so a stop mapping to several StopNos doesn't list a tram twice.
  const rows = mergePredictions([fromBoard, fromPlans]);
  return rows.length ? rows : null;
}

function parseJsonFrame<T>(body: Uint8Array | undefined): T | null {
  if (!body) return null;
  try {
    return JSON.parse(Buffer.from(body).toString("utf8")) as T;
  } catch {
    return null;
  }
}

/** A tram's archived run as the plan the live sweep would have captured: stops ahead, with their ETAs. */
function planOf(run: ScanRun | undefined): PlanStop[] {
  if (!run) return [];
  const stops: PlanStop[] = [];
  for (const stop of run.stops) {
    // The scanner already corrected these for the endpoint's after-midnight +24h defect (see sameDayAs),
    // so unlike the live capture there is nothing to re-anchor here.
    const eta = stop.predicted ? Date.parse(stop.predicted) : NaN;
    if (typeof stop.stopNo === "number" && !Number.isNaN(eta))
      stops.push({ stopNo: stop.stopNo, eta });
  }
  return stops;
}

/**
 * Whether two frames describe the SAME run, so the earlier one's stops may be read as this run's past.
 *
 * The live sweep drops its accumulated stops whole when a tram starts a different run, and this is the
 * archive's version of that test. Without it a tram that turned round between the two frames gets a plan
 * spanning both journeys, and the stop-pattern match anchors on where the PREVIOUS run began: measured
 * over a morning peak, 57 of 251 pattern matches landed more than ten minutes from the tram's own
 * prediction, several of them nearly the three-hour horizon out.
 *
 * Route, headboard and direction together are what the live sweep's run key is built from — a tram
 * continuing one run keeps all three, and a turnaround flips `up` even when the route is unchanged.
 */
export function sameRun(
  prior: ScanRun | undefined,
  current: ScanRun | undefined,
) {
  return (
    !!prior &&
    !!current &&
    prior.routeNo === current.routeNo &&
    prior.headBoardRouteNo === current.headBoardRouteNo &&
    prior.up === current.up
  );
}

/**
 * One plan covering the stops behind the tram as well as ahead of it.
 *
 * Each archived frame lists only what was still to come when it was taken, so the tram's own position is
 * always at the very start of it — there is no leg to sit on. An earlier frame from the same run has the
 * stops it has since passed, with the last time TramTracker predicted for each. Merged newest-wins and
 * sorted by ETA, the result is a plan the tram is somewhere in the MIDDLE of, which is what currentLeg
 * needs.
 *
 * Only the earlier stops are taken. Anything the prior frame put at or after the current plan's first
 * stop is a prediction the current frame has had the chance to restate and didn't — it belongs to the
 * next run, or the tram is no longer going there.
 */
export function mergePlans(prior: PlanStop[], current: PlanStop[]): PlanStop[] {
  const byStop = new Map<number, number>();
  const firstAhead = current[0]?.eta ?? Infinity;
  for (const stop of prior)
    if (stop.eta < firstAhead) byStop.set(stop.stopNo, stop.eta);
  // The current frame is the fresher word on any stop both describe.
  for (const stop of current) byStop.set(stop.stopNo, stop.eta);
  return [...byStop]
    .map(([stopNo, eta]) => ({ stopNo, eta }))
    .sort((a, b) => a.eta - b.eta);
}

/** How far back to read a tram's recorded calls for the run it is on. A tram's run is at most ~90
 *  minutes; the extra hour gives the splitter the previous run to find the boundary against. */
const RUN_HISTORY_MS = 3 * 60 * 60_000;

/**
 * Each tram's CURRENT run as the archive recorded it: every stop TramTracker named for it, in call order.
 *
 * The same two steps the debug pages take — read the calls, cut them into runs — so the three views
 * cannot disagree about what a run is. Only the last run per tram is kept, since that is the one it is on
 * at `at`; the earlier ones are its previous journeys.
 */
function recordedRunStops(
  at: number,
): Map<number, { estimated: string; stopId: string }[]> {
  const out = new Map<number, { estimated: string; stopId: string }[]>();
  const positions = new Map<string, ReturnType<typeof mainPatternPositions>>();
  const positionsOf = (routeNo: string) => {
    if (!positions.has(routeNo))
      positions.set(routeNo, mainPatternPositions(routeNo));
    return positions.get(routeNo)!;
  };
  let history: ReturnType<typeof readTramHistoryAsAt>;
  try {
    history = readTramHistoryAsAt(at, RUN_HISTORY_MS);
  } catch {
    // No store, or a window it has not indexed. The frames still answer, just with less.
    return out;
  }
  for (const [vehicleNo, tram] of history) {
    const runs = splitRecordedRuns(tram.stops, positionsOf);
    const current = runs[runs.length - 1];
    if (!current) continue;
    out.set(
      vehicleNo,
      current.stops.map((stop) => ({
        stopId: stop.stopId,
        estimated: new Date(stop.at).toISOString(),
      })),
    );
  }
  return out;
}

/**
 * The sweep as it stood at `at`, or null when the archive holds no boards for that instant.
 *
 * Null is the honest answer for a moment before the archive begins, inside a gap where the archiver was
 * down, or while TramTracker itself was failing — all three look the same from here, and none of them is
 * "no trams were running".
 */
export async function sweepFromArchive(at: number): Promise<TramSweep | null> {
  const cacheKey = `${SWEEP_CACHE_PREFIX}${at}`;
  const hit = cache.get(cacheKey) as TramSweep | null;
  if (hit) return hit;
  const built = await buildSweepFromArchive(at);
  // A past instant never changes, so this is a memo rather than a TTL cache — the ttl only bounds how
  // much of the archive one process holds. Selecting a tram asks for the sweep, then its run, then its
  // trip updates, all for the same instant; without this each one paid the ~3s reduction again.
  cache.put(cacheKey, built, SWEEP_CACHE_MS);
  return built;
}

async function buildSweepFromArchive(at: number): Promise<TramSweep | null> {
  const boardFrame = frameAt("tt-boards", at);
  const boards = parseJsonFrame<StopScan>(boardFrame?.body);
  if (!boardFrame || !boards) return null;

  const fleetFrame = frameAt("tt-fleet", at);
  const fleet = parseJsonFrame<FleetScan>(fleetFrame?.body);
  // The frame before the one we are using, for the stops each tram has since passed (see mergePlans).
  const priorFleet = fleetFrame
    ? parseJsonFrame<FleetScan>(
        frameAt("tt-fleet", fleetFrame.at - PRIOR_FRAME_MS)?.body,
      )
    : null;

  const { directions, points } = await getTramDirectory();
  const { directionAt, headingAt } = sweepGeometry(directions, points);
  const routeIdByNumber = getRouteIdByNumber(RouteType.Tram);

  // ── Who was out, and where each one was heading ────────────────────────────
  // Same rule as the live sweep: a tram seen from several stops is pinned by the SOONEST of them, which
  // is the next stop it reaches. Everything derived from the sighting moves together with it.
  const trams = new Map<number, TramSighting>();
  for (const [key, rows] of Object.entries(boards.boards)) {
    const stopNo = Number(key);
    const up = directionAt(stopNo);
    const point = points.get(stopNo);
    for (const row of rows) {
      if (!row.vehicleNo || row.vehicleNo < 0) continue; // a scheduled departure with no tram yet
      const routeNo = sweepRouteNo({
        RouteNo: row.routeNo,
        HeadBoardRouteNo: row.headBoardRouteNo,
      });
      const existing = trams.get(row.vehicleNo);
      if (!existing) {
        trams.set(row.vehicleNo, {
          vehicleNo: row.vehicleNo,
          routeNo,
          headBoardRouteNo: row.headBoardRouteNo,
          destination: row.destination,
          up,
          lowFloor: row.lowFloor,
          airConditioned: row.airConditioned,
          // The board rows the scanner kept carry no disruption flags; the per-tram run does, and it is
          // attached below where one exists.
          hasDisruption: false,
          hasSpecialEvent: false,
          nextStopNo: stopNo,
          nextStopName: point?.name ?? "",
          predicted: row.predicted,
          lat: point?.lat ?? null,
          lon: point?.lon ?? null,
          prevStopNo: null,
          prevStopName: "",
          progress: 0,
          tripId: null,
          shapeId: null,
          tripMatch: null,
          estimates: [],
          upcoming: [],
          routeId: routeIdByNumber.get(routeNo) ?? null,
          bearing: headingAt(routeNo, up, stopNo),
          feedTripReplaced: false,
          atLayover: false,
          awaitingRun: false,
          // See the header: a snapshot watched no run begin.
          runStartKnown: false,
          planKnown: false,
          sightings: 1,
        });
        continue;
      }
      existing.sightings++;
      if (
        row.predicted &&
        (!existing.predicted || row.predicted < existing.predicted)
      ) {
        existing.nextStopNo = stopNo;
        existing.nextStopName = point?.name ?? "";
        existing.lat = point?.lat ?? null;
        existing.lon = point?.lon ?? null;
        existing.bearing = headingAt(routeNo, up ?? existing.up, stopNo);
        existing.predicted = row.predicted;
        existing.destination = row.destination;
        existing.routeNo = routeNo;
        existing.headBoardRouteNo = row.headBoardRouteNo;
        existing.routeId = routeIdByNumber.get(routeNo) ?? null;
        if (up !== null) existing.up = up;
      } else if (existing.up === null && up !== null) {
        existing.up = up;
      }
    }
  }

  // A tram the per-tram scan describes but no board named. The live sweep discovers trams from boards
  // alone, so this keeps the two comparable rather than inventing sightings the boards never made.
  const plans = new Map<number, PlanStop[]>();
  for (const tram of trams.values()) {
    const run = fleet?.runs[String(tram.vehicleNo)];
    const prior = priorFleet?.runs[String(tram.vehicleNo)];
    const plan = mergePlans(
      sameRun(prior, run) ? planOf(prior) : [],
      planOf(run),
    );
    plans.set(tram.vehicleNo, plan);
    tram.planKnown = planOf(run).length > 0;
    if (run) {
      tram.atLayover = run.atLayover === true;
      tram.hasDisruption = run.hasDisruption === true;
      tram.hasSpecialEvent = run.hasSpecialEvent === true;
      // TramTracker's own statement of direction, which the live sweep adopts the same way from its plan
      // capture (`tram.up = capture.up`). It beats the sighting's inference, which is null wherever the
      // stop that saw the tram serves both ways — and null then reaches the trip matcher as `?? false`.
      // Tram 2075 at 20:01 was seen from one of those stops while running direction 1: matched against
      // direction 0 its stop pattern fitted nothing, so it fell to the weaker stop+time tier, and the
      // panel went on to judge its direction-1 trip against a "down" it was never told.
      tram.up = run.up;
      tram.bearing = headingAt(tram.routeNo, run.up, tram.nextStopNo);
    }

    // ── Where it actually was ────────────────────────────────────────────────
    // The plan carries a predicted time for every stop, so "which leg is it on" is answerable from the
    // clock alone — the same reasoning as currentLeg's, applied to `at` instead of now. No offset: a
    // board sighting re-times a plan that is drifting away from a LIVE observation, and here both the
    // plan and the observation are from the same archived minute.
    const leg = currentLeg(plan, 0, at);
    if (leg?.prev) {
      const from = points.get(leg.prev.stopNo);
      const to = points.get(leg.next.stopNo);
      const span = leg.next.eta - leg.prev.eta;
      if (from && to && span > 0) {
        const progress = Math.min(Math.max((at - leg.prev.eta) / span, 0), 1);
        const { lat, lon } = interpolate(from, to, progress);
        tram.lat = lat;
        tram.lon = lon;
        tram.progress = progress;
        tram.prevStopNo = leg.prev.stopNo;
        tram.prevStopName = points.get(leg.prev.stopNo)?.name ?? "";
        // The leg the tram is on is better evidence of its heading than the board stop that saw it,
        // which the sweep only visits every eighth stop.
        tram.nextStopNo = leg.next.stopNo;
        tram.nextStopName = to.name;
        tram.bearing = headingAt(tram.routeNo, tram.up, leg.next.stopNo);
      }
    }
  }

  // ── One trip per tram ──────────────────────────────────────────────────────
  // The whole-fleet settlement the live sweep does, for the same reason: a trip is run by exactly one
  // vehicle, and a tram matching on its own has no way to know another has already claimed its best fit.
  const offers: {
    candidates: number;
    deltaMs: number;
    marginMs: number | null;
    planStops: number;
    rank: number;
    score: number | null;
    scoreAhead: number | null;
    scoreBehind: number | null;
    shapeId: string | null;
    tier: "today" | "catalogue";
    tripId: string;
    vehicleNo: number;
  }[] = [];
  const planStopsById = new Map<
    number,
    { estimated: string; stopId: string }[]
  >();
  // Every stop the archive holds for the run each tram is on now, which is what the live sweep keeps in
  // memory as it goes (TramSighting.estimates: "ACCUMULATED over the life of the run"). The replay had
  // been reconstructing it from two fleet frames, and a fleet frame lists only what is still AHEAD — so a
  // tram near its terminus had almost nothing. Tram 2075 at 20:01 was five stops from Waterfront City and
  // came back with eight estimates, the earliest 19:55, while the archive held all 58 of its run.
  //
  // Read through the same two functions the debug pages read it through, so the map's stop timeline and
  // the charts are one derivation rather than two that agree by luck.
  const recorded = recordedRunStops(at);
  /** A plan's StopNos bridged to GTFS ids, in ETA order — the form matchTramTrip takes. */
  const bridge = async (plan: PlanStop[]) => {
    const gtfsIds = await gtfsStopIdsForStopNos(
      plan.map((stop) => stop.stopNo),
    );
    return plan.flatMap((stop, index) =>
      gtfsIds[index]
        ? [
            {
              stopId: gtfsIds[index]!,
              estimated: new Date(stop.eta).toISOString(),
            },
          ]
        : [],
    );
  };
  for (const tram of trams.values()) {
    const plan = plans.get(tram.vehicleNo) ?? [];
    if (plan.length < 3) continue;
    const fromFrames = await bridge(plan);
    // The archive and the frames UNIONED, not whichever is longer. The archive holds the last word about
    // every stop we had heard of by `at`, past and future alike; the frames cover a block the indexer has
    // not reached yet, which is the newest minute or two. Taking one or the other lost whichever end the
    // loser held — picking the archive dropped the stops ahead of the tram, and that is the half a
    // timeline is mostly about.
    const byStop = new Map<string, { estimated: string; stopId: string }>();
    for (const stop of fromFrames) byStop.set(stop.stopId, stop);
    for (const stop of recorded.get(tram.vehicleNo) ?? [])
      byStop.set(stop.stopId, stop);
    const ttStops = [...byStop.values()].sort((a, b) =>
      a.estimated.localeCompare(b.estimated),
    );
    if (ttStops.length < 3) continue;
    planStopsById.set(tram.vehicleNo, ttStops);
    // The stops the tram has PASSED come from an earlier frame, and they are what let the match anchor
    // where the run began rather than wherever we happened to pick it up. But one stray among them — a
    // transposed pair, or a stop belonging to the run before this one — fails containment and would cost
    // the tram its trip entirely. So the same two-step the live sweep uses: the fuller list first, then
    // the current frame's plan alone, which is forward-looking and clean.
    const ahead = planOf(fleet?.runs[String(tram.vehicleNo)]);
    const match =
      matchTramTrip(tram.routeId, tram.up ?? false, ttStops, { at }) ??
      (ahead.length >= 3
        ? matchTramTrip(tram.routeId, tram.up ?? false, await bridge(ahead), {
            at,
          })
        : null);
    if (!match) continue;
    const marginMs =
      match.candidates.length > 1
        ? match.candidates[1].deltaMs - match.candidates[0].deltaMs
        : null;
    match.candidates.slice(0, MAX_TRIP_CANDIDATES).forEach((candidate, index) =>
      offers.push({
        vehicleNo: tram.vehicleNo,
        shapeId: match.shapeId,
        score: match.score,
        scoreAhead: match.scoreAhead,
        scoreBehind: match.scoreBehind,
        tripId: candidate.tripId,
        deltaMs: candidate.deltaMs,
        tier: match.tier,
        planStops: match.planStops,
        candidates: match.candidates.length,
        rank: index + 1,
        marginMs,
      }),
    );
  }
  offers.sort((a, b) => a.deltaMs - b.deltaMs);
  const takenTrip = new Set<string>();
  const assigned = new Map<number, (typeof offers)[number]>();
  for (const offer of offers) {
    if (assigned.has(offer.vehicleNo) || takenTrip.has(offer.tripId)) continue;
    assigned.set(offer.vehicleNo, offer);
    takenTrip.add(offer.tripId);
  }
  for (const [vehicleNo, offer] of assigned) {
    const tram = trams.get(vehicleNo);
    if (!tram) continue;
    // An infinite delta is matchTramTrip's representative-trip fallback: nothing scheduled fitted, so it
    // handed back the PATTERN's trip, whose times aren't this run's. Keep the shape, drop the trip —
    // exactly as the live sweep does, so a replayed tram doesn't claim a timetable the live one refused.
    const fits = Number.isFinite(offer.deltaMs);
    tram.tripId = fits ? offer.tripId : null;
    // The same coherence rule the live sweep applies: with a trip settled, the trip's variant wins over
    // the scored one where they differ. See coherentShapeForTrip.
    tram.shapeId = fits
      ? coherentShapeForTrip(offer.shapeId, offer.tripId)
      : offer.shapeId;
    tram.tripMatch = {
      via: "stop pattern",
      planStops: offer.planStops,
      score: offer.score,
      scoreAhead: offer.scoreAhead,
      scoreBehind: offer.scoreBehind,
      tier: offer.tier,
      deltaMs: offer.deltaMs,
      candidates: offer.candidates,
      rank: offer.rank,
      marginMs: offer.marginMs,
    };
  }

  // ── Trams TramTracker publishes no plan for ────────────────────────────────
  // The City Circle, chiefly: its per-tram endpoint returns nothing, so the pattern match above has no
  // stops to work with and those trams would reach the map with no trip, no shape and no timeline. The
  // stop they are heading for and the minute they are due there identify the service, since a route
  // calls at a stop once per run. Same fallback, same settlement, as the live sweep.
  const unplaced = [...trams.values()].filter(
    (tram) => !tram.tripId && tram.routeId && tram.nextStopNo && tram.predicted,
  );
  const unplacedStops = await gtfsStopIdsForStopNos(
    unplaced.map((tram) => tram.nextStopNo),
  );
  const byStopTime: {
    candidates: number;
    marginMs: number | null;
    match: ReturnType<typeof matchTramServiceTrips>[number];
    rank: number;
    vehicleNo: number;
  }[] = [];
  unplaced.forEach((tram, index) => {
    const gtfsStopId = unplacedStops[index];
    if (!gtfsStopId) return;
    const matches = matchTramServiceTrips(
      tram.routeId!,
      gtfsStopId,
      tram.predicted!,
      { limit: MAX_TRIP_CANDIDATES, at },
    );
    const marginMs =
      matches.length > 1 ? matches[1].deltaMs - matches[0].deltaMs : null;
    matches.forEach((match, rank) =>
      byStopTime.push({
        vehicleNo: tram.vehicleNo,
        match,
        rank: rank + 1,
        marginMs,
        candidates: matches.length,
      }),
    );
  });
  byStopTime.sort((a, b) => a.match.deltaMs - b.match.deltaMs);
  for (const offer of byStopTime) {
    const tram = trams.get(offer.vehicleNo);
    if (!tram || tram.tripId || takenTrip.has(offer.match.tripId)) continue;
    takenTrip.add(offer.match.tripId);
    tram.tripId = offer.match.tripId;
    tram.shapeId = offer.match.shapeId;
    tram.tripMatch = {
      via: "stop + time",
      deltaMs: offer.match.deltaMs,
      planStops: null,
      score: null,
      scoreAhead: null,
      scoreBehind: null,
      tier: null,
      candidates: offer.candidates,
      rank: offer.rank,
      marginMs: offer.marginMs,
    };
  }

  // ── The stop timeline ──────────────────────────────────────────────────────
  for (const tram of trams.values()) {
    const stops = planStopsById.get(tram.vehicleNo);
    if (!stops?.length) continue;
    const tripOrder = tram.tripId ? stopOrderForTrip(tram.tripId) : null;
    // Only the part of the plan that is still THIS run — past the turnaround it describes the next one,
    // and on a route that returns the way it came those are the same stops. See runPlanEnd (tram 2116).
    const planEnd = tripOrder
      ? runPlanEnd(stops.map(({ stopId }) => tripOrder.get(stopId)))
      : stops.length;
    const thisRun = stops.slice(0, planEnd);
    tram.estimates = tripOrder
      ? currentRunEstimates(thisRun, (stopId) => tripOrder.get(stopId))
      : thisRun;
  }

  // The same rule the live sweep applies with its positions — here `at` IS the clock, so it is settled
  // once. See awaitingRunStart.
  for (const tram of trams.values())
    tram.awaitingRun = awaitingRunStart(tram.estimates, tram.predicted, at);

  return {
    trams: [...trams.values()],
    // Nothing to remember: that list exists so a LIVE surface can keep showing what TramTracker last
    // said about a tram the current sweep missed, and a snapshot has no earlier session to carry.
    remembered: [],
    // A replay reconstructs what the sweep PUBLISHED; the unplaced-run store is live-process state
    // (see unplacedRuns), so there is nothing archived to rebuild it from.
    unplaced: [],
    stopsPolled: boards.stopsPolled,
    stopsFailed: boards.stopsFailed,
    sweptAt: new Date(boardFrame.at).toISOString(),
    positionsAt: new Date(at).toISOString(),
    durationMs: boards.durationMs,
  };
}
