export const dynamic = "force-dynamic";

import { registerCache } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import {
  dropOffOnlyRoutes,
  getPlatformSiblings,
  getStopCoords,
  getStopDepartures,
  stopTimesForTrip,
  getStopPlatform,
  getStopPtvId,
  getTramRouteIdByNumber,
  matchTramServiceTrip,
  withVariantVerdict,
} from "@/app/api/util";
import { BOARD_TTL_MS } from "@/app/api/tram-boards";
import {
  getTramTrackerStopBoard,
  getTramTrackerStopBoardByNo,
  type TtStopPrediction,
} from "@/app/api/tramtracker/ws3";
import { archivedStopBoardAt } from "@/app/api/history-sweep";
import { once } from "@/app/api/tramtracker/request-budget";
import { TT_STOP_PREFIX } from "@/app/lib/stop-name";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { getTimestamp } from "@/app/lib/timestamp";
import { StopDeparture, StopDeparturesResponse } from "@/types/departures";
import { RouteType } from "@/types/gtfs";
import { cache } from "@/app/api/shared-cache";
import { gtfsToPtvRouteType, ptvConfigured, ptvGet } from "../ptv";

// Next arriving services at a stop: the GTFS schedule, overlaid with PTV Timetable estimates when the stop
// carries a PTV id (stop_url) and the API is configured. Deliberately the tram sweep's own TTL: a swept
// stop's board is served from the sweep (see fetchStopPredictions), so caches expiring on different clocks
// had one looking for a fresher answer than the other could give.
const CACHE_MS = BOARD_TTL_MS;
// Kept well past freshness so stale-while-revalidate can serve it while a refresh runs; after eviction a
// cold request falls back to schedule-first.
const STALE_TTL_MS = 10 * 60_000;

// So concurrent requests trigger only one background refresh.
const inflightBoards = new Map<string, Promise<unknown>>();

// Stale-while-revalidate + schedule-first, so a request never blocks on the ~1–2s (up to 6s) PTV call:
//   • fresh cache (< CACHE_MS) → return it;
//   • stale cache              → return it and refresh live in the background;
//   • cold                     → kick the live build and return `scheduleFirst` (marked `pending`, so the
//                                client re-polls for the live data).
// A failed live build keeps the last good value.
export async function getBoard<T>(
  key: string,
  buildLive: () => Promise<T>,
  scheduleFirst: () => T,
): Promise<T> {
  const entry = cache.get(key) as { at: number; body: T } | null;
  const now = Date.now();
  const refresh = () => {
    if (inflightBoards.has(key)) return;
    const p = buildLive()
      .then((body) => cache.put(key, { body, at: Date.now() }, STALE_TTL_MS))
      .catch((error) =>
        console.error(getTimestamp(), "departures refresh failed", key, error),
      )
      .finally(() => inflightBoards.delete(key));
    inflightBoards.set(key, p);
  };
  if (entry) {
    if (now - entry.at >= CACHE_MS) refresh(); // stale → revalidate in background
    return entry.body;
  }
  refresh(); // cold → build live in the background
  return scheduleFirst();
}

/** The frozen instant, or now. */
const atDate = (at: number | null | undefined) =>
  at == null ? undefined : new Date(at);

const json = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

type PtvDeparture = {
  estimated_departure_utc: string | null;
  platform_number?: string | null; // live platform (metro); null for V/Line
  route_id: number;
  run_ref?: string;
  scheduled_departure_utc: string | null;
};
// vehicle_descriptor.id is the Yarra Trams fleet number, the same as TramTracker's VehicleNo, so it joins
// the two boards per tram. destination_name is the run's real terminus even for city-bound runs (whose
// `direction` reads "City"), so it's matched against the GTFS headsign.
type PtvRun = {
  destination_name?: string | null;
  vehicle_descriptor?: { id?: string | null } | null;
};
type PtvDeparturesResponse = {
  departures?: PtvDeparture[];
  routes?: Record<string, { route_name?: string; route_number?: string }>;
  runs?: Record<string, PtvRun>;
};

const minute = (iso: string | null | undefined) =>
  iso ? iso.slice(0, 16) : ""; // YYYY-MM-DDTHH:MM
const normNum = (s: string | null | undefined) =>
  String(s ?? "")
    .trim()
    .toLowerCase();
