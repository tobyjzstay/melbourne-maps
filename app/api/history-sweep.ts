import { frameAt } from "@/app/api/archive-store";
import { footOnShape, placeOnShape, snapToShape } from "./shape-place";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { VEHICLES } from "@/app/constants";
import { alongAcross } from "@/app/lib/geo";
import {
  getTramDirectory,
  MAX_FIX_OFFSET_METRES,
  MIN_LEG_TRAMS,
  sweepGeometry,
  sweepRouteNo,
} from "@/app/api/tram-sweep";
import {
  awaitingRunStart,
  currentLeg,
  currentRunEstimates,
  DRIFT_MAX_METRES,
  interpolate,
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
/** How long a call stays on a board after it was due — the same minute's grace the live board gives its
 *  plan calls, so a tram that has just left is still offered for a moment rather than vanishing as the
 *  clock crosses its time. */
const PAST_DUE_GRACE_MS = 60_000;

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
  // PAST-DUE CALLS GO, exactly as they do live (see getPlanCalls in tram-boards.ts, whose comment is
  // this rule): "a plan keeps a stop until the tram is observed beyond it, so without this a board
  // would still be offering trams that left minutes ago."
  //
  // The replay had no such filter, and a tram's archived estimates are precisely a list of stops it has
  // ALREADY passed as well as ones it hasn't — the last thing TramTracker said about each survives the
  // tram going by. So stop 19481 at 20:01 offered four route 59s at 19:11, 19:21, 19:33 and 19:49,
  // trams that had been and gone, above the ones actually due. The board frame itself can be a couple of
  // minutes old too, so the same cut is applied to both halves rather than to the plans alone.
  // A row with no time at all states nothing to be past-due about, so it stays — the live board keeps
  // those too.
  const due = (row: TtStopPrediction) =>
    row.predicted == null ||
    Date.parse(row.predicted) >= at - PAST_DUE_GRACE_MS;
  // Reduced by the live path's own merge: deduped per tram (or per route+time for a row with no tram
  // assigned yet) and time-sorted, so a stop mapping to several StopNos doesn't list a tram twice.
  const rows = mergePredictions([fromBoard.filter(due), fromPlans.filter(due)]);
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
  /** Every board row per tram, in the order the boards gave them. The sighting above keeps only the
   *  SOONEST, which is the right answer for where a tram is; the later runs below need the rest, because
   *  a board naming a tram for a run it has not started is the only evidence those runs exist. */
  const allSightings = new Map<
    number,
    { at: number; dest: string; head: string; routeNo: string; stopNo: number }[]
  >();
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
      const seenAt = Date.parse(row.predicted ?? "");
      if (Number.isFinite(seenAt)) {
        const list = allSightings.get(row.vehicleNo) ?? [];
        list.push({
          at: seenAt,
          stopNo,
          routeNo,
          head: row.headBoardRouteNo,
          dest: row.destination,
        });
        allSightings.set(row.vehicleNo, list);
      }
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
          specialEventMessage: null,
          nextStopNo: stopNo,
          nextStopName: point?.name ?? "",
          predicted: row.predicted,
          lat: point?.lat ?? null,
          lon: point?.lon ?? null,
          prevStopNo: null,
          prevStopName: "",
          progress: 0,
          tripId: null,
          tripServiceDate: null,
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
        // The chord for now — the leg and how far along it, which is all that can be said before a shape
        // is settled. Everything is put back on the line once the trips are assigned, below.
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
    serviceDate: string | null;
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
  // FIRST every tram's stop list, then the matching — matchTramTrip's `servedNow` is a question about
  // the whole fleet (which parts of a route anything is running), so it cannot be answered tram by tram.
  // Same two passes, same reason, as the live sweep.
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
  }

  // What each route+direction was ACTUALLY running at `at`: every stop any of its trams was predicted
  // at. A stop missing from this is one no tram was going to — a works pattern, a diversion — rather
  // than one we simply hadn't watched this tram reach. Legs with fewer than MIN_LEG_TRAMS trams are left
  // out, where the absence describes the sample rather than the service. See matchTramTrip's `drawn`.
  const servedByLeg = new Map<string, Set<string>>();
  const tramsByLeg = new Map<string, number>();
  for (const [vehicleNo, stops] of planStopsById) {
    const tram = trams.get(vehicleNo);
    if (!tram) continue;
    const key = `${tram.routeId}|${tram.up ? 1 : 0}`;
    const served = servedByLeg.get(key) ?? new Set<string>();
    for (const stop of stops) served.add(stop.stopId);
    servedByLeg.set(key, served);
    tramsByLeg.set(key, (tramsByLeg.get(key) ?? 0) + 1);
  }

  for (const [vehicleNo, ttStops] of planStopsById) {
    const tram = trams.get(vehicleNo);
    if (!tram) continue;
    const key = `${tram.routeId}|${tram.up ? 1 : 0}`;
    const servedNow =
      (tramsByLeg.get(key) ?? 0) >= MIN_LEG_TRAMS
        ? servedByLeg.get(key)
        : undefined;
    // The stops the tram has PASSED come from an earlier frame, and they are what let the match anchor
    // where the run began rather than wherever we happened to pick it up. But one stray among them — a
    // transposed pair, or a stop belonging to the run before this one — fails containment and would cost
    // the tram its trip entirely. So the same two-step the live sweep uses: the fuller list first, then
    // the current frame's plan alone, which is forward-looking and clean.
    const ahead = planOf(fleet?.runs[String(tram.vehicleNo)]);
    const match =
      matchTramTrip(tram.routeId, tram.up ?? false, ttStops, {
        at,
        servedNow,
      }) ??
      (ahead.length >= 3
        ? matchTramTrip(tram.routeId, tram.up ?? false, await bridge(ahead), {
            at,
            servedNow,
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
        serviceDate: candidate.serviceDate,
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
    tram.tripServiceDate = fits ? offer.serviceDate : null;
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
    tram.tripServiceDate = offer.match.serviceDate;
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

  // ── Later runs ────────────────────────────────────────────────────────────
  // The runs a tram is named for but has not started yet. A board lists a tram against the service it
  // will work next, so these exist in the archive exactly as they do live — the replay simply never
  // read them, and published `upcoming: []` for every tram. Measured against the live sweep that is 0%
  // where live is 81%, which quietly emptied the Services board, the next-run markers on the matching
  // debug page, and any analysis run over a replay.
  //
  // Same two boundaries the live sweep splits on (see its own Later runs section, which is the account
  // of why): a change of route+destination starts a new run, and so does a sighting that has fallen off
  // the assigned trip's stop order — the case a loop's unchanging destination cannot show. The trip
  // order is only consulted inside the first run, because past its end every later sighting is off it
  // by definition and testing them all splits one run into a run per stop.
  const upcomingOffers: {
    match: ReturnType<typeof matchTramServiceTrips>[number];
    run: NonNullable<TramSighting["upcoming"]>[number];
    vehicleNo: number;
  }[] = [];
  for (const tram of trams.values()) {
    const sightings = (allSightings.get(tram.vehicleNo) ?? []).sort(
      (a, b) => a.at - b.at,
    );
    if (sightings.length === 0) continue;
    const sightingStops = await gtfsStopIdsForStopNos(
      sightings.map((sighting) => sighting.stopNo),
    );
    const tripOrder = tram.tripId ? stopOrderForTrip(tram.tripId) : null;
    let lastPosition = -1;
    let lastKey = "";
    const runs: NonNullable<TramSighting["upcoming"]> = [];
    for (const [index, sighting] of sightings.entries()) {
      const key = `${sighting.routeNo}|${sighting.dest}`;
      let pastEnd = false;
      if (tripOrder && runs.length <= 1) {
        const stopId = sightingStops[index];
        const position = stopId ? tripOrder.get(stopId) : undefined;
        if (position == null || position <= lastPosition) pastEnd = true;
        else lastPosition = position;
      }
      if (key === lastKey && !pastEnd) continue;
      lastKey = key;
      runs.push({
        routeNo: sighting.routeNo,
        headBoardRouteNo: sighting.head,
        destination: sighting.dest,
        stopNo: sighting.stopNo,
        stopName: points.get(sighting.stopNo)?.name ?? "",
        at: new Date(sighting.at).toISOString(),
        tripId: null,
        shapeId: null,
        directionId: null,
        serviceDate: null,
      });
    }
    // The first run is the one the tram is on; the rest are ahead of it.
    tram.upcoming = runs.slice(1);
    const routeId = tram.routeId;
    if (!routeId) continue;
    const runStops = await gtfsStopIdsForStopNos(
      tram.upcoming.map((run) => run.stopNo),
    );
    tram.upcoming.forEach((run, index) => {
      const stopId = runStops[index];
      if (!stopId) return;
      const [match] = matchTramServiceTrips(routeId, stopId, run.at, {
        limit: 1,
        at,
      });
      if (match) upcomingOffers.push({ run, match, vehicleNo: tram.vehicleNo });
    });
  }
  // One trip per run, closest fit first — the same settlement the live sweep applies, and for the same
  // reason: each run is matched on its own, so two could otherwise resolve to one trip. The trips the
  // current runs already hold are seeded as taken, being the stronger evidence.
  const takenUpcoming = new Set(
    [...trams.values()].flatMap((tram) => (tram.tripId ? [tram.tripId] : [])),
  );
  upcomingOffers.sort((a, b) => a.match.deltaMs - b.match.deltaMs);
  for (const { run, match } of upcomingOffers) {
    if (takenUpcoming.has(match.tripId)) continue;
    takenUpcoming.add(match.tripId);
    run.tripId = match.tripId;
    run.shapeId = match.shapeId;
    run.directionId = match.directionId;
    run.serviceDate = match.serviceDate;
  }

  // ── Back onto the line ────────────────────────────────────────────────────
  // The chord above was drawn between two stop RECORDS, which sit 2-6 m off the running line and cut
  // every corner between them; and it had to be, because the shape is only settled once the trips are.
  // So the placement is finished here instead, by the same rules and the same code as the live sweep
  // (see placeOnShape). Measured over 09 Sep 08:00 before this: 160 of 347 trams more than 5 m off
  // their own line, median 4.4 m, up to 65 m — a replay that disagreed with the live map about where a
  // tram had been.
  for (const tram of trams.values()) {
    if (!tram.shapeId || tram.lat == null || tram.lon == null) continue;
    const to = points.get(tram.nextStopNo);
    const from =
      tram.prevStopNo != null ? points.get(tram.prevStopNo) : undefined;
    if (from && to && tram.prevStopNo != null) {
      const placed = placeOnShape(tram.shapeId, {
        from,
        fromStopNo: tram.prevStopNo,
        to,
        toStopNo: tram.nextStopNo,
        progress: tram.progress,
      });
      if (placed) {
        tram.lat = placed.latitude;
        tram.lon = placed.longitude;
        // The polyline's own tangent, exactly, rather than the stop order's average over the leg.
        tram.bearing = placed.bearing;
        continue;
      }
      // The shape cannot explain this leg — a stale plan, or a tram standing where its next run starts.
      // The chord still says how far along it is; the line says where that is.
      const snapped = snapToShape(tram.shapeId, {
        latitude: tram.lat,
        longitude: tram.lon,
      });
      if (snapped) {
        tram.lat = snapped.latitude;
        tram.lon = snapped.longitude;
      }
      continue;
    }
    // No leg at all: the tram is ON its next stop, so put it where the line passes that stop. The
    // bearing is left alone, as it is live — a tangent is ambiguous wherever a shape passes the same
    // place twice (route 30's loop, the City Circle).
    if (!to) continue;
    const foot = footOnShape(tram.shapeId, tram.nextStopNo, to);
    if (foot) {
      tram.lat = foot.latitude;
      tram.lon = foot.longitude;
    }
  }

  // ── Is anything trustworthy actually SEEING these trams? ──────────────────
  // `fixTrusted` is what draws a tram solid rather than hollow (see observedIds in maps.tsx): not "the
  // feed has a recent timestamp for it" but "the feed's position passed every test we have". The live
  // sweep decides it every cycle in measureResidual; the replay decided it never, so the field was
  // absent from all 228 trams of 11 Sep 20:01 and the historical map drew the whole fleet as estimates
  // — while the archive held a 121-second-old fix for tram 5111 on the very trip we had assigned it,
  // and 89 of its 92 fixes were inside the staleness gate.
  //
  // The same four tests, against the archived feed. The one thing that cannot be archived is the live
  // sweep's trail of published positions, so its role — "where did WE say this tram was at the fix's
  // own instant?" — is played by re-running the placement at that instant off the same plan. That is
  // what the trail records live, arrived at the other way round.
  const fixes = new Map<string, { at: number; lat: number; lon: number }>();
  const vpFrame = frameAt("tram-vp", at);
  if (vpFrame) {
    try {
      for (const entity of transit_realtime.FeedMessage.decode(vpFrame.body)
        .entity ?? []) {
        const vehicle = entity.vehicle;
        const id = vehicle?.vehicle?.id;
        if (!id || !vehicle?.position || vehicle.timestamp == null) continue;
        fixes.set(String(id), {
          lat: vehicle.position.latitude,
          lon: vehicle.position.longitude,
          at: Number(vehicle.timestamp) * 1000,
        });
      }
    } catch {
      // A frame we cannot decode says nothing about any tram; every one of them stays unobserved.
    }
  }
  for (const tram of trams.values()) {
    const fix = fixes.get(String(tram.vehicleNo));
    if (!fix || !tram.shapeId) continue;
    const age = (at - fix.at) / 1000;
    if (age < 0 || age > VEHICLES.staleSeconds) continue;
    // Where we would have drawn it when the fix was taken, by the rules the marker above uses.
    const plan = plans.get(tram.vehicleNo) ?? [];
    const leg = currentLeg(plan, 0, fix.at);
    if (!leg?.prev) continue;
    const from = points.get(leg.prev.stopNo);
    const to = points.get(leg.next.stopNo);
    const span = leg.next.eta - leg.prev.eta;
    if (!from || !to || span <= 0) continue;
    const progress = Math.min(Math.max((fix.at - leg.prev.eta) / span, 0), 1);
    const placed = placeOnShape(tram.shapeId, {
      from,
      fromStopNo: leg.prev.stopNo,
      to,
      toStopNo: leg.next.stopNo,
      progress,
    });
    const bearing =
      placed?.bearing ?? headingAt(tram.routeNo, tram.up, leg.next.stopNo);
    if (bearing == null) continue;
    const past = placed
      ? { lat: placed.latitude, lon: placed.longitude, bearing }
      : { ...interpolate(from, to, progress), bearing };
    const { along, across } = alongAcross(past, fix);
    // OFF THE RUN, then TOO BIG TO BE DRIFT — a fix describing another street is not a measurement of
    // this one, and a fix that condemns our estimate is not corroboration of it.
    if (across > MAX_FIX_OFFSET_METRES) continue;
    tram.fixTrusted = Math.abs(along) <= DRIFT_MAX_METRES;
  }

  // ── The stop timeline ──────────────────────────────────────────────────────
  // ONE reduction here, not the live sweep's two, because the input is a different shape.
  //
  // Live, runPlanEnd cuts the tram's captured PLAN at its turnaround — a forward-looking list
  // TramTracker states in order, where a step backwards really is the next run beginning. What the
  // replay holds instead is the ARCHIVE: the last prediction recorded against each stop, gathered over
  // the run and sorted by that time. Those times are not monotonic in the stops — each is whenever
  // TramTracker last spoke about that stop — and three consecutive inversions of a few seconds are
  // ordinary. Tram 3537's run held 19:21:12 (#36), 19:22:12 (#35), 19:21:54 (#34), 19:21:42 (#33): a
  // sustained fall by runPlanEnd's reading, one stop apart by the clock. It cut there, and a 45-stop
  // run to Moreland Rd was published as its first 16 stops, ending 40 minutes before the tram's own
  // position — the timeline and the trip describing different journeys.
  //
  // currentRunEstimates asks the question the accumulated form can actually answer: the longest walk
  // FORWARD along the trip, which drops an inverted straggler instead of everything after it, and
  // still separates one lap of a loop from the next. It is what the live sweep reduces its own
  // accumulated history with, for the same reason.
  for (const tram of trams.values()) {
    const stops = planStopsById.get(tram.vehicleNo);
    if (!stops?.length) continue;
    const tripOrder = tram.tripId ? stopOrderForTrip(tram.tripId) : null;
    tram.estimates = tripOrder
      ? currentRunEstimates(stops, (stopId) => tripOrder.get(stopId))
      : stops;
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
