import { registerCache } from "@/app/api/memory-report";
import { frameAt } from "@/app/api/archive-store";
import { footOnShape, placeOnShape, snapToShape } from "./shape-place";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { VEHICLES } from "@/app/constants";
import {
  getTramDirectory,
  MIN_LEG_TRAMS,
  sweepGeometry,
  sweepRouteNo,
} from "@/app/api/tram-sweep";
import {
  awaitingRunStart,
  currentLeg,
  currentRunEstimates,
  fixCorroborates,
  interpolate,
  type PlanStop,
} from "@/app/lib/tram-progress";
import { cache } from "@/app/api/shared-cache";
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
} from "@/app/api/tramtracker/ws3";
import {
  coherentShapeForTrip,
  getRouteIdByNumber,
  matchTramServiceTrips,
  matchTramTrip,
  stopOrderForTrip,
} from "./util";

// The tram picture as it was at a past instant, rebuilt from the archive. It reads the same two TramTracker
// endpoints the live sweep (tram-sweep.ts) does, off disk, and shares its geometry (sweepGeometry) and trip
// matching (matchTramTrip + the whole-fleet settlement).
//
// It can't share the live sweep's memory (interpolation track, per-run estimate history, last run key):
// a replay through it would overwrite the live map with last Tuesday. So this path is stateless, and:
//  · Position comes from two archived frames: the plan only lists stops ahead, so an earlier frame
//    supplies the stop since passed. Without one the tram sits on its next stop, as live does untracked.
//  · `runStartKnown` is always false: a snapshot watched no run begin, so a historical timeline shows the
//    whole pattern.
//
// Trams only: archive-trams.ts captures the tram GTFS-R feeds and TramTracker scans, nothing else.

/** For the frame that supplies a tram's passed stop. Fleet scans land every ~2 minutes, a stop or two of
 *  travel; further back the "previous" stop is several behind, a long straight line across a bend. */
const PRIOR_FRAME_MS = 4 * 60_000;
/** See MAX_TRIP_CANDIDATES in the live sweep. */
const MAX_TRIP_CANDIDATES = 3;
const SWEEP_CACHE_PREFIX = "history:sweep:v1:";
const SWEEP_CACHE_MS = 10 * 60_000;

/** An empty sweep, not an error, so a capture gap reads as "we hold nothing for then". */
export function emptySweep(at: number): TramSweep {
  return {
    trams: [],
    remembered: [],
    // The unplaced-run store is live-process state (see unplacedRuns); nothing archived to rebuild it from.
    unplaced: [],
    stopsPolled: 0,
    stopsFailed: 0,
    sweptAt: new Date(at).toISOString(),
    positionsAt: new Date(at).toISOString(),
    durationMs: 0,
  };
}

/** For the per-vehicle endpoints: same reduction, so they can't disagree. */
export async function sweptTramAt(
  at: number,
  vehicleNo: number,
): Promise<TramSighting | null> {
  const sweep = await sweepFromArchive(at);
  return sweep?.trams.find((tram) => tram.vehicleNo === vehicleNo) ?? null;
}

/** For the debug panel. */
export function archivedRunAt(at: number, vehicleNo: number): ScanRun | null {
  const fleet = parseJsonFrame<FleetScan>(frameAt("tt-fleet", at)?.body);
  return fleet?.runs[String(vehicleNo)] ?? null;
}

/** The same minute's grace the live board gives its plan calls, so a tram that just left doesn't vanish as
 *  the clock crosses its time. */
const PAST_DUE_GRACE_MS = 60_000;

