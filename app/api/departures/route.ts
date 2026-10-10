export const dynamic = "force-dynamic";

import {
  dropOffOnlyRoutes,
  getPlatformSiblings,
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
import { getTimestamp } from "@/app/lib/timestamp";
import { StopDeparture, StopDeparturesResponse } from "@/types/departures";
import { RouteType } from "@/types/gtfs";
import cache from "memory-cache";
import { gtfsToPtvRouteType, ptvConfigured, ptvGet } from "../ptv";

// Next arriving services at a stop: the GTFS static schedule, overlaid with PTV
// Timetable real-time estimates when the stop carries a PTV id (stop_url) and the
// API is configured. Estimates refresh often, so a cached board is fresh for 20s.
// The same window the tram sweep uses, and deliberately the same constant: a swept stop's board is
// SERVED from the sweep (see fetchStopPredictions), so the two caches expiring on different clocks meant
// one could go looking for a fresher answer than the other could possibly give. Non-tram stops are
// unaffected — they never touch the sweep, and 30s is still inside a minute-granularity board.
const CACHE_MS = BOARD_TTL_MS;
// Keep a board in the cache well past freshness so stale-while-revalidate can serve it instantly while a
// refresh runs. Evicted after this, after which a cold request falls back to schedule-first again.
const STALE_TTL_MS = 10 * 60_000;

// In-flight live builds, keyed by cache key, so concurrent requests trigger only one background refresh.
const inflightBoards = new Map<string, Promise<unknown>>();

// Serve a board with stale-while-revalidate + schedule-first, so a request never blocks on the ~1–2s (up
// to 6s when flaky) PTV call:
//   • fresh cache (<20s)  → return it;
//   • stale cache         → return it immediately AND refresh live in the background (SWR);
//   • cold (no cache)     → kick the live build and return the GTFS schedule right now (schedule-first).
// `buildLive` produces the full overlaid board and its result is cached on success (a failure keeps the
// last good value). `scheduleFirst` is the sync GTFS-only fallback for a cold hit — mark it `pending` so
// the client re-polls promptly to pick up the live data.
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

/** The clock a board is built against: the frozen instant, or now. */
const atDate = (at: number | null | undefined) =>
  at == null ? undefined : new Date(at);

const json = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

// Subset of the PTV /v3/departures response we consume.
type PtvDeparture = {
  estimated_departure_utc: string | null;
  platform_number?: string | null; // live platform (metro); null for V/Line
  route_id: number;
  run_ref?: string;
  scheduled_departure_utc: string | null;
};
// A run's vehicle_descriptor.id is the Yarra Trams fleet number (supplier "tramTRACKER®")
// — the same value as TramTracker's VehicleNo, so it joins the two boards per physical tram.
// destination_name is the run's terminus (e.g. "Sandringham", "Flinders Street") — the key we match
// against the GTFS headsign, since it's the real destination even for city-bound runs (whose `direction`
// unhelpfully reads "City").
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
// Normalise a destination for matching a GTFS headsign against a PTV run's destination_name. Drops the
// "via …" qualifier ("Sandringham via Flinders" → "sandringham") and the "station"/"railway" noise, so the
// two systems' spellings line up. This is the key that disambiguates a through-service: one GTFS route
// (e.g. Williamstown line) carries departures PTV labels by their actual terminus (Sandringham vs
// Williamstown), which line + minute alone can't tell apart.
const normDest = (s: string | null | undefined) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/\s+via\s+.*$/, "")
    .replace(/\brailway\b/g, "")
    .replace(/\bstation\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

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
        // Metro leaves route_number blank (the line is in route_name), so fall back to route_name —
        // without a line key, a shared-station id (all Flinders St platforms are PTV stop 1071) can't
        // tell Mernda from Werribee at the same minute.
        const route = normNum(r?.route_number || r?.route_name);
        const run = d.run_ref ? res.runs?.[d.run_ref] : null;
        // Fleet number off the departure's run (matches TramTracker's VehicleNo).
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

  // Match each scheduled row to a PTV departure at the SAME minute, one-to-one, consuming each departure
  // once (`used`) — a whole station shares one PTV stop id, so several rows at the same minute could
  // otherwise grab the same train's vehicle + platform. The match key is the DESTINATION (normalised run
  // destination ↔ GTFS headsign), because a through-service is one GTFS route but PTV splits its departures
  // by terminus: line + minute alone can't tell a Sandringham working from a Williamstown one and hands the
  // wrong platform out. Preference order: destination + line, then destination, then line (the old
  // behaviour, for rows whose headsigns don't normalise equal). No confident match ⇒ stays schedule-only.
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
  at?: number | null,
): Promise<StopDeparture[] | null> {
  const preds =
    at == null
      ? await getTramTrackerStopBoard(stopId)
      : await archivedStopBoardAt(at, stopId);
  return tramRowsFromPredictions(stopId, preds);
}