// Drops "via …" ("Sandringham via Flinders" → "sandringham") and "station"/"railway", so the two systems'
// spellings line up. This disambiguates a through-service: one GTFS route (Williamstown line) carries
// departures PTV labels by actual terminus (Sandringham vs Williamstown).
const normDest = (s: string | null | undefined) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/\s+via\s+.*$/, "")
    .replace(/\brailway\b/g, "")
    .replace(/\bstation\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Rail replacement buses' stop_url is the station's PTV id, so a PTV call returns the station's trains,
// which the minute-match would splice onto the bus rows. PTV has no real-time for these buses, so they're
// skipped.
const isReplacementBus = (d: StopDeparture) =>
  d.routeType === RouteType.ReplacementBus;

// Matches one-to-one on departure minute and line, each PTV departure used once: a whole station shares one
// PTV stop id, so a looser match would let same-minute rows on different lines collide.
async function withEstimates(
  stopId: string,
  scheduled: StopDeparture[],
): Promise<{ live: boolean; rows: StopDeparture[] }> {
  const ptvId = getStopPtvId(stopId);
  const overlayable = scheduled.filter((d) => !isReplacementBus(d));
  if (!ptvConfigured() || ptvId == null || overlayable.length === 0) {
    return { live: false, rows: scheduled };
  }

  // One PTV call per distinct mode present (usually one).
  const ptvTypes = [
    ...new Set(overlayable.map((d) => gtfsToPtvRouteType(d.routeType))),
  ];
  type PtvCandidate = {
    dest: string; // normalised run destination — the primary match key (see normDest)
    estimated: string | null;
    platform: string | null;
    route: string; // line key (route_number, or route_name — metro leaves route_number blank)
    vehicleNo: number | null;
    vehicleRef: string | null;
  };
  const byMinute = new Map<string, PtvCandidate[]>();
  let any = false;
  for (const t of ptvTypes) {
    try {
      const res = await ptvGet<PtvDeparturesResponse>(
        `/v3/departures/route_type/${t}/stop/${ptvId}?max_results=60&include_cancelled=false&expand=Route&expand=Run&expand=VehicleDescriptor`,
      );
      any = true;
      for (const d of res.departures ?? []) {
        const key = minute(d.scheduled_departure_utc);
        if (!key) continue;
        const r = res.routes?.[String(d.route_id)];
        // Metro leaves route_number blank (the line is in route_name); without a line key, a shared station
        // id (all Flinders St platforms are PTV stop 1071) can't tell Mernda from Werribee at one minute.
        const route = normNum(r?.route_number || r?.route_name);
        const run = d.run_ref ? res.runs?.[d.run_ref] : null;
        const fleet = run?.vehicle_descriptor?.id;
        const vehicleRef = fleet != null && fleet !== "" ? fleet : null;
        const vehicleNo =
          vehicleRef != null && !Number.isNaN(Number(vehicleRef))
            ? Number(vehicleRef)
            : null;
        const platform =
          d.platform_number != null && String(d.platform_number).trim() !== ""
            ? String(d.platform_number).trim()
            : null;
        const list = byMinute.get(key) ?? [];
        list.push({
          estimated: d.estimated_departure_utc ?? null,
          route,
          dest: normDest(run?.destination_name),
          vehicleNo,
          vehicleRef,
          platform,
        });
        byMinute.set(key, list);
      }
    } catch (error) {
      console.error(
        getTimestamp(),
        "PTV departures failed for stop",
        stopId,
        "route_type",
        t,
        error,
      );
    }
  }
  if (!any) return { live: false, rows: scheduled };

  // Same minute, one-to-one (`used`). The key is the destination: a through-service is one GTFS route but
  // PTV splits it by terminus, so line + minute alone hands out the wrong platform. Preference: destination
  // + line, then destination, then line (for headsigns that don't normalise equal). No confident match ⇒
  // schedule-only.
  const used = new Set<PtvCandidate>();
  let matched = false;
  const rows = scheduled.map((d) => {
    if (isReplacementBus(d)) return d; // never inherit the parent station's train estimate
    const candidates = byMinute.get(minute(d.scheduled));
    if (!candidates) return d;
    const want = normNum(d.routeNumber);
    const wantDest = normDest(d.destination);
    const free = candidates.filter((c) => !used.has(c));
    const match =
      (wantDest && want
        ? free.find((c) => c.dest === wantDest && c.route === want)
        : null) ??
      (wantDest ? free.find((c) => c.dest === wantDest) : null) ??
      (want ? free.find((c) => c.route === want) : null);
    if (!match) return d;
    used.add(match);
    matched = true;
    return {
      ...d,
      estimated: match.estimated,
      vehicleNo: match.vehicleNo,
      vehicleRef: match.vehicleRef,
      // Keeps the schedule's platform when PTV omits it.
      platform: match.platform ?? d.platform,
    };
  });
  return { live: matched, rows };
}

// TramTracker is the authoritative real-time board for a tram stop: it lists every upcoming tram, including
// services that terminate here, which the GTFS departure schedule omits. Null when the stop has no
// TramTracker mapping or the service is unavailable → PTV fallback.
async function tramTrackerBoard(
  stopId: string,
  at?: number | null,
): Promise<StopDeparture[] | null> {
  const preds =
    at == null
      ? await getTramTrackerStopBoard(stopId)
      : await archivedStopBoardAt(at, stopId);
  return tramRowsFromPredictions(stopId, preds);
}

/** Split out so a stop identified only by its TramTracker StopNo can build the same board without a GTFS
 *  stop id. */
function tramRowsFromPredictions(
  stopId: string,
  preds: TtStopPrediction[] | null,
): StopDeparture[] | null {
  if (!preds || preds.length === 0) return null;
  const routeIdByNumber = getTramRouteIdByNumber();
  // Routes that only ever terminate here. Our rows are partly derived from the sweep's plans, which run to
  // the end of a journey, so unlike a real TramTracker board they contain terminating trams.
  const terminating = dropOffOnlyRoutes(stopId);
  // That rule is per route, so it can't fire where a route both terminates and runs through (Batman Park
  // #124: 2381 route-96 departures, 38 terminations), and the terminating rows listed twice beside their
  // schedule row (tram 235's 12a: a 00:34 departure beside its own 00:32 arrival). So ask the row's own
  // trip. PlanCall.tripId may be a later run's matched trip, which is why this can't read the vehicle's
  // current trip (trams 255 and 257 were due here on a run terminating at Batman Park while on one ending
  // at St Kilda).
  const endsHere = (tripId: string | null | undefined) => {
    if (!tripId) return false;
    const stops = stopTimesForTrip(tripId);
    return stops.length > 0 && stops[stops.length - 1].stopId === stopId;
  };
  const rows: StopDeparture[] = [];
  for (const p of preds) {
    if (!p.predicted) continue;
    // TramTracker RouteNo carries a variant suffix ("3a"); GTFS short_names are bare.
    const base = p.routeNo.replace(/[^0-9].*$/, "");
    const suffix = p.routeNo.slice(base.length);
    rows.push({
      // Otherwise found via vehicleNo, or from stop + time later (resolveUnmatchedTramTrips).
      tripId: p.tripId ?? "",
      routeId: routeIdByNumber.get(base) ?? "",
      routeType: RouteType.Tram,
      routeNumber: p.routeNo,
      suffix,
      destination: p.destination,
      directionId: null,
      shapeId: null,
      scheduled: p.predicted, // no schedule from TramTracker; use the prediction
      estimated: p.predicted,
      estimatedTt: p.predicted, // PTV estimate attached later (ordinal match)
      estimatedPtv: null,
      vehicleNo: p.vehicleNo || null,
      vehicleRef: p.vehicleNo ? String(p.vehicleNo) : null,
      // Nothing of this route ever leaves this stop, or this call is the last stop of its own trip.
      dropOffOnly:
        terminating.has(routeIdByNumber.get(base) ?? "") || endsHere(p.tripId),
    });
  }
  rows.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  return rows;
}

// Farther apart than this, a PTV departure and a TramTracker prediction are different trams.
const MATCH_TOLERANCE_MS = 180_000;

// Optimal 1-to-1 alignment of predictions (predicted times) to PTV departures (scheduled times) for one
// route. Trams don't reorder, so the pairing is monotonic and a Needleman–Wunsch-style DP finds it: match
// within tolerance (cost = squared difference) or skip one side (free), maximising matches, ties by lowest
// summed cost. E.g. TT [10:59, 11:05], PTV [11:04, 11:16, 11:28]: 11:05↔11:04 matches, 10:59 doesn't.
function alignByTime(
  tts: StopDeparture[],
  pvs: StopDeparture[],
): [StopDeparture, StopDeparture][] {
  const T = tts.map((x) => Date.parse(x.estimatedTt ?? x.scheduled));
  const P = pvs.map((p) => Date.parse(p.scheduled));
  const m = tts.length;
  const n = pvs.length;
  type Cell = { cost: number; from: "m" | "t" | "p" | ""; matches: number };
  const dp: Cell[][] = Array.from({ length: m + 1 }, () =>
    Array.from({ length: n + 1 }, () => ({
      matches: 0,
      cost: 0,
      from: "" as const,
    })),
  );
  for (let i = 1; i <= m; i++) dp[i][0] = { matches: 0, cost: 0, from: "t" };
  for (let j = 1; j <= n; j++) dp[0][j] = { matches: 0, cost: 0, from: "p" };
  const better = (a: Cell, b: Cell) =>
    a.matches !== b.matches ? a.matches > b.matches : a.cost < b.cost;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const options: Cell[] = [
        { matches: dp[i - 1][j].matches, cost: dp[i - 1][j].cost, from: "t" }, // skip prediction
        { matches: dp[i][j - 1].matches, cost: dp[i][j - 1].cost, from: "p" }, // skip departure
      ];
      const diff = Math.abs(T[i - 1] - P[j - 1]);
      if (!Number.isNaN(diff) && diff <= MATCH_TOLERANCE_MS) {
        options.push({
          matches: dp[i - 1][j - 1].matches + 1,
          cost: dp[i - 1][j - 1].cost + diff * diff,
          from: "m",
        });
      }
      dp[i][j] = options.reduce((a, b) => (better(a, b) ? a : b));
    }
  }
  const pairs: [StopDeparture, StopDeparture][] = [];
  for (let i = m, j = n; i > 0 && j > 0;) {
    const f = dp[i][j].from;
    if (f === "m") pairs.push([tts[--i], pvs[--j]]);
    else if (f === "t") i--;
    else j--;
  }
  return pairs;
}

