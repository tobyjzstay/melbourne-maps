import {
  StationDeparturesResponse,
  StopDeparturesResponse,
} from "@/types/departures";
import { RunPattern } from "@/types/runpattern";
import { StopInfo } from "@/types/tramtracker";
import React from "react";
import {
  getShapeTrips,
  getStationDepartures,
  getStopDepartures,
  getStopInfo,
  getTramTrackerRun,
  getTramTrackerStopNos,
  getTripStopDelays,
  ShapeTrip,
} from "../util";

// Upcoming scheduled trips running the selected shape (variant) — the "Services" list. Refreshed
// periodically so departed trips fall off. `shapeId` undefined → no fetch (empty).
export function useShapeTrips(shapeIds: string | string[] | undefined) {
  const [data, setData] = React.useState<ShapeTrip[]>([]);
  const [loading, setLoading] = React.useState(false);
  // A merged variant passes several shapes; a comma-joined key is both a stable effect dep and the
  // exact `shape_id` param the server splits back apart.
  const key = Array.isArray(shapeIds) ? shapeIds.join(",") : (shapeIds ?? "");

  React.useEffect(() => {
    let cancelled = false;
    const load = async (initial: boolean) => {
      if (!key) {
        if (!cancelled) setData([]);
        return;
      }
      if (initial) setLoading(true);
      try {
        const d = await getShapeTrips(key);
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
  }, [key]);

  return { data, loading };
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

// Poll the next-departures board for a selected stop, refreshing estimates every
// 20s while the panel is open (matches the server-side PTV cache TTL).
export function useStopDepartures(stopId: string) {
  const [data, setData] = React.useState<StopDeparturesResponse | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    const load = async (initial: boolean) => {
      if (initial) {
        setData(null);
        setLoading(true);
      }
      try {
        const d = await getStopDepartures(stopId);
        if (!cancelled) setData(d);
      } catch {
        if (!cancelled) setData(null);
      } finally {
        if (initial && !cancelled) setLoading(false);
      }
    };
    queueMicrotask(() => load(true));
    const id = setInterval(() => load(false), 20_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [stopId]);

  return { data, loading };
}

// Merged next-departures board across a rail station's platforms. Fetches all platform ids in one
// request (single effect — avoids calling useStopDepartures in a loop) and polls every 20s. Keyed
// on the joined ids so it refetches only when the station changes.
export function useStationDepartures(stopIds: string[]) {
  const key = stopIds.join(",");
  const [data, setData] = React.useState<StationDeparturesResponse | null>(
    null,
  );
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const load = async (initial: boolean) => {
      if (initial) {
        setData(null);
        setLoading(true);
      }
      try {
        const d = await getStationDepartures(key.split(","));
        if (!cancelled) setData(d);
      } catch {
        if (!cancelled) setData(null);
      } finally {
        if (initial && !cancelled) setLoading(false);
      }
    };
    queueMicrotask(() => load(true));
    const id = setInterval(() => load(false), 20_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [key]);

  return { data, loading };
}

// Live per-stop delays (GTFS-R TripUpdates) for the selected trip, refreshed while
// open. These fill in estimated times where the PTV run pattern has none — most
// importantly trams, for which PTV exposes no real-time in the pattern endpoint.
export function useTripStopDelays(tripId: string | null | undefined) {
  const [delays, setDelays] = React.useState<
    { stopSequence: number; delay: number | null }[]
  >([]);
  React.useEffect(() => {
    if (!tripId) {
      setDelays([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const d = await getTripStopDelays(tripId);
        if (!cancelled) setDelays(d);
      } catch {
        if (!cancelled) setDelays([]);
      }
    };
    load();
    const id = setInterval(load, 20_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [tripId]);
  return delays;
}

// TramTracker per-stop predicted arrivals for a physical tram (its fleet number),
// keyed by GTFS stop_id, plus the running route-variant suffix. The default real-time
// source for trams — preferred over PTV and the GTFS-R delay overlay. Refreshed every
// 20s while a tram is selected.
export function useTramTrackerRun(tramNo: string | null | undefined) {
  const [run, setRun] = React.useState<{
    byStop: Map<string, string>;
    suffix: string;
    routeNo: string;
    up: boolean;
  }>(() => ({
    byStop: new Map<string, string>(),
    suffix: "",
    routeNo: "",
    up: false,
  }));
  React.useEffect(() => {
    if (!tramNo) {
      setRun({ byStop: new Map(), suffix: "", routeNo: "", up: false });
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const { stops, suffix, routeNo, up } = await getTramTrackerRun(tramNo);
        if (!cancelled)
          setRun({
            byStop: new Map(stops.map((s) => [s.stopId, s.estimated])),
            suffix,
            routeNo,
            up,
          });
      } catch {
        if (!cancelled)
          setRun({ byStop: new Map(), suffix: "", routeNo: "", up: false });
      }
    };
    load();
    const id = setInterval(load, 20_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [tramNo]);
  return run;
}

// The TramTracker StopNo(s) for a GTFS stop_id — resolved on demand for the debug panel.
export function useTramTrackerStopNos(stopId: string | null | undefined) {
  const [stopNos, setStopNos] = React.useState<number[]>([]);
  React.useEffect(() => {
    if (!stopId) {
      setStopNos([]);
      return;
    }
    let cancelled = false;
    getTramTrackerStopNos(stopId)
      .then((n) => !cancelled && setStopNos(n))
      .catch(() => !cancelled && setStopNos([]));
    return () => {
      cancelled = true;
    };
  }, [stopId]);
  return stopNos;
}

// The full TramTracker detail for a selected stop (accessibility, fare zone, shelter,
// connecting services, …). null while loading / when unmapped.
export function useStopInfo(
  stopId: string | null | undefined,
): StopInfo | null {
  const [info, setInfo] = React.useState<StopInfo | null>(null);
  React.useEffect(() => {
    if (!stopId) {
      setInfo(null);
      return;
    }
    let cancelled = false;
    getStopInfo(stopId)
      .then((d) => !cancelled && setInfo(d))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [stopId]);
  return info;
}
