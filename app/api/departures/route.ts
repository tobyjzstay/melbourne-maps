export const dynamic = "force-dynamic";

import {
  getPlatformSiblings,
  getStopDepartures,
  getStopPlatform,
  getStopPtvId,
  getTramRouteIdByNumber,
} from "@/app/api/util";
import { getTramTrackerStopBoard } from "@/app/api/tramtracker";
import { getTimestamp } from "@/app/lib/timestamp";
import { StopDeparture, StopDeparturesResponse } from "@/types/departures";
import { RouteType } from "@/types/gtfs";
import cache from "memory-cache";
import { gtfsToPtvRouteType, ptvConfigured, ptvGet } from "../ptv";

// Next arriving services at a stop: the GTFS static schedule, overlaid with PTV
// Timetable real-time estimates when the stop carries a PTV id (stop_url) and the
// API is configured. Estimates refresh often, so cache each stop for 20s.
const CACHE_MS = 20_000;

const json = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

// Subset of the PTV /v3/departures response we consume.
type PtvDeparture = {
  route_id: number;
  run_ref?: string;
  scheduled_departure_utc: string | null;
  estimated_departure_utc: string | null;
  platform_number?: string | null; // live platform (metro); null for V/Line
};
// A run's vehicle_descriptor.id is the Yarra Trams fleet number (supplier "tramTRACKER®")
// — the same value as TramTracker's VehicleNo, so it joins the two boards per physical tram.
type PtvRun = { vehicle_descriptor?: { id?: string | null } | null };
type PtvDeparturesResponse = {
  departures?: PtvDeparture[];
  routes?: Record<string, { route_number?: string; route_name?: string }>;
  runs?: Record<string, PtvRun>;
};

const minute = (iso: string | null | undefined) =>
  iso ? iso.slice(0, 16) : ""; // YYYY-MM-DDTHH:MM
const normNum = (s: string | null | undefined) =>
  String(s ?? "")
    .trim()
    .toLowerCase();

// Rail replacement buses are pinned to their parent rail station: their GTFS stop_url is the STATION's
// PTV id, so a PTV departures call returns the station's actual TRAINS, which the minute-match would then
// splice onto the bus rows (borrowing a train's estimate + 6-car consist id). PTV exposes no real-time for
// these buses, so they're skipped. (Ingest retags them from UrbanRail to the GTFS ReplacementBus type.)
const isReplacementBus = (d: StopDeparture) =>
  d.routeType === RouteType.ReplacementBus;