// Every TramTracker prediction is a real tram and is kept as-is, never deduped. Each PTV departure merges
// into at most one prediction, lending it its scheduled time:
//   0. same trip; 1. fleet number (PTV vehicle_descriptor.id = TramTracker VehicleNo, only where PTV has
//   real-time, so not e.g. the City Circle); 2. per route, time alignment of the leftovers (alignByTime).
// Unmatched PTV departures render as their own rows, so a tram appears exactly once.
function mergeTramBoard(
  ttRows: StopDeparture[],
  ptvTram: StopDeparture[],
): StopDeparture[] {
  const base = (r: string) => r.replace(/[^0-9].*$/, ""); // "3a" → "3" (PTV uses the base number)
  const rows: StopDeparture[] = ttRows.map((tt) => ({ ...tt })); // TramTracker = source of truth
  const usedPtv = new Set<StopDeparture>();
  const matchedTt = new Set<StopDeparture>();
  // Departures merge with departures, arrivals with arrivals, so a through tram can't inherit a terminating
  // trip's identity. Our TramTracker rows include a tram's final stop (they're partly sweep plans, see
  // dropOffOnlyRoutes), so they split the same way; otherwise the arrivals listed twice.
  const ptvDep = ptvTram.filter((p) => !p.dropOffOnly);
  const ptvArr = ptvTram.filter((p) => p.dropOffOnly);
  const lend = (tt: StopDeparture, p: StopDeparture) => {
    usedPtv.add(p);
    matchedTt.add(tt);
    if (p.scheduled) tt.scheduled = p.scheduled; // real schedule → row shows schedule vs estimate
    // Same physical service, so this is the actual trip behind the prediction: selection then resolves the
    // real stop times, shape and direction. TramTracker rows carry none of these (tripId "", shapeId null).
    if (!tt.tripId && p.tripId) tt.tripId = p.tripId;
    if (tt.shapeId == null && p.shapeId != null) tt.shapeId = p.shapeId;
    if (tt.directionId == null && p.directionId != null)
      tt.directionId = p.directionId;
    if (tt.serviceDate == null && p.serviceDate != null)
      tt.serviceDate = p.serviceDate;
    // So the row's status dot knows if the service is mid-journey; a prediction has no schedule of its own.
    if (tt.originScheduled == null && p.originScheduled != null)
      tt.originScheduled = p.originScheduled;
  };

  const byTime = (x: StopDeparture, y: StopDeparture) =>
    Date.parse(x.estimatedTt ?? x.scheduled) -
    Date.parse(y.estimatedTt ?? y.scheduled);

  const mergeKind = (tts: StopDeparture[], ptvs: StopDeparture[]) => {
    // 0. Same trip: needs no tolerance, since a plan call knows its trip. Tram 235's terminating 12a sat 3
    //    minutes from its own schedule row, just past the time tolerance, and listed twice.
    for (const tt of tts) {
      if (!tt.tripId) continue;
      const match = ptvs.find((p) => !usedPtv.has(p) && p.tripId === tt.tripId);
      if (match) lend(tt, match);
    }
    // 1. Fleet number. Nearest in time breaks ties on a loop (City Circle) where one vehicle passes twice.
    for (const tt of tts) {
      if (tt.vehicleNo == null || matchedTt.has(tt)) continue;
      const ttT = Date.parse(tt.estimatedTt ?? tt.scheduled);
      let match: StopDeparture | undefined;
      let bestDiff = Infinity;
      for (const p of ptvs) {
        if (
          usedPtv.has(p) ||
          p.vehicleNo == null ||
          p.vehicleNo !== tt.vehicleNo
        )
          continue;
        const diff = Math.abs(Date.parse(p.scheduled) - ttT);
        if (diff < bestDiff) {
          bestDiff = diff;
          match = p;
        }
      }
      if (match) lend(tt, match);
    }

    // 2. Least-squares time alignment per base route over what's left.
    for (const r of new Set(
      [...tts, ...ptvs].map((x) => base(x.routeNumber)),
    )) {
      const left = tts
        .filter((tt) => !matchedTt.has(tt) && base(tt.routeNumber) === r)
        .sort(byTime);
      const right = ptvs
        .filter((p) => !usedPtv.has(p) && base(p.routeNumber) === r)
        .sort(byTime);
      for (const [tt, p] of alignByTime(left, right)) lend(tt, p);
    }
  };

  mergeKind(
    rows.filter((tt) => !tt.dropOffOnly),
    ptvDep,
  );
  mergeKind(
    rows.filter((tt) => tt.dropOffOnly),
    ptvArr,
  );

  // Unmerged PTV rows render as schedule, estimate stripped. TramTracker answered for this stop, so a
  // service it didn't mention is one it says nothing is coming for, while PTV keeps publishing
  // timetable-plus-delay through closures (30 Sep: route 58 at 139 Glenferrie Rd and route 6 at 53 Malvern
  // Rd, silent on TramTracker, had 13 and 15 GTFS-R predictions). The row stays: timetabled, not sighted.
  for (const p of [...ptvDep, ...ptvArr]) {
    if (!usedPtv.has(p))
      rows.push({
        ...p,
        estimated: null,
        estimatedPtv: null,
        estimatedTt: null,
      });
  }
  return rows;
}