/**
 * One stop's TramTracker board as it stood at `at`, in the live board's shape. Two sources, mirroring
 * fetchStopPredictions:
 *
 *  · The archived board for this stop: a full-network scan (live polls a curated ~380 of 1658). The only
 *    source of scheduled rows with no tram assigned yet (VehicleNo 0/-1), and it wins on a tram both name.
 *  · The fleet's plans, inverted by stop. A board is capped at three rows per route; the plans aren't, and
 *    they carry each call's trip, which tells a terminating call from a departing one.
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
        // HeadBoardRouteNo carries the variant suffix ("67a"); RouteNo is the bare base. As the live board.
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
  // Past-due calls go, as they do live (see getPlanCalls in tram-boards.ts). A tram's archived estimates
  // include stops it already passed, so without this stop 19481 at 20:01 offered four route 59s from 19:11
  // to 19:49. The board frame can be minutes old too, so both halves are cut. A row with no time stays.
  const due = (row: TtStopPrediction) =>
    row.predicted == null ||
    Date.parse(row.predicted) >= at - PAST_DUE_GRACE_MS;
  // The live path's merge: deduped per tram (or route+time with no tram yet) and time-sorted, so a stop
  // mapping to several StopNos doesn't list a tram twice.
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

/** As the plan the live sweep would have captured: stops ahead, with their ETAs. */
function planOf(run: ScanRun | undefined): PlanStop[] {
  if (!run) return [];
  const stops: PlanStop[] = [];
  for (const stop of run.stops) {
    // The scanner already corrected the endpoint's after-midnight +24h defect (see sameDayAs).
    const eta = stop.predicted ? Date.parse(stop.predicted) : NaN;
    if (typeof stop.stopNo === "number" && !Number.isNaN(eta))
      stops.push({ stopNo: stop.stopNo, eta });
  }
  return stops;
}

/**
 * Whether two frames describe the same run, so the earlier one's stops may be read as this run's past: the
 * archive's version of the live sweep dropping its stops when a tram starts a new run. Without it, a
 * turnaround between frames anchored the pattern match on the previous run (57 of 251 morning-peak matches
 * landed over ten minutes off).
 *
 * Route, headboard and direction make up the live run key; a turnaround flips `up` even on the same route.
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
 * One plan covering the stops behind the tram as well as ahead, so currentLeg has a leg to sit on: each
 * frame lists only what's still to come, so an earlier frame of the same run supplies the passed stops.
 * Merged newest-wins and sorted by ETA.
 *
 * Only stops before the current plan's first are taken: a later one the current frame could have restated
 * and didn't belongs to the next run, or the tram is no longer going there.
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

/** A run is at most ~90 minutes; the extra hour gives the splitter the previous run to find the boundary. */
const RUN_HISTORY_MS = 3 * 60 * 60_000;

/**
 * Each tram's current run as the archive recorded it, in call order. The same two steps as the debug pages
 * (read the calls, cut into runs), so the views can't disagree about what a run is.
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
    // No store, or a window it hasn't indexed. The frames still answer, with less.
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
 * Null when the archive holds no boards for `at`: before it begins, an archiver outage, or TramTracker
 * failing. All look the same from here, and none means "no trams were running".
 */
export async function sweepFromArchive(at: number): Promise<TramSweep | null> {
  const cacheKey = `${SWEEP_CACHE_PREFIX}${at}`;
  const hit = cache.get(cacheKey) as TramSweep | null;
  if (hit) return hit;
  const built = await buildSweepFromArchive(at);
  // A past instant never changes, so this is a memo; the ttl only bounds memory. Selecting a tram asks for
  // the sweep, its run and its trip updates for the same instant, each ~3s without this.
  cache.put(cacheKey, built, SWEEP_CACHE_MS);
  return built;
}