// Overlay PTV estimates (+ vehicle + live platform) onto the scheduled rows, matching one-to-one on
// departure minute AND line. Both are required and each PTV departure is used once — a whole station
// shares one PTV stop id, so a looser match would let same-minute rows on different lines collide.
async function withEstimates(
  stopId: string,
  scheduled: StopDeparture[],
): Promise<{ live: boolean; rows: StopDeparture[] }> {
  const ptvId = getStopPtvId(stopId);
  // Only rows we can meaningfully match to PTV — replacement buses would match the station's trains.
  const overlayable = scheduled.filter((d) => !isReplacementBus(d));
  if (!ptvConfigured() || ptvId == null || overlayable.length === 0) {
    return { live: false, rows: scheduled };
  }

  // One PTV call per distinct mode present in the (overlayable) schedule (usually one).
  const ptvTypes = [
    ...new Set(overlayable.map((d) => gtfsToPtvRouteType(d.routeType))),
  ];
  // minute → list of PTV departures (each matched to at most one scheduled row).
  type PtvCandidate = {
    estimated: string | null;
    route: string; // line key (route_number, or route_name — metro leaves route_number blank)
    vehicleNo: number | null;
    vehicleRef: string | null;
    platform: string | null;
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
        // Metro leaves route_number blank (the line is in route_name), so fall back to route_name —
        // without a line key, a shared-station id (all Flinders St platforms are PTV stop 1071) can't
        // tell Mernda from Werribee at the same minute.
        const route = normNum(r?.route_number || r?.route_name);
        // Fleet number off the departure's run (matches TramTracker's VehicleNo).
        const fleet = d.run_ref
          ? res.runs?.[d.run_ref]?.vehicle_descriptor?.id
          : null;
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

  // Match each scheduled row to a PTV departure at the SAME minute AND SAME line, one-to-one. The line
  // key is required (no blind "first with an estimate" fallback) and each PTV departure is consumed once
  // (`used`) — otherwise, because a whole station shares one PTV stop id, several rows at the same minute
  // would all grab the same train and inherit its vehicle + platform (Mernda showing Werribee's tram set).
  // A row with no confident match stays schedule-only rather than borrowing a neighbouring line's data.
  const used = new Set<PtvCandidate>();
  let matched = false;
  const rows = scheduled.map((d) => {
    if (isReplacementBus(d)) return d; // never inherit the parent station's train estimate
    const candidates = byMinute.get(minute(d.scheduled));
    const want = normNum(d.routeNumber);
    if (!candidates || !want) return d;
    const match = candidates.find((c) => !used.has(c) && c.route === want);
    if (!match) return d;
    used.add(match);
    matched = true;
    return {
      ...d,
      estimated: match.estimated,
      vehicleNo: match.vehicleNo,
      vehicleRef: match.vehicleRef,
      // Live platform overrides the scheduled one; keep the schedule's when PTV omits it.
      platform: match.platform ?? d.platform,
    };
  });
  return { live: matched, rows };
}

// TramTracker is the authoritative real-time board for a tram stop: it lists every
// upcoming tram physically arriving (including services that TERMINATE here, which
// the GTFS departure schedule omits — that's why our old board only showed one
// route). Build tram rows straight from those predictions. Returns null when the
// stop has no TramTracker mapping or the service is unavailable → PTV fallback.
async function tramTrackerBoard(
  stopId: string,
): Promise<StopDeparture[] | null> {
  const preds = await getTramTrackerStopBoard(stopId);
  if (!preds || preds.length === 0) return null;
  const routeIdByNumber = getTramRouteIdByNumber();
  const rows: StopDeparture[] = [];
  for (const p of preds) {
    if (!p.predicted) continue;
    // TramTracker RouteNo carries a variant suffix ("3a"); GTFS short_names are bare.
    const base = p.routeNo.replace(/[^0-9].*$/, "");
    const suffix = p.routeNo.slice(base.length);
    rows.push({
      tripId: "", // TramTracker predictions have no GTFS trip; located via vehicleNo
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
    });
  }
  rows.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  return rows;
}

// A PTV departure and a TramTracker prediction are treated as the same tram only if they are
// within this of each other; farther apart, each is rendered on its own.
const MATCH_TOLERANCE_MS = 180_000; // 3 min

// Optimal 1-to-1 alignment of predictions (their predicted times) to PTV departures (their
// scheduled times) for one route. Trams don't reorder, so both are sorted by time and the best
// pairing is monotonic — a Needleman–Wunsch-style DP finds it: each cell either matches the two
// current entries (only within tolerance, cost = squared time difference), or skips one side
// (free). It maximises the number of matches, breaking ties by the lowest summed squared
// difference — the "line of best fit". Returns the matched [prediction, departure] pairs; any
// entry left unmatched is a tram with no good counterpart. Example — TT [10:59, 11:05],
// PTV [11:04, 11:16, 11:28]: 11:05↔11:04 (1 min) matches, 10:59 (5 min off) stays unmatched.
function alignByTime(
  tts: StopDeparture[],
  pvs: StopDeparture[],
): [StopDeparture, StopDeparture][] {
  const T = tts.map((x) => Date.parse(x.estimatedTt ?? x.scheduled));
  const P = pvs.map((p) => Date.parse(p.scheduled));
  const m = tts.length;
  const n = pvs.length;
  type Cell = { matches: number; cost: number; from: "m" | "t" | "p" | "" };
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

// TramTracker (Yarra Trams) is the authoritative live board for a tram stop: every prediction
// it returns is a real tram and is kept as-is — we never dedupe TramTracker entries. Each PTV
// departure merges into at most one prediction (1-to-1), lending it its real scheduled time so
// the row can show schedule vs estimate. Two steps decide the pairing:
//   1. Fleet number — PTV's run vehicle_descriptor.id equals TramTracker's VehicleNo, an exact
//      per-tram key (present only where PTV has real-time, so not for e.g. City Circle).
//   2. Per route, a least-squares time alignment of the leftovers (see alignByTime).
// Any PTV departure still unmatched (no assigned vehicle, or beyond TramTracker's live view) is
// rendered as its own row. A tram therefore appears exactly once.
function mergeTramBoard(
  ttRows: StopDeparture[],
  ptvTram: StopDeparture[],
): StopDeparture[] {
  const base = (r: string) => r.replace(/[^0-9].*$/, ""); // "3a" → "3" (PTV uses the base number)
  const rows: StopDeparture[] = ttRows.map((tt) => ({ ...tt })); // TramTracker = source of truth
  const usedPtv = new Set<StopDeparture>();
  const matchedTt = new Set<StopDeparture>();
  // TramTracker only reports boardable (departing) trams, never terminating ones — so its rows
  // are always departures. Merge them only against PTV *departures*; PTV's terminus rows
  // (drop-off only) are arrivals and are appended untouched, so a through tram can't inherit a
  // terminating trip's flag via a fuzzy time match.
  const ptvDep = ptvTram.filter((p) => !p.dropOffOnly);
  const ptvArr = ptvTram.filter((p) => p.dropOffOnly);
  const lend = (tt: StopDeparture, p: StopDeparture) => {
    usedPtv.add(p);
    matchedTt.add(tt);
    if (p.scheduled) tt.scheduled = p.scheduled; // real schedule → row shows schedule vs estimate
    // Borrow the matched PTV departure's GTFS identity — it's the same physical service, so this is
    // the actual trip behind the prediction. Lets selection resolve the REAL trip (correct stop-time
    // schedule, shape and direction) instead of a representative pattern. TramTracker rows carry none
    // of these on their own (tripId "", shapeId/directionId null).
    if (!tt.tripId && p.tripId) tt.tripId = p.tripId;
    if (tt.shapeId == null && p.shapeId != null) tt.shapeId = p.shapeId;
    if (tt.directionId == null && p.directionId != null)
      tt.directionId = p.directionId;
    if (tt.serviceDate == null && p.serviceDate != null)
      tt.serviceDate = p.serviceDate;
    // Borrow the trip's origin time too, so the row's status dot knows whether the service is
    // currently running (mid-journey) — a TramTracker prediction has no schedule of its own.
    if (tt.originScheduled == null && p.originScheduled != null)
      tt.originScheduled = p.originScheduled;
  };

  // 1. Fleet number: exact same-tram key. Nearest in time breaks ties on a loop route (City
  //    Circle) where the same vehicle passes twice.
  for (const tt of rows) {
    if (tt.vehicleNo == null) continue;
    const ttT = Date.parse(tt.estimatedTt ?? tt.scheduled);
    let match: StopDeparture | undefined;
    let bestDiff = Infinity;
    for (const p of ptvDep) {
      if (usedPtv.has(p) || p.vehicleNo == null || p.vehicleNo !== tt.vehicleNo)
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
  const byTime = (x: StopDeparture, y: StopDeparture) =>
    Date.parse(x.estimatedTt ?? x.scheduled) -
    Date.parse(y.estimatedTt ?? y.scheduled);
  for (const r of new Set(
    [...rows, ...ptvDep].map((x) => base(x.routeNumber)),
  )) {
    const tts = rows
      .filter((tt) => !matchedTt.has(tt) && base(tt.routeNumber) === r)
      .sort(byTime);
    const pvs = ptvDep
      .filter((p) => !usedPtv.has(p) && base(p.routeNumber) === r)
      .sort(byTime);
    for (const [tt, p] of alignByTime(tts, pvs)) lend(tt, p);
  }

  // Every PTV departure that didn't merge into a prediction, plus every terminus row (arrivals,
  // never merged), rendered as its own row.
  for (const p of ptvDep) {
    if (!usedPtv.has(p))
      rows.push({ ...p, estimatedPtv: p.estimated ?? null, estimatedTt: null });
  }
  for (const p of ptvArr)
    rows.push({ ...p, estimatedPtv: p.estimated ?? null, estimatedTt: null });
  return rows;
}

// Build the next-departures board for a single stop (GTFS schedule + PTV estimates + TramTracker
// merge), cached per stop for CACHE_MS. Exported so the station route can aggregate several stops
// while reusing the per-stop cache and all the overlay logic.
export async function buildStopDepartures(
  stopId: string,
  opts?: { windowMin?: number; limit?: number; rebucket?: boolean },
): Promise<StopDeparturesResponse> {
  const windowMin = opts?.windowMin ?? 120;
  const limit = opts?.limit ?? 100;
  // A whole rail station's platforms share ONE PTV id, so PTV's live platform_number is the only thing that
  // tells them apart in real time. When this stop is a coded platform with siblings, build the board from
  // the WHOLE station's schedule, overlay PTV, then keep only rows whose LIVE platform is this one — so a
  // train scheduled at P1 but reassigned to P2 shows on the P2 board (and drops off P1). The station
  // aggregate opts out (rebucket:false): it unions every platform anyway and dedupes vehicles itself, so
  // per-platform re-bucketing there would just be redundant work.
  const rebucket = opts?.rebucket ?? true;
  const siblings = rebucket ? getPlatformSiblings(stopId) : [];
  const platformCode = siblings.length > 1 ? getStopPlatform(stopId) : null;

  const cacheKey = `departures:${stopId}:${windowMin}:${limit}:${platformCode ? "rebucket" : "raw"}`;
  const cached = cache.get(cacheKey) as string | null;
  if (cached) return JSON.parse(cached) as StopDeparturesResponse;

  try {
    // Re-bucketing path: union the sibling platforms' schedules (each row already tagged with its own
    // scheduled platform), overlaid + filtered by live platform below. Otherwise just this stop.
    const scheduled = platformCode
      ? siblings
          .flatMap((sib) => getStopDepartures(sib, { windowMin, limit }))
          .sort((a, b) => a.scheduled.localeCompare(b.scheduled))
      : getStopDepartures(stopId, { windowMin, limit });
    // PTV covers every mode from the GTFS schedule. Tag each row's estimate as PTV.
    const ptv = await withEstimates(stopId, scheduled);
    // Keep only the services whose LIVE platform (PTV's, else the scheduled one) is this platform. This is
    // what re-buckets a reassigned train onto the platform it actually uses. No-op unless re-bucketing.
    const bucketed = platformCode
      ? ptv.rows.filter(
          (d) => (d.platform ?? d.scheduledPlatform) === platformCode,
        )
      : ptv.rows;
    const ptvRows = bucketed.map((d) => ({
      ...d,
      estimatedPtv: d.estimated ?? null,
      estimatedTt: null,
    }));
    // For trams, PTV's estimates already come from TramTracker — dedupe the two (by route
    // + estimate time) so a tram isn't listed twice, adding only TramTracker's rows PTV
    // lacks (terminating services). Other modes stay PTV. Sort by time.
    const ttTram = await tramTrackerBoard(stopId);
    // The union of several platforms' schedules can exceed the window even after the platform filter, so
    // trim back to the requested count (rows are already time-sorted). Single-stop boards are already capped.
    let rows: StopDeparture[] = platformCode
      ? ptvRows.slice(0, limit)
      : ptvRows;
    let source: StopDeparturesResponse["source"] = ptv.live
      ? "ptv"
      : "schedule";
    if (ttTram) {
      const ptvTram = ptvRows.filter((d) => d.routeType === RouteType.Tram);
      const nonTram = ptvRows.filter((d) => d.routeType !== RouteType.Tram);
      rows = [...mergeTramBoard(ttTram, ptvTram), ...nonTram]
        .sort((a, b) =>
          (a.estimated ?? a.scheduled).localeCompare(
            b.estimated ?? b.scheduled,
          ),
        )
        .slice(0, limit);
      source = "tramtracker";
    }
    const live = source !== "schedule";
    const result = {
      stopId,
      live,
      source,
      departures: rows,
    } satisfies StopDeparturesResponse;
    cache.put(cacheKey, JSON.stringify(result), CACHE_MS);
    return result;
  } catch (error) {
    console.error(
      getTimestamp(),
      "Failed to build departures for stop",
      stopId,
      error,
    );
    return {
      stopId,
      live: false,
      source: "schedule",
      departures: [],
    } satisfies StopDeparturesResponse;
  }
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const stopId = url.searchParams.get("stop_id");
  if (!stopId)
    return json(JSON.stringify({ error: "stop_id is required" }), 400);

  const windowMin = Number(url.searchParams.get("window") ?? 120) || 120;
  const limit = Number(url.searchParams.get("limit") ?? 100) || 100;

  const result = await buildStopDepartures(stopId, { windowMin, limit });
  return json(JSON.stringify(result));
}