// Give a TramTracker prediction its GTFS trip when the PTV merge couldn't. TramTracker returns VehicleNo 0
// for services it hasn't assigned a tram to (past its live view, or untracked routes like the City Circle),
// so those rows had no vehicle and no trip and a click did nothing. One route calls at one stop once per
// run, so the stop and clock resolve the trip from the schedule, as the sweep does for later runs.
//
// Narrow on purpose: only rows the merge left unidentified (a lent trip is better), only rows with no
// vehicle, one trip per row. A row that resolves to nothing stays unselectable rather than guessed.
function resolveUnmatchedTramTrips(
  stopId: string,
  rows: StopDeparture[],
  at?: number | null,
): void {
  const taken = new Set(rows.map((row) => row.tripId).filter(Boolean));
  const routeIdByNumber = getTramRouteIdByNumber();
  for (const row of rows) {
    if (
      row.tripId ||
      row.routeType !== RouteType.Tram ||
      row.vehicleNo != null ||
      row.vehicleRef != null
    )
      continue;
    const routeId =
      row.routeId ||
      routeIdByNumber.get(row.routeNumber.replace(/[^0-9].*$/, "")) ||
      "";
    if (!routeId) continue;
    const match = matchTramServiceTrip(
      routeId,
      stopId,
      row.estimatedTt ?? row.scheduled,
      // A replayed board's service days are its own, not today's. See matchTramTrip.
      { at: at ?? undefined },
    );
    if (!match || taken.has(match.tripId)) continue;
    taken.add(match.tripId);
    row.tripId = match.tripId;
    row.shapeId ??= match.shapeId;
    row.directionId ??= match.directionId;
    row.serviceDate ??= match.serviceDate;
  }
}

