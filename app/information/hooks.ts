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

// Upcoming scheduled trips on the selected shape(s), the "Services" list. Polled so departed trips fall
// off.
export function useShapeTrips(shapeIds: string | string[] | undefined) {
  const [data, setData] = React.useState<Trip[]>([]);
  const [loading, setLoading] = React.useState(false);
  // A comma-joined key is both a stable effect dep and the exact `shape_id` param the server splits apart.
  const key = Array.isArray(shapeIds) ? shapeIds.join(",") : (shapeIds ?? "");
  // Which trips run is a question about a service day; these endpoints answer about today unless given the
  // held debug instant.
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

// The selected vehicle's services: the trips in its current trip's GTFS block, else that trip alone (see
// getVehicleServices). Only metro trains carry a block. Polled like useShapeTrips.
export function useVehicleServices(tripId: string | null | undefined) {
  const [data, setData] = React.useState<Trip[]>([]);
  const [loading, setLoading] = React.useState(false);
  const key = tripId ?? "";
  // See useShapeTrips: the held debug instant picks the service day.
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

/** One trip's GTFS origin: its first-stop departure and terminus arrival.
 *
 *  The tram's current run can fall outside useShapeTrips / useVehicleServices (they key off the selected
 *  trip), so its synthesised row has no origin and used to state the next-stop prediction instead. This
 *  returns the same Trip those hooks do, so both rows state the same quantity. Not polled: static for the
 *  service day. */
export function useTripOrigin(tripId: string | null | undefined) {
  const [data, setData] = React.useState<Trip | null>(null);
  const key = tripId ?? "";
  // See useShapeTrips: the held debug instant picks the service day.
  const at = useFrozenAt();

  React.useEffect(() => {
    let cancelled = false;
    // The empty-key reset too: no synchronous setState in the effect.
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

/** The selected stop's full record: the fields /api/stops holds back from the list payload (today its
 *  direction_id). Not polled: static between ingests. */
export function useStopDetail(stopId: string | null | undefined) {
  const [data, setData] = React.useState<StopDetail | null>(null);
  const key = stopId ?? "";

  React.useEffect(() => {
    let cancelled = false;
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

// The live run's stopping pattern via /api/ptv/run (which resolves the GTFS→PTV bridge), polled while
// selected.
export function useRunPattern(
  tripId: string | null | undefined,
  startDate: string | null | undefined,
  vehicleId: string | null | undefined,
  // Fallback bridge keys for live trips absent from the static feed (V/Line), from the realtime feed.
  routeId?: string | null,
  startTime?: string | null,
) {
  const [pattern, setPattern] = React.useState<RunPattern | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    // No live run: drop the previous pattern so the timeline falls back to the route's stop list.
    if (!tripId || !startDate) {
      queueMicrotask(() => {
        setPattern(null);
        setLoading(false);
      });
      return;
    }
    const requestTripId = tripId;
    const date = startDate;
    let cancelled = false;
    const load = async (initial: boolean) => {
      // Loading state on the first fetch only, so refreshes keep the stop list mounted and its scroll.
      if (initial) {
        setPattern(null);
        setLoading(true);
      }
      try {
        const q = new URLSearchParams({ trip_id: requestTripId, date });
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

// Re-poll delay after a schedule-first (`pending`) reply, to pick up the live board the server is
// building.
const PENDING_RETRY_MS = 2_000;

/** A cold stop's schedule-first reply can be empty, and the board said "No upcoming services" only to take
 *  it back when the real reply arrived. So the first empty reply re-asks once with the spinner held; a
 *  second empty reply is believed. */
const retriesEmptyFirstAnswer = (attempt: number, rows: number) =>
  attempt === 0 && rows === 0;

// Polled every 20s, the server-side PTV cache TTL.
export function useStopDepartures(stopId: string, stopNo?: number) {
  const [data, setData] = React.useState<StopDeparturesResponse | null>(null);
  const [loading, setLoading] = React.useState(false);
  // Frozen clock: the board is built for that instant and never changes, so no poll or retry. See
  // app/hooks/useClock.ts.
  const frozenAt = useFrozenAt();

  React.useEffect(() => {
    let cancelled = false;
    let pendingRetry: ReturnType<typeof setTimeout> | undefined;
    // Synchronously, not in the deferred load: with the first load queued as a microtask, there was one
    // render where the stop had changed but `loading` was still the previous stop's false, painting the
    // old board. The extra render the rule warns about is the one wanted.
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
        const reask = !!d?.pending || retriesEmptyFirstAnswer(attempt, rows);
        if (reask)
          pendingRetry = setTimeout(() => load(attempt + 1), PENDING_RETRY_MS);
        // Hold the spinner only while re-asking with nothing to show; arrived rows render even if
        // provisional.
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
    // Never a first attempt: a later empty answer must not reopen the spinner over a board being read.
    const id = setInterval(() => load(1), 20_000);
    return () => {
      cancelled = true;
      clearInterval(id);
      clearTimeout(pendingRetry);
    };
  }, [stopId, stopNo, frozenAt]);

  return { data, loading };
}

// Merged board across a rail station's platforms: all ids in one request (hooks can't loop over
// useStopDepartures), polled every 20s.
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
    // Synchronously, for the reason given in useStopDepartures.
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

// Live per-stop delays (GTFS-R TripUpdates) for the selected trip. They fill estimates the PTV run pattern
// lacks, notably for trams, which PTV's pattern endpoint has no real-time for.
type StopDelays = { delay: number | null; stopSequence: number }[];
const EMPTY_DELAYS: StopDelays = [];

export function useTripStopDelays(tripId: string | null | undefined) {
  // Keyed by the trip fetched for: until the fetch for a new trip lands, render returns the stable empty
  // value, so no synchronous reset setState in the effect and no stale data across a change.
  const [state, setState] = React.useState<{ delays: StopDelays; key: string }>(
    { key: "", delays: EMPTY_DELAYS },
  );
  // Frozen clock: delays come from the archived feed for that instant, so no refresh. See
  // app/hooks/useClock.ts.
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

// TramTracker per-stop predicted arrivals for one tram (fleet number), keyed by GTFS stop_id. The default
// real-time source for trams, preferred over PTV and the GTFS-R delay overlay.
type TramRun = {
  airConditioned: boolean | null;
  byStop: Map<string, string>;
  // Null when the board lookup missed.
  destination: string | null;
  // Disruption ranks higher than special event.
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  // Live per-vehicle, authoritative over the static fleet class; null → the panel falls back to fleet
  // data.
  lowFloor: boolean | null;
  matchedShapeId: string | null;
  // The scheduled variant matched from its live stops (for a trip absent from the static feed), so the
  // panel and map can recover the shape, timeline and variant.
  matchedTripId: string | null;
  /** Whether `stops` is TramTracker's whole run or a sparse sample (board sightings). The timeline may
   *  trim the pattern to these stops only when they are the whole run. */
  planKnown: boolean;
  raw: { board: unknown; run: unknown } | null;
  routeNo: string;
  specialEventMessage: string | null;
  // byStop in run order, which lets the timeline place a stop TramTracker has but GTFS doesn't. Only the
  // stops ahead of the tram ("next predicted").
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
 * One tram's per-stop times, from the sweep, read off useLiveTrams' shared store: the panel already asks
 * for this tram's `?detail=` there, so a fetch here was the same URL on a second timer.
 *
 * These are board sightings, not a captured plan: the per-tram run endpoint is on ws3, whose token mint
 * answers 500. `planKnown` says which, so a sparse sample isn't mistaken for the whole run. An empty run
 * (no W8 or City Circle tram has ever answered) falls back to the scheduled pattern with GTFS-R delays.
 */
export function useTramTrackerRun(tramNo: string | null | undefined): TramRun {
  const tram = useLiveTrams(!!tramNo, tramNo ?? null).byFleet.get(tramNo ?? "");
  return React.useMemo(() => {
    // No such tram visible right now: an answer, not a failure.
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

/** The variant letter the bare route number drops: "3" + "3a" → "a". Letters only: HeadBoardRouteNo can be
 *  junk (a flat "69" for route 6a), and a wrong on-screen suffix is worse than none. */
function suffixOfHeadboard(
  routeNo: string | undefined,
  headboard: string | undefined,
): string {
  if (!routeNo || !headboard || !headboard.startsWith(routeNo)) return "";
  const rest = headboard.slice(routeNo.length);
  return /^[a-z]+$/i.test(rest) ? rest : "";
}

const EMPTY_STOP_NOS: number[] = [];

export function useTramTrackerStopNos(stopId: string | null | undefined) {
  // Keyed by stop (see useTripStopDelays): no synchronous reset in the effect.
  const [state, setState] = React.useState<{ key: string; nos: number[] }>({
    key: "",
    nos: EMPTY_STOP_NOS,
  });
  React.useEffect(() => {
    if (!stopId) return;
    let cancelled = false;
    getTramTrackerStopNos(stopId)
      .then((nos) => !cancelled && setState({ key: stopId, nos }))
      .catch(
        () => !cancelled && setState({ key: stopId, nos: EMPTY_STOP_NOS }),
      );
    return () => {
      cancelled = true;
    };
  }, [stopId]);
  return state.key === stopId ? state.nos : EMPTY_STOP_NOS;
}

// TramTracker's detail for a stop it serves with no GTFS id, keyed by StopNo. Every other stop carries it
// on its own record (StopDetail.tramTracker).
export function useStopInfo(
  stopId: string | null | undefined,
  stopNo?: number,
): StopInfo | null {
  // Keyed by stop (see useTripStopDelays): no synchronous reset, and no previous stop's info leaking.
  const [state, setState] = React.useState<{
    info: StopInfo | null;
    key: string;
  }>({ key: "", info: null });
  // One key for both ways of naming a stop, so a TramTracker-only selection doesn't share the previous
  // entry.
  const key = stopNo ? `no:${stopNo}` : (stopId ?? "");
  React.useEffect(() => {
    if (!key) return;
    let cancelled = false;
    getStopInfo(stopId ?? "", stopNo)
      .then((info) => !cancelled && setState({ key, info }))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [key, stopId, stopNo]);
  return state.key === key ? state.info : null;
}