async function buildSweepFromArchive(at: number): Promise<TramSweep | null> {
  const boardFrame = frameAt("tt-boards", at);
  const boards = parseJsonFrame<StopScan>(boardFrame?.body);
  if (!boardFrame || !boards) return null;

  const fleetFrame = frameAt("tt-fleet", at);
  const fleet = parseJsonFrame<FleetScan>(fleetFrame?.body);
  // For the stops each tram has since passed (see mergePlans).
  const priorFleet = fleetFrame
    ? parseJsonFrame<FleetScan>(
        frameAt("tt-fleet", fleetFrame.at - PRIOR_FRAME_MS)?.body,
      )
    : null;

  const { directions, points } = await getTramDirectory();
  const { directionAt, headingAt } = sweepGeometry(directions, points);
  const routeIdByNumber = getRouteIdByNumber(RouteType.Tram);

  // ── Who was out, and where each one was heading ────────────────────────────
  // As live: a tram seen from several stops is pinned by the soonest, the next stop it reaches.
  const trams = new Map<number, TramSighting>();
  /** Every board row per tram, in board order. The later runs need these: a board naming a tram for a run it
   *  hasn't started is the only evidence that run exists. */
  const allSightings = new Map<
    number,
    {
      at: number;
      dest: string;
      head: string;
      routeNo: string;
      stopNo: number;
    }[]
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
          // Archived board rows carry no disruption flags; the per-tram run does, attached below.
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
          // See the header.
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

  // A tram the per-tram scan describes but no board named. Live discovers trams from boards alone, so this
  // keeps the two comparable.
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
      // TramTracker's own direction, as live adopts it (`tram.up = capture.up`). The sighting's is null
      // wherever the stop serves both ways, which the matcher reads as down: tram 2075 at 20:01 ran
      // direction 1, matched nothing against direction 0, and fell to the weaker stop+time tier.
      tram.up = run.up;
      tram.bearing = headingAt(tram.routeNo, run.up, tram.nextStopNo);
    }

    // ── Where it actually was ────────────────────────────────────────────────
    // currentLeg's reasoning applied to `at`. No offset: live re-times a plan drifting from an observation,
    // but here plan and observation are from the same archived minute.
    const leg = currentLeg(plan, 0, at);
    if (leg?.prev) {
      const from = points.get(leg.prev.stopNo);
      const to = points.get(leg.next.stopNo);
      const span = leg.next.eta - leg.prev.eta;
      if (from && to && span > 0) {
        const progress = Math.min(Math.max((at - leg.prev.eta) / span, 0), 1);
        // The chord for now: the shape is only settled once trips are assigned, below.
        const { lat, lon } = interpolate(from, to, progress);
        tram.lat = lat;
        tram.lon = lon;
        tram.progress = progress;
        tram.prevStopNo = leg.prev.stopNo;
        tram.prevStopName = points.get(leg.prev.stopNo)?.name ?? "";
        // The leg is better heading evidence than the board stop that saw it (the sweep visits every 8th).
        tram.nextStopNo = leg.next.stopNo;
        tram.nextStopName = to.name;
        tram.bearing = headingAt(tram.routeNo, tram.up, leg.next.stopNo);
      }
    }
  }

  // ── One trip per tram ──────────────────────────────────────────────────────
  // The live whole-fleet settlement: a trip is run by one vehicle, and a tram matching alone can't know
  // another claimed its best fit.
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
  // Every stop the archive holds for each tram's current run, as live accumulates TramSighting.estimates.
  // Fleet frames only list what's ahead: tram 2075 at 20:01, five stops from Waterfront City, had eight
  // estimates from them against 58 in the archive. Read through the debug pages' functions, so the timeline
  // and the charts are one derivation.
  const recorded = recordedRunStops(at);
  /** In ETA order, the form matchTramTrip takes. */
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
  // Every tram's stop list first: matchTramTrip's `servedNow` is a whole-fleet question. As live.
  for (const tram of trams.values()) {
    const plan = plans.get(tram.vehicleNo) ?? [];
    if (plan.length < 3) continue;
    const fromFrames = await bridge(plan);
    // Unioned, not whichever is longer: the archive holds the last word on every stop heard of by `at`; the
    // frames cover the newest minute or two the indexer hasn't reached. Picking the archive dropped the
    // stops ahead, which are most of a timeline.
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

  // Every stop any tram of each route+direction was predicted at: a missing stop is one no tram was going to
  // (works, a diversion). Legs with fewer than MIN_LEG_TRAMS are left out. See matchTramTrip's `drawn`.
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
    // The passed stops let the match anchor where the run began, but one stray (a transposed pair, the
    // previous run's stop) fails containment and loses the trip. So as live: the fuller list first, then the
    // current frame's forward-looking plan alone.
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
    // An infinite delta is matchTramTrip's representative-trip fallback, whose times aren't this run's. Keep
    // the shape, drop the trip, as live does.
    const fits = Number.isFinite(offer.deltaMs);
    tram.tripId = fits ? offer.tripId : null;
    tram.tripServiceDate = fits ? offer.serviceDate : null;
    // With a trip settled, its variant wins over the scored one. See coherentShapeForTrip.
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
  // The City Circle, chiefly: its per-tram endpoint returns nothing. A route calls at a stop once per run,
  // so the next stop and the minute due there identify the service. As live.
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
  // Runs a tram is named for but hasn't started: a board lists a tram against its next service. Without
  // this, replays had 0% upcoming against live's 81%, emptying the Services board.
  //
  // The live sweep's boundaries (see its Later runs section): a change of route+destination starts a new
  // run, and so does a sighting off the assigned trip's stop order. That order is only consulted inside the
  // first run; past its end every sighting is off it, splitting one run per stop.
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
  // One trip per run, closest fit first, as live: each run is matched alone, so two could resolve to one
  // trip. The current runs' trips are seeded as taken, being stronger evidence.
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
  // The chord above runs between stop records, 2-6 m off the line and cutting corners; the shape is only
  // settled now. Same rules and code as live (placeOnShape). Before this, 160 of 347 trams on 09 Sep 08:00
  // sat more than 5 m off their own line.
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
        // The polyline's own tangent, rather than the stop order's average over the leg.
        tram.bearing = placed.bearing;
        continue;
      }
      // The shape can't explain this leg (a stale plan, or a tram standing where its next run starts).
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
    // No leg: the tram is on its next stop. The bearing is left alone, as live: a tangent is ambiguous where
    // a shape passes the same place twice (route 30's loop, the City Circle).
    if (!to) continue;
    const foot = footOnShape(tram.shapeId, tram.nextStopNo, to);
    if (foot) {
      tram.lat = foot.latitude;
      tram.lon = foot.longitude;
    }
  }

  // ── Is anything trustworthy actually seeing these trams? ──────────────────
  // `fixTrusted` draws a tram solid rather than hollow (observedIds in maps.tsx): the feed's position passed
  // every test. Without this all 228 trams of 11 Sep 20:01 drew as estimates, though tram 5111 had a 121 s
  // old fix on its assigned trip.
  //
  // The same four tests as live's measureResidual, against the archived feed. The live trail of published
  // positions can't be archived, so re-running the placement at the fix's instant plays its role.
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
    tram.fixTrusted = fixCorroborates(past, fix, age);
  }

  // ── The stop timeline ──────────────────────────────────────────────────────
  // One reduction, not live's two. Live, runPlanEnd cuts a captured plan at its turnaround. The archive
  // instead holds the last prediction per stop sorted by time, which isn't monotonic in the stops: tram
  // 3537 held 19:21:12 (#36), 19:22:12 (#35), 19:21:54 (#34), 19:21:42 (#33), and runPlanEnd cut a 45-stop
  // run at 16. currentRunEstimates takes the longest forward walk along the trip, dropping an inverted
  // straggler instead of everything after it; live uses it on its accumulated history too.
  for (const tram of trams.values()) {
    const stops = planStopsById.get(tram.vehicleNo);
    if (!stops?.length) continue;
    const tripOrder = tram.tripId ? stopOrderForTrip(tram.tripId) : null;
    tram.estimates = tripOrder
      ? currentRunEstimates(stops, (stopId) => tripOrder.get(stopId))
      : stops;
  }

  // As live, with `at` as the clock. See awaitingRunStart.
  for (const tram of trams.values())
    tram.awaitingRun = awaitingRunStart(tram.estimates, tram.predicted, at);

  return {
    trams: [...trams.values()],
    // That list keeps a live surface showing what TramTracker last said about a tram the current sweep
    // missed; a snapshot has no earlier session.
    remembered: [],
    // The unplaced-run store is live-process state (see unplacedRuns); nothing archived to rebuild it from.
    unplaced: [],
    stopsPolled: boards.stopsPolled,
    stopsFailed: boards.stopsFailed,
    sweptAt: new Date(boardFrame.at).toISOString(),
    positionsAt: new Date(at).toISOString(),
    durationMs: boards.durationMs,
  };
}

// Sizes for /api/debug/memory.
registerCache("history-sweep", cache);