// Every platform's schedule, time-sorted, no PTV: the schedule-first payload and the base buildStationUnion
// overlays.
export function stationScheduleRows(
  ids: string[],
  windowMin: number,
  limit: number,
  at?: number | null,
): StopDeparture[] {
  return ids
    .flatMap((id) =>
      getStopDepartures(id, { windowMin, limit, now: atDate(at) }),
    )
    .sort((a, b) => a.scheduled.localeCompare(b.scheduled))
    .map((d) => ({ ...d, estimatedPtv: null, estimatedTt: null }));
}

// A station's platforms share one PTV stop id, so live platform_number is all that tells them apart. One
// withEstimates pass over the union lets each PTV departure be claimed once across the station;
// per-platform overlays double-booked it (Southern Cross P13/P14). Rail only. Always a live build.
export async function buildStationUnion(
  platformStopIds: string[],
  opts?: { at?: number | null; limit?: number; windowMin?: number },
): Promise<{
  live: boolean;
  rows: StopDeparture[];
  source: StopDeparturesResponse["source"];
}> {
  const windowMin = opts?.windowMin ?? 120;
  const limit = opts?.limit ?? 100;
  const at = opts?.at ?? null;
  const ids = [...platformStopIds].sort();

  const scheduled = ids
    .flatMap((id) =>
      getStopDepartures(id, { windowMin, limit, now: atDate(at) }),
    )
    .sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  // Any platform's PTV id drives the whole station. Skipped for a replayed board: PTV only answers about
  // now and isn't archived.
  const ptv =
    at == null
      ? await withEstimates(ids[0] ?? "", scheduled)
      : { live: false, rows: scheduled };
  const rows = ptv.rows.map((d) => ({
    ...d,
    estimatedPtv: d.estimated ?? null,
    estimatedTt: null,
  }));
  return {
    live: ptv.live,
    source: (ptv.live ? "ptv" : "schedule") as StopDeparturesResponse["source"],
    rows,
  };
}