/** The rows themselves, split out so a stop identified only by its TramTracker StopNo can build the
 *  same board without a GTFS stop id to look anything up by. */
function tramRowsFromPredictions(
  stopId: string,
  preds: TtStopPrediction[] | null,
): StopDeparture[] | null {
  if (!preds || preds.length === 0) return null;
  const routeIdByNumber = getTramRouteIdByNumber();
  // Routes that only ever TERMINATE here. Our TramTracker rows are partly derived from the sweep's
  // captured plans, which run to the end of a tram's journey, so unlike a real TramTracker stop board
  // they do contain terminating trams — see dropOffOnlyRoutes.
  const terminating = dropOffOnlyRoutes(stopId);
  // ...but that rule is per ROUTE, and it can only fire where a route ONLY terminates here. At a stop a
  // route both terminates at and runs through — Batman Park/Spencer St #124 takes 2381 route-96
  // departures and 38 terminations — it can say nothing, so every TramTracker row defaulted to a
  // departure INCLUDING the ones ending there. The schedule row for the same trip is flagged per trip
  // (stop_sequence === the last), so it landed in Arrivals and the service listed twice: tram 235's
  // 12a showed as a 00:34 departure beside its own 00:32 arrival.
  //
  // So ask the row's own trip instead: if this stop is the last of it, the row is an arrival whatever the
  // route does here in general. A plan call carries that trip (PlanCall.tripId) — the tram's assigned
  // trip for the run it's on, or the matched trip of a later service it has been named for. The latter is
  // why this can't just read the vehicle's CURRENT trip: trams 255 and 257 were each due here on an
  // upcoming run that terminates at Batman Park while the run they were on that moment finished at St
  // Kilda, so their rows kept reading as departures.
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
      // The trip the sweep placed this call on, where it has one — otherwise located via vehicleNo, or
      // resolved from stop + time later (see resolveUnmatchedTramTrips).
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
      // Arrivals, not departures: either nothing of this route ever leaves this stop, or this call is the
      // last stop of its own trip.
      dropOffOnly:
        terminating.has(routeIdByNumber.get(base) ?? "") || endsHere(p.tripId),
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
  // Departures merge with departures, arrivals with arrivals — never across, so a through tram can't
  // inherit a terminating trip's identity (or flag) via a fuzzy time match.
  //
  // TramTracker's OWN stop boards only ever report boardable trams, so its rows used to be departures by
  // construction and only the PTV side needed splitting. That no longer holds: a board partly derived
  // from the sweep's captured plans includes a tram's final stop, so TramTracker rows are split the same
  // way (see dropOffOnlyRoutes). Without this the arrivals merged against nothing and were appended
  // beside the schedule rows describing the same trams — one arrival listed twice.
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

  const byTime = (x: StopDeparture, y: StopDeparture) =>
    Date.parse(x.estimatedTt ?? x.scheduled) -
    Date.parse(y.estimatedTt ?? y.scheduled);

  const mergeKind = (tts: StopDeparture[], ptvs: StopDeparture[]) => {
    // 0. Same TRIP: the strongest key there is, and the only one that needs no tolerance at all. A plan
    //    call knows the trip behind it, so where the schedule row names the same one they are the same
    //    service by definition — however far apart the predicted and scheduled times are. Tram 235's
    //    terminating 12a sat 3 minutes from its own schedule row, just past the time tolerance below, and
    //    listed twice for it.
    for (const tt of tts) {
      if (!tt.tripId) continue;
      const match = ptvs.find((p) => !usedPtv.has(p) && p.tripId === tt.tripId);
      if (match) lend(tt, match);
    }
    // 1. Fleet number: exact same-tram key. Nearest in time breaks ties on a loop route (City
    //    Circle) where the same vehicle passes twice.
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

  // Every PTV row that didn't merge into a prediction, departures and arrivals alike, rendered as its
  // own row — as SCHEDULE, with its estimate stripped.
  //
  // TramTracker answered for this stop, so it is the source here, and a service it did not mention is a
  // service it is saying nothing is coming for. PTV's estimate for that same service is derived from the
  // timetable, and it keeps being published when the service is not running: with a section closed for
  // works, TramTracker predicts nothing through it while GTFS-R goes on predicting the timetable plus a
  // delay. Measured live on 30 Sep: route 58 at 139 Glenferrie Rd and route 6 at 53 Malvern Rd, both
  // silent on TramTracker, both with GTFS-R predicting (13 and 15 trips). Listing those as live times
  // beside TramTracker's own rows tells a rider a tram is two minutes away when none is coming.
  //
  // The row itself stays: the service IS timetabled, and a board that hides it has lost information. It
  // just shows its scheduled time and no estimate, which is the honest state — "booked, nothing sighted".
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

// Give a TramTracker prediction the GTFS trip behind it, when the PTV merge above couldn't.
//
// TramTracker returns VehicleNo 0 for every service it hasn't yet assigned a tram to — everything past
// its live view (the rest of tonight, tomorrow morning) and everything on a route it doesn't track in
// real time, the City Circle being the standing example. Those rows arrive here with no vehicle AND no
// trip, so there was nothing to select: the row rendered as clickable and the click did nothing.
//
// The stop and the clock identify the service on their own — one route calls at one stop once per run —
// so resolve it straight from the schedule, the same way the sweep resolves a tram's later runs. The row
// keeps TramTracker's predicted time; what it gains is the trip behind it, which is what makes the stop
// timeline, shape and direction available on click.
//
// Deliberately narrow. Only rows the merge left unidentified, since a lent trip comes from a real PTV
// departure record and is the better answer; only rows with no vehicle, since one naming a tram is
// already selectable through it; and one trip per row, because two services can't be the same run.
// A row that still resolves to nothing keeps its empty tripId and stays unselectable — better than
// pointing it at a guess.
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
      // The service days a replayed board's rows belong to are its own, not today's — without the
      // anchor every candidate is a day or more away and nothing resolves. See matchTramTrip.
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

// The GTFS-only union of a station's platforms — every platform's schedule, time-sorted, no PTV. The fast
// schedule-first payload (and the base buildStationUnion overlays).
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

// One overlay for a whole rail station. A station's platforms share ONE PTV stop id, so PTV's live
// platform_number is the only thing distinguishing them in real time. This unions every platform's
// schedule and runs a SINGLE withEstimates pass, so each physical PTV departure (and its live platform)
// is claimed by exactly one row across the station. Overlaying per-platform instead — each with its own
// `used` set — lets the same departure match rows on several platforms and double-book one (Southern
// Cross P13/P14 showed the same slot on both). Rail only (no TramTracker). Caching/SWR is the caller's job
// (see getBoard) — this always does the live build.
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
  // Every platform shares one PTV id, so any of them drives the overlay for the whole station. Skipped
  // for a replayed board: PTV only answers about now, and none of it is archived — a station's history
  // is its timetable.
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

// Build the next-departures board for a single stop (GTFS schedule + PTV estimates + TramTracker merge).
// Served via getBoard: fresh cache is returned as-is, a stale one is served while it revalidates, and a
// cold stop returns the GTFS schedule immediately (pending) while the live board builds in the background —
// so a click never blocks on the slow PTV call. Exported so the station route reuses the overlay logic.
export async function buildStopDepartures(
  stopId: string,
  opts?: { at?: number | null; limit?: number; windowMin?: number },
): Promise<StopDeparturesResponse> {
  const windowMin = opts?.windowMin ?? 120;
  const limit = opts?.limit ?? 100;
  const at = opts?.at ?? null;
  // A coded rail platform with siblings is served from the station-wide union (one shared PTV overlay), so
  // its live platform is authoritative and consistent across the station. Anything else (tram/bus stop, a
  // lone platform) is a plain single-stop board.
  const siblings = getPlatformSiblings(stopId);
  const platformCode = siblings.length > 1 ? getStopPlatform(stopId) : null;
  const cacheKey = `departures:${at ?? "live"}:${stopId}:${windowMin}:${limit}`;

  // Filter the platform view to services scheduled here OR live-here (a reassigned train shows on both its
  // old and new platform). No-op for a plain single stop, where every row is already this stop's.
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
      // The parent board (buildStationUnion) still lists each service once; this view repeats a reassigned
      // train onto both platforms so the change is visible from either.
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
    // PTV covers every mode from the GTFS schedule (estimates + live platform); TramTracker adds the tram
    // board. Both are independent external calls, so fire them together — for a tram stop this halves the
    // wait versus awaiting them one after the other.
    //
    // PTV is skipped for a replayed board: its API only answers about now, and there is no archive of it.
    // A historical board is therefore the schedule plus whatever TramTracker was saying — which for a
    // tram stop is the substance of it, and for a train or bus stop leaves the schedule alone.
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
    // For trams, PTV's estimates already come from TramTracker — dedupe the two (by route
    // + estimate time) so a tram isn't listed twice, adding only TramTracker's rows PTV
    // lacks (terminating services). Other modes stay PTV. Sort by time.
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

  // A past instant is immutable: nothing to revalidate, and no reason to hand back a schedule-first
  // placeholder the client then has to re-poll for. Build it once and keep it.
  if (at != null) {
    const hit = cache.get(cacheKey) as StopDeparturesResponse | null;
    if (hit) return hit;
    const body = await buildLive();
    cache.put(cacheKey, body, STALE_TTL_MS);
    return body;
  }
  return getBoard(cacheKey, buildLive, scheduleFirst);
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const windowMin = Number(url.searchParams.get("window") ?? 120) || 120;
  const limit = Number(url.searchParams.get("limit") ?? 100) || 100;

  // A TramTracker StopNo asks for THAT StopNo's board: TramTracker's predictions alone, with no GTFS
  // schedule merged in. Two stops ask this way — one the bridge has no GTFS id for (there is no
  // schedule to merge), and one selected through the debug overlay, where the question is what
  // TramTracker says at this flag rather than what the stop as a whole is doing. A terminus is the
  // case that makes the difference visible: StopNo 8014 takes arrivals only, while the GTFS stop it
  // shares with its outbound twin has a full day of departures.
  //
  // `stop_id`, when given, is only used to CLASSIFY the rows — which routes terminate here, and
  // whether a call is the last stop of its own trip. The predictions are the StopNo's either way.
  const stopNo = Number(url.searchParams.get("stop_no"));
  const stopIdParam = url.searchParams.get("stop_id");
  if (stopNo) {
    const preds = await getTramTrackerStopBoardByNo(stopNo);
    const rows =
      tramRowsFromPredictions(stopIdParam || String(stopNo), preds) ?? [];
    return json(
      JSON.stringify({
        stopId: stopIdParam ?? "",
        live: rows.length > 0,
        source: rows.length ? "tramtracker" : "schedule",
        departures: await withVariantVerdict(rows.slice(0, limit)),
      } satisfies StopDeparturesResponse),
    );
  }

  const stopId = stopIdParam;
  if (!stopId)
    return json(JSON.stringify({ error: "stop_id is required" }), 400);

  const result = await buildStopDepartures(stopId, { windowMin, limit });
  // Stamped here rather than inside the builder: `result` can come straight from the board cache, and
  // the verdict is a cheap map lookup, so a copy at the boundary beats mutating a cached body.
  return json(
    JSON.stringify({
      ...result,
      departures: await withVariantVerdict(result.departures),
    }),
  );
}
