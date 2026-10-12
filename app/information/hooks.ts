import type { Trip } from "@/types/trip";
import {
  StationDeparturesResponse,
  StopDeparturesResponse,
} from "@/types/departures";
import { RunPattern } from "@/types/runpattern";
import { StopDetail } from "@/types/stop";
import { StopInfo } from "@/types/tramtracker";
import React from "react";
import { useFrozenAt } from "../hooks/useClock";
import { useLiveTrams } from "../lib/live-trams";
import {
  getVehicleServices,
  getTrips,
  getStop,
  getStationDepartures,
  getStopDepartures,
  getStopInfo,
  getTramTrackerStopNos,
  getTripStopDelays,
} from "../util";

// Upcoming scheduled trips running the selected shape (variant) — the "Services" list. Refreshed
// periodically so departed trips fall off. `shapeId` undefined → no fetch (empty).
export function useShapeTrips(shapeIds: string | string[] | undefined) {
  const [data, setData] = React.useState<Trip[]>([]);
  const [loading, setLoading] = React.useState(false);
  // A merged variant passes several shapes; a comma-joined key is both a stable effect dep and the
  // exact `shape_id` param the server splits back apart.
  const key = Array.isArray(shapeIds) ? shapeIds.join(",") : (shapeIds ?? "");
  // The debug instant, when one is held: which trips run, and whether they are scheduled, is a
  // question about a service DAY, and these endpoints answer about today unless told otherwise.
  const at = useFrozenAt();

  React.useEffect(() => {
    let cancelled = false;
    const load = async (initial: boolean) => {
      if (!key) {
        if (!cancelled) setData([]);
        return;
      }
      if (initial) setLoading(true);
      try {
        const d = await getTrips({
          shapeIds: Array.isArray(key) ? key : [key],
          at,
        });
        if (!cancelled) setData(d);
      } catch {
        if (!cancelled) setData([]);
      } finally {
        if (initial && !cancelled) setLoading(false);
      }
    };
    queueMicrotask(() => load(true));
    const id = key ? setInterval(() => load(false), 30_000) : undefined;
    return () => {
      cancelled = true;
      if (id) clearInterval(id);
    };
  }, [key, at]);

  return { data, loading };
}

// The selected vehicle's own services — the trips in the GTFS block its current trip belongs to, else
// that trip alone (see getVehicleServices). Only metro trains carry a block, so for everything else this
// is the run it is on. Refreshed like useShapeTrips so departed trips fall off. `tripId` undefined → no
// fetch (empty).
export function useVehicleServices(tripId: string | null | undefined) {
  const [data, setData] = React.useState<Trip[]>([]);
  const [loading, setLoading] = React.useState(false);
  const key = tripId ?? "";
  // The debug instant, when one is held: which trips run, and whether they are scheduled, is a
  // question about a service DAY, and these endpoints answer about today unless told otherwise.
  const at = useFrozenAt();

  React.useEffect(() => {
    let cancelled = false;
    const load = async (initial: boolean) => {
      if (!key) {
        if (!cancelled) setData([]);
        return;
      }
      if (initial) setLoading(true);
      try {
        const d = await getVehicleServices(key, at);
        if (!cancelled) setData(d);
      } catch {
        if (!cancelled) setData([]);
      } finally {
        if (initial && !cancelled) setLoading(false);
      }
    };
    queueMicrotask(() => load(true));
    const id = key ? setInterval(() => load(false), 30_000) : undefined;
    return () => {
      cancelled = true;
      if (id) clearInterval(id);
    };
  }, [key, at]);

  return { data, loading };
}

/** One trip's real GTFS origin — its first-stop departure, and the terminus arrival that bounds it.
 *
 *  For the Services board's own rows this comes free: useShapeTrips / useVehicleServices already return a
 *  Trip per trip, and a row reads `scheduled` straight off it. The tram's CURRENT run is the one
 *  case that can fall outside both lists — those key off the SELECTED trip, so selecting a later run
 *  drops the running one — and the row synthesised to replace it had no origin to state, so it stated
 *  the tram's next-stop prediction instead. Same service, two different times depending on which row
 *  you had open (see the current-run row in app/information/index.tsx).
 *
 *  Deliberately the same Trip the other two hooks return, so a row built from this and a row built
 *  from those state the same quantity rather than merely similar ones.
 *
 *  Not polled: a trip's scheduled origin is static for the service day. */