// GTFS schedule + PTV estimates + TramTracker merge, served via getBoard.
export async function buildStopDepartures(
  stopId: string,
  opts?: { at?: number | null; limit?: number; windowMin?: number },
): Promise<StopDeparturesResponse> {
  const windowMin = opts?.windowMin ?? 120;
  const limit = opts?.limit ?? 100;
  const at = opts?.at ?? null;
  // A coded rail platform with siblings is served from the station-wide union, so its live platform is
  // consistent across the station.
  const siblings = getPlatformSiblings(stopId);
  const platformCode = siblings.length > 1 ? getStopPlatform(stopId) : null;
  const cacheKey = `departures:${at ?? "live"}:${stopId}:${windowMin}:${limit}`;

  // Services scheduled here or live here (a reassigned train shows on both its old and new platform).
  const forPlatform = (rows: StopDeparture[]) =>
    platformCode
      ? rows.filter(
          (d) =>
            d.scheduledPlatform === platformCode ||
            (d.platform ?? d.scheduledPlatform) === platformCode,
        )
      : rows;

  const scheduleFirst = (): StopDeparturesResponse => {
    const rows = platformCode
      ? stationScheduleRows(siblings, windowMin, limit, at)
      : getStopDepartures(stopId, { windowMin, limit, now: atDate(at) }).map(
          (d) => ({
            ...d,
            estimatedPtv: null,
            estimatedTt: null,
          }),
        );
    return {
      stopId,
      live: false,
      source: "schedule",
      departures: forPlatform(rows).slice(0, limit),
      pending: true,
    };
  };

  const buildLive = async (): Promise<StopDeparturesResponse> => {
    if (platformCode) {
      const union = await buildStationUnion(siblings, {
        windowMin,
        limit,
        at,
      });
      return {
        stopId,
        live: union.live,
        source: union.source,
        departures: forPlatform(union.rows).slice(0, limit),
      };
    }

    const scheduled = getStopDepartures(stopId, {
      windowMin,
      limit,
      now: atDate(at),
    });
    // Fired together: two independent external calls, so a tram stop waits half as long. PTV is skipped for
    // a replayed board (it only answers about now, with no archive).
    const [ptv, ttTram] = await Promise.all([
      at == null
        ? withEstimates(stopId, scheduled)
        : Promise.resolve({ live: false, rows: scheduled }),
      tramTrackerBoard(stopId, at),
    ]);
    const ptvRows = ptv.rows.map((d) => ({
      ...d,
      estimatedPtv: d.estimated ?? null,
      estimatedTt: null,
    }));
    // For trams, mergeTramBoard folds PTV's rows into TramTracker's so a tram isn't listed twice; other
    // modes stay PTV.
    let rows: StopDeparture[] = ptvRows;
    let source: StopDeparturesResponse["source"] = ptv.live
      ? "ptv"
      : "schedule";
    if (ttTram) {
      const ptvTram = ptvRows.filter((d) => d.routeType === RouteType.Tram);
      const nonTram = ptvRows.filter((d) => d.routeType !== RouteType.Tram);
      const tramRows = mergeTramBoard(ttTram, ptvTram);
      resolveUnmatchedTramTrips(stopId, tramRows, at);
      rows = [...tramRows, ...nonTram]
        .sort((a, b) =>
          (a.estimated ?? a.scheduled).localeCompare(
            b.estimated ?? b.scheduled,
          ),
        )
        .slice(0, limit);
      source = "tramtracker";
    }
    return { stopId, live: source !== "schedule", source, departures: rows };
  };

  // A past instant is immutable: nothing to revalidate, and no schedule-first placeholder to re-poll for.
  if (at != null) {
    const hit = cache.get(cacheKey) as StopDeparturesResponse | null;
    if (hit) return hit;
    const body = await buildLive();
    cache.put(cacheKey, body, STALE_TTL_MS);
    return body;
  }
  return getBoard(cacheKey, buildLive, scheduleFirst);
}

/** A bare StopNo board, shared by every viewer for one board TTL. */
async function stopNoBoard(stopNo: number, stopId: string | null) {
  const key = `departures:stop-no:${stopNo}:${stopId ?? ""}`;
  const hit = cache.get(key) as StopDeparturesResponse | null;
  if (hit) return hit;
  return once(key, async () => {
    const preds = await getTramTrackerStopBoardByNo(stopNo);
    const rows = tramRowsFromPredictions(stopId || String(stopNo), preds) ?? [];
    const body: StopDeparturesResponse = {
      stopId: stopId ?? "",
      live: rows.length > 0,
      source: rows.length ? "tramtracker" : "schedule",
      departures: await withVariantVerdict(rows.slice(0, 100)),
    };
    cache.put(key, body, CACHE_MS);
    return body;
  });
}

// The board's window and length are fixed: as query parameters every value was a fresh cache entry.
export async function GET(request: Request) {
  const url = new URL(request.url);

  // A TramTracker StopNo asks for that StopNo's board alone, with no GTFS schedule merged: a stop the
  // bridge has no GTFS id for, or one selected through the debug overlay. At a terminus they differ: StopNo
  // 8014 takes arrivals only, while the GTFS stop it shares with its outbound twin has a full day of
  // departures. `stop_id`, when given, only classifies the rows (terminating routes, last-stop calls).
  const stopNo = Number(url.searchParams.get("stop_no"));
  const stopIdParam = url.searchParams.get("stop_id");
  const stopId =
    stopIdParam && getStopCoords().has(stopIdParam) ? stopIdParam : null;
  if (stopNo) {
    if (!(stopNo in TRAM_STOP_MAP))
      return json(JSON.stringify({ error: "unknown stop_no" }), 404);
    // A TramTracker-only stop's own id is its StopNo with a prefix.
    const ownId =
      stopIdParam === `${TT_STOP_PREFIX}${stopNo}` ? stopIdParam : null;
    return json(JSON.stringify(await stopNoBoard(stopNo, stopId ?? ownId)));
  }

  if (!stopIdParam)
    return json(JSON.stringify({ error: "stop_id is required" }), 400);
  if (!stopId) return json(JSON.stringify({ error: "unknown stop_id" }), 404);

  const result = await buildStopDepartures(stopId);
  // Stamped on a copy rather than inside the builder: `result` can come straight from the board cache.
  return json(
    JSON.stringify({
      ...result,
      departures: await withVariantVerdict(result.departures),
    }),
  );
}

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  cache.clear();
});

// Sizes for /api/debug/memory.
registerCache("departures", cache);