export function useTripOrigin(tripId: string | null | undefined) {
  const [data, setData] = React.useState<Trip | null>(null);
  const key = tripId ?? "";
  // The debug instant, when one is held: which trips run, and whether they are scheduled, is a
  // question about a service DAY, and these endpoints answer about today unless told otherwise.
  const at = useFrozenAt();

  React.useEffect(() => {
    let cancelled = false;
    // Everything inside the microtask, including the empty-key reset: a synchronous setState in an
    // effect is what the other hooks here avoid too.
    queueMicrotask(async () => {
      if (!key) {
        if (!cancelled) setData(null);
        return;
      }
      try {
        const origins = await getTrips({ tripIds: [key], at });
        if (!cancelled) setData(origins[0] ?? null);
      } catch {
        if (!cancelled) setData(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key, at]);

  return data;
}

/** The SELECTED stop's complete record — the fields /api/stops holds back from the list payload, which
 *  today means its direction_id. `stopId` null → no fetch.
 *
 *  Not polled: a stop's own attributes are static between ingests. */
export function useStopDetail(stopId: string | null | undefined) {
  const [data, setData] = React.useState<StopDetail | null>(null);
  const key = stopId ?? "";

  React.useEffect(() => {
    let cancelled = false;
    // Inside the microtask, including the empty-key reset — a synchronous setState in an effect is what
    // the other hooks here avoid too.
    queueMicrotask(async () => {
      if (!key) {
        if (!cancelled) setData(null);
        return;
      }
      try {
        const stop = await getStop(key);
        if (!cancelled) setData(stop);
      } catch {
        if (!cancelled) setData(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  return data;
}

// Fetch the live run's stopping pattern and keep estimates fresh while selected.
// Calls /api/ptv/run which resolves the GTFS→PTV bridge server-side.
export function useRunPattern(
  tripId: string | null | undefined,
  startDate: string | null | undefined,
  vehicleId: string | null | undefined,
  // Fallback bridge keys for live trips absent from the static feed (V/Line): the
  // route_id and run start time straight from the realtime feed.
  routeId?: string | null,
  startTime?: string | null,
) {
  const [pattern, setPattern] = React.useState<RunPattern | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    // No live run (e.g. a plain route selection) → drop any previous tram's
    // pattern so the timeline falls back to the route's stop list.
    if (!tripId || !startDate) {
      queueMicrotask(() => {
        setPattern(null);
        setLoading(false);
      });
      return;
    }
    // Capture narrowed strings before the async closure (TS can't narrow across async boundary).
    const tid = tripId;
    const date = startDate;
    let cancelled = false;
    const load = async (initial: boolean) => {
      // Only show the loading state on first fetch — background refreshes
      // update silently so the stop list stays mounted and scroll is preserved.
      if (initial) {
        setPattern(null);
        setLoading(true);
      }
      try {
        const q = new URLSearchParams({ trip_id: tid, date });
        if (routeId) q.set("route_id", routeId);
        if (startTime) q.set("start_time", startTime);
        const res = await fetch(`/api/ptv/run?${q}`);
        const data = await res.json();
        if (!cancelled) setPattern(data.pattern ?? null);
      } catch {
        if (!cancelled) setPattern(null);
      } finally {
        if (initial && !cancelled) setLoading(false);
      }
    };
    // queueMicrotask keeps the setState calls out of the synchronous effect body.
    queueMicrotask(() => load(true));
    const id = setInterval(() => load(false), 30_000); // refresh real-time estimates
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // vehicleId changes when a different tram is picked (same route/time reuse).
  }, [tripId, startDate, vehicleId, routeId, startTime]);

  return { pattern, loading };
}

// How soon to re-poll after a schedule-first (`pending`) response, to pick up the live board the server is
// building in the background — much sooner than the routine 20s refresh.
const PENDING_RETRY_MS = 2_000;

/** AN EMPTY FIRST ANSWER IS NOT AN ANSWER YET.
 *
 *  The board is built schedule-first: the server replies with whatever it holds and flags `pending`
 *  while it finishes. A cold stop can therefore answer with nothing in hand — and the board, seeing a
 *  settled-looking reply with no rows, said "No upcoming services" and then took it back a moment
 *  later when the real one arrived. Telling someone their stop is dead is worth one more beat before
 *  saying it.
 *
 *  So the FIRST empty reply re-asks once, and the spinner is held across it. One extra attempt, not a
 *  loop: if the second reply is empty too, the stop really has nothing and the board says so. A stop
 *  with genuinely no services costs PENDING_RETRY_MS more before it is told. */
const retriesEmptyFirstAnswer = (attempt: number, rows: number) =>
  attempt === 0 && rows === 0;

// Poll the next-departures board for a selected stop, refreshing estimates every
// 20s while the panel is open (matches the server-side PTV cache TTL).
export function useStopDepartures(stopId: string, stopNo?: number) {
  const [data, setData] = React.useState<StopDeparturesResponse | null>(null);
  const [loading, setLoading] = React.useState(false);
  // Frozen clock: the board is built against that instant and never changes, so neither the 20s poll nor
  // the schedule-first retry applies. See app/hooks/useClock.ts.
  const frozenAt = useFrozenAt();

  React.useEffect(() => {
    let cancelled = false;
    let pendingRetry: ReturnType<typeof setTimeout> | undefined;
    // SYNCHRONOUSLY, not inside the deferred load below: the first load is queued as a microtask, so
    // raising these there left one render where the stop had already changed but `loading` was still
    // the previous stop's `false` — long enough to paint the old board, or an empty one.
    // Deferring these to a microtask is exactly the bug this fixes, and the extra render the rule warns
    // about is the one that is wanted.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setData(null);
    setLoading(true);
    const load = async (attempt: number) => {
      try {
        const d = await getStopDepartures(stopId, frozenAt, stopNo);
        if (cancelled) return;
        setData(d);
        clearTimeout(pendingRetry);
        const rows = d?.departures?.length ?? 0;
        // Re-poll soon while the answer is provisional (schedule-first), and once more when the first
        // one came back empty — see retriesEmptyFirstAnswer.
        const reask = !!d?.pending || retriesEmptyFirstAnswer(attempt, rows);
        if (reask)
          pendingRetry = setTimeout(() => load(attempt + 1), PENDING_RETRY_MS);
        // Hold the spinner only while we are re-asking AND have nothing to show. Rows that have
        // arrived render straight away even when the board is still provisional.
        if (!(reask && rows === 0)) setLoading(false);
      } catch {
        if (!cancelled) {
          setData(null);
          setLoading(false);
        }
      }
    };
    queueMicrotask(() => load(0));
    if (frozenAt != null) return () => void (cancelled = true);
    // The 20s poll is never a first attempt: a later empty answer must not reopen the spinner over a
    // board the user is already reading.
    const id = setInterval(() => load(1), 20_000);
    return () => {
      cancelled = true;
      clearInterval(id);
      clearTimeout(pendingRetry);
    };
  }, [stopId, stopNo, frozenAt]);

  return { data, loading };
}

// Merged next-departures board across a rail station's platforms. Fetches all platform ids in one
// request (single effect — avoids calling useStopDepartures in a loop) and polls every 20s. Keyed
// on the joined ids so it refetches only when the station changes.
export function useStationDepartures(stopIds: string[]) {
  const key = stopIds.join(",");
  const frozenAt = useFrozenAt();
  const [data, setData] = React.useState<StationDeparturesResponse | null>(
    null,
  );
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    if (!key) return;
    let cancelled = false;
    let pendingRetry: ReturnType<typeof setTimeout> | undefined;
    // Synchronously, for the reason given in useStopDepartures above.
    // Deferring these to a microtask is exactly the bug this fixes, and the extra render the rule warns
    // about is the one that is wanted.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setData(null);
    setLoading(true);
    const load = async (attempt: number) => {
      try {
        const d = await getStationDepartures(key.split(","), frozenAt);
        if (cancelled) return;
        setData(d);
        clearTimeout(pendingRetry);
        const rows = d?.departures?.length ?? 0;
        const reask = !!d?.pending || retriesEmptyFirstAnswer(attempt, rows);
        if (reask)
          pendingRetry = setTimeout(() => load(attempt + 1), PENDING_RETRY_MS);
        if (!(reask && rows === 0)) setLoading(false);
      } catch {
        if (!cancelled) {
          setData(null);
          setLoading(false);
        }
      }
    };
    queueMicrotask(() => load(0));
    if (frozenAt != null) return () => void (cancelled = true);
    // See useStopDepartures: a poll is never a first attempt.
    const id = setInterval(() => load(1), 20_000);
    return () => {
      cancelled = true;
      clearInterval(id);
      clearTimeout(pendingRetry);
    };
  }, [key, frozenAt]);

  return { data, loading };
}

// Live per-stop delays (GTFS-R TripUpdates) for the selected trip, refreshed while
// open. These fill in estimated times where the PTV run pattern has none — most
// importantly trams, for which PTV exposes no real-time in the pattern endpoint.
type StopDelays = { delay: number | null; stopSequence: number }[];
const EMPTY_DELAYS: StopDelays = [];

export function useTripStopDelays(tripId: string | null | undefined) {
  // State is keyed by the trip it was fetched for. When tripId is null or has changed but the fetch
  // hasn't landed yet, render returns the (stable) empty value — so there's no synchronous reset
  // setState in the effect (which would cascade renders), and stale data never leaks across a change.
  const [state, setState] = React.useState<{ delays: StopDelays; key: string }>(
    { key: "", delays: EMPTY_DELAYS },
  );
  // Frozen clock: delays come from the archived feed for that instant, and never change — so the
  // 20s refresh below is skipped too. See app/hooks/useClock.ts.
  const frozenAt = useFrozenAt();
  React.useEffect(() => {
    if (!tripId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const d = await getTripStopDelays(tripId, frozenAt);
        if (!cancelled) setState({ key: tripId, delays: d });
      } catch {
        if (!cancelled) setState({ key: tripId, delays: EMPTY_DELAYS });
      }
    };
    load();
    if (frozenAt != null) return;
    const id = setInterval(load, 20_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [tripId, frozenAt]);
  return state.key === tripId ? state.delays : EMPTY_DELAYS;
}

// TramTracker per-stop predicted arrivals for a physical tram (its fleet number),
// keyed by GTFS stop_id, plus the running route-variant suffix. The default real-time
// source for trams — preferred over PTV and the GTFS-R delay overlay. Refreshed every
// 20s while a tram is selected.
type TramRun = {
  airConditioned: boolean | null;
  byStop: Map<string, string>;
  // The tram's headboard destination (null when the board lookup missed).
  destination: string | null;
  // Live service-alert flags for this run (disruption ranks higher than special event).
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  // Live per-vehicle low-floor / air-con (authoritative over the static fleet class); null when the stop
  // board didn't yield them → the panel falls back to fleet data. `raw` is the upstream JSON for debug.
  lowFloor: boolean | null;
  matchedShapeId: string | null;
  // The tram's scheduled variant matched from its live stops (for a trip absent from the static feed):
  // a representative trip + shape, so the panel/map can recover the route shape, timeline and variant.
  matchedTripId: string | null;
  /** Whether `stops` is TramTracker's WHOLE run or a sparse sample of it — see the timeline's trim, which
   *  may only reduce the pattern to these stops when they are the whole of it. False while the per-tram
   *  run endpoint is unavailable and the stops are board sightings. */
  planKnown: boolean;
  raw: { board: unknown; run: unknown } | null;
  routeNo: string;
  specialEventMessage: string | null;
  // The same predictions as an ORDERED list — byStop is a Map, which loses the run's sequence, and the
  // sequence is what lets the timeline place a stop TramTracker knows about but GTFS doesn't. Note these
  // are the stops AHEAD of the tram only (the endpoint is "next predicted"), so nothing here says
  // anything about the stops it has already passed.
  stops: { estimated: string; stopId: string }[];
  suffix: string;
  /** Null when TramTracker stated no direction — not the same as "down". See TramTrackerRun.up. */
  up: boolean | null;
};
const EMPTY_TT_STOPS: { estimated: string; stopId: string }[] = [];
const EMPTY_RUN: TramRun = {
  byStop: new Map<string, string>(),
  stops: EMPTY_TT_STOPS,
  suffix: "",
  routeNo: "",
  up: null,
  matchedTripId: null,
  matchedShapeId: null,
  planKnown: false,
  lowFloor: null,
  airConditioned: null,
  destination: null,
  hasDisruption: false,
  hasSpecialEvent: false,
  specialEventMessage: null,
  raw: null,
};

/**
 * One tram's own per-stop times, from the sweep.
 *
 * Read off the shared store rather than fetched here. `?detail=<fleetNumber>` is the whole point of the
 * call — the sweep holds several stops per tram and the endpoint strips them for every tram except the
 * one named (see app/api/tramtracker/live/route.ts) — and the panel already asks for exactly this tram's
 * detail through useLiveTrams, so a fetch of its own was the same URL on a second timer.
 *
 * THESE ARE BOARD SIGHTINGS, not a captured plan. The per-tram run endpoint lives on ws3, whose token
 * mint is answering 500; the sweep's stop boards go through the token-free .ashx handlers and carry the
 * same thing — "a real TramTracker prediction for this tram at that stop" (see currentRunSightings in
 * the sweep). `planKnown` is what says which of the two it is, and it governs whether the timeline may
 * trim the pattern down to these stops: a sparse sample must not be mistaken for the whole run.
 *
 * Every consumer already has a path for TramTracker not describing a tram — the per-tram endpoint has
 * never answered for a W8 or a City Circle tram — so an empty run stays a state the panel renders,
 * falling back to the trip's scheduled pattern with GTFS-R's delays over it.
 */
export function useTramTrackerRun(tramNo: string | null | undefined): TramRun {
  const tram = useLiveTrams(!!tramNo, tramNo ?? null).byFleet.get(tramNo ?? "");
  return React.useMemo(() => {
    // TramTracker can see no such tram right now. That is an ANSWER, not a failure: the panel renders
    // an empty run by falling back to the schedule.
    if (!tram) return EMPTY_RUN;
    const stops = tram.estimates ?? [];
    return {
      airConditioned: tram.airConditioned ?? null,
      byStop: new Map(stops.map((stop) => [stop.stopId, stop.estimated])),
      destination: tram.destination || null,
      hasDisruption: !!tram.hasDisruption,
      hasSpecialEvent: !!tram.hasSpecialEvent,
      lowFloor: tram.lowFloor ?? null,
      matchedShapeId: tram.shapeId ?? null,
      matchedTripId: tram.tripId ?? null,
      planKnown: !!tram.planKnown,
      raw: null,
      routeNo: tram.routeNo ?? "",
      specialEventMessage: tram.specialEventMessage ?? null,
      stops: stops.length ? stops : EMPTY_TT_STOPS,
      suffix: suffixOfHeadboard(tram.routeNo, tram.headBoardRouteNo),
      up: tram.up ?? null,
    };
  }, [tram]);
}

/** The variant letter the bare route number drops — "3" + "3a" → "a".
 *
 *  Only when the headboard genuinely extends the route number with letters. HeadBoardRouteNo is known
 *  to come back as junk (a flat "69" for route 6a), and a suffix is a label on screen: a wrong one is
 *  worse than none. */
function suffixOfHeadboard(
  routeNo: string | undefined,
  headboard: string | undefined,
): string {
  if (!routeNo || !headboard || !headboard.startsWith(routeNo)) return "";
  const rest = headboard.slice(routeNo.length);
  return /^[a-z]+$/i.test(rest) ? rest : "";
}

// The TramTracker StopNo(s) for a GTFS stop_id — resolved on demand for the debug panel.
const EMPTY_STOP_NOS: number[] = [];

export function useTramTrackerStopNos(stopId: string | null | undefined) {
  // Keyed by stop (see useTripStopDelays) — no synchronous reset in the effect.
  const [state, setState] = React.useState<{ key: string; nos: number[] }>({
    key: "",
    nos: EMPTY_STOP_NOS,
  });
  React.useEffect(() => {
    if (!stopId) return;
    let cancelled = false;
    getTramTrackerStopNos(stopId)
      .then((n) => !cancelled && setState({ key: stopId, nos: n }))
      .catch(
        () => !cancelled && setState({ key: stopId, nos: EMPTY_STOP_NOS }),
      );
    return () => {
      cancelled = true;
    };
  }, [stopId]);
  return state.key === stopId ? state.nos : EMPTY_STOP_NOS;
}

// TramTracker's detail for a stop it serves that has NO GTFS id — the overlay's case, keyed by its
// StopNo. Every other stop carries the same detail on its own record now (StopDetail.tramTracker, with
// the connections already resolved), fetched in one go with the rest of the stop.
export function useStopInfo(
  stopId: string | null | undefined,
  stopNo?: number,
): StopInfo | null {
  // Keyed by stop (see useTripStopDelays) — no synchronous reset in the effect; a missing/changed stop
  // renders null until the fetch lands, without leaking the previous stop's info.
  const [state, setState] = React.useState<{
    info: StopInfo | null;
    key: string;
  }>({ key: "", info: null });
  // One key for both ways of naming a stop, so a TramTracker-only selection caches and resets like any
  // other rather than sharing the previous stop's entry.
  const key = stopNo ? `no:${stopNo}` : (stopId ?? "");
  React.useEffect(() => {
    if (!key) return;
    let cancelled = false;
    getStopInfo(stopId ?? "", stopNo)
      .then((d) => !cancelled && setState({ key, info: d }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [key, stopId, stopNo]);
  return state.key === key ? state.info : null;
}
