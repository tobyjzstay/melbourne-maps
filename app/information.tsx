import { StopDeparture, StopDeparturesResponse } from "@/types/departures";
import { Direction, Route, RouteType, Stop, StopTime, Trip } from "@/types/gtfs";
import { RunPattern } from "@/types/runpattern";
import {
  Accessibility,
  Bug,
  Calendar1,
  CalendarArrowUp,
  CalendarRange,
  Clock1,
  Focus,
  Hash,
  IdCard,
  Loader2,
  Repeat,
  Shapes,
  Signpost,
  ThermometerSnowflake,
  TrainFront,
  TramFront,
  Umbrella,
} from "lucide-react";
import React from "react";
import { Panel } from "./components/Panel";
import { useIsOverflowing } from "./components/util";
import { COLORS, FIT_PADDING, MAP } from "./constants";
import { getFleet } from "./lib/fleet";
import { VariantKind, variantSuffix } from "./lib/variants";
import { MapContext, Selected, SelectedContext } from "./maps";
import { Icon } from "./route-icon";
import {
  getStopDepartures,
  getStopInfo,
  getStopTimesForTrip,
  getTramTrackerRun,
  getTramTrackerStopNos,
  getTripStopDelays,
  num,
  shapeBounds,
  type StopInfo,
} from "./util";
import { gtfsLocalToUtcIso } from "./util/gtfs";

const PASSED_STOP_COLOR = COLORS.ptvMidGrey;

type LatLng = { lat: number; lng: number };

// One row of the timeline. Times are optional: a live run carries scheduled/
// estimated departures, a plain route selection has none (just the stops).
// `position` is the resolved GTFS lat/lon to centre the map on when clicked.
type TimelineStop = {
  key: string;
  name: string;
  scheduled: string | null;
  /** Primary estimate (TramTracker preferred, else PTV) — drives progress tracking. */
  estimated: string | null;
  /** TramTracker estimate for this stop, if any. */
  estimatedTt: string | null;
  /** PTV estimate (run pattern or GTFS-R delay) for this stop, if any. */
  estimatedPtv: string | null;
  /** UTC ISO used for progress tracking (past/current/next highlight).
   *  From PTV scheduled_departure_utc when available, otherwise derived from
   *  the GTFS local "HH:MM:SS" time + service date via gtfsLocalToUtcIso. */
  utcAnchor: string | null;
  position: LatLng | null;
};

const stopPosition = (stop: Stop | undefined): LatLng | null =>
  stop && stop.stop_lat != null && stop.stop_lon != null ? { lat: stop.stop_lat, lng: stop.stop_lon } : null;

const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: false });

// Renders a schedule + its live estimate for one row. A single estimate is shown —
// TramTracker when available, otherwise PTV — with no visual distinction between the
// two sources (the title says which). The scheduled time is struck through beside it
// whenever its displayed HH:MM differs from the estimate's; when there's no estimate at
// all, the plain scheduled time is shown.
function EstimateTimes({
  scheduled,
  estimatedTt,
  estimatedPtv,
}: {
  scheduled: string | null;
  estimatedTt: string | null | undefined;
  estimatedPtv: string | null | undefined;
}) {
  const estimated = estimatedTt ?? estimatedPtv ?? null; // TramTracker preferred, else PTV
  if (!scheduled && !estimated) return null;
  // Strike the scheduled time only when the *displayed* value differs from the estimate.
  // Compare the formatted HH:MM (what's shown) — not rounded minutes — otherwise seconds
  // rounding could strike a time identical to the estimate (e.g. struck 22:13 · 22:13).
  const isDelayed = estimated != null && scheduled != null && hhmm(estimated) !== hhmm(scheduled);
  return (
    <span className="flex shrink-0 items-center gap-1 text-right text-[11px] leading-none tabular-nums">
      {isDelayed && scheduled != null && <span className="text-zinc-500 line-through">{hhmm(scheduled)}</span>}
      <span
        className={estimated ? "text-emerald-300" : "text-zinc-300"}
        title={estimated ? (estimatedTt ? "tramTRACKER" : "PTV") : undefined}
      >
        {hhmm(estimated ?? scheduled!)}
      </span>
    </span>
  );
}

// Fetch the live run's stopping pattern and keep estimates fresh while selected.
// Calls /api/ptv/run which resolves the GTFS→PTV bridge server-side.
function useRunPattern(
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
function useStopDepartures(stopId: string) {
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

// Live per-stop delays (GTFS-R TripUpdates) for the selected trip, refreshed while
// open. These fill in estimated times where the PTV run pattern has none — most
// importantly trams, for which PTV exposes no real-time in the pattern endpoint.
function useTripStopDelays(tripId: string | null | undefined) {
  const [delays, setDelays] = React.useState<{ stopSequence: number; delay: number | null }[]>([]);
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
function useTramTrackerRun(tramNo: string | null | undefined) {
  const [run, setRun] = React.useState<{ byStop: Map<string, string>; suffix: string }>(() => ({
    byStop: new Map(),
    suffix: "",
  }));
  React.useEffect(() => {
    if (!tramNo) {
      setRun({ byStop: new Map(), suffix: "" });
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const { stops, suffix } = await getTramTrackerRun(tramNo);
        if (!cancelled) setRun({ byStop: new Map(stops.map((s) => [s.stopId, s.estimated])), suffix });
      } catch {
        if (!cancelled) setRun({ byStop: new Map(), suffix: "" });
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
function useTramTrackerStopNos(stopId: string | null | undefined) {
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
function useStopInfo(stopId: string | null | undefined): StopInfo | null {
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

// Connecting services at a stop, from TramTracker's stop info: connecting tram/bus route
// numbers resolve to their GTFS route for a route badge; connecting trains arrive as GTFS
// train route_ids (resolved server-side via TRAIN_STATION_ROUTES) rendered as line badges.
function Connections({ info, routeMap }: { info: StopInfo | null; routeMap: Map<string, Route> | null | undefined }) {
  // (route_type, short_name) → Route, so a connecting route number resolves to its real
  // route for the icon (colour + code). Built once per routeMap.
  const byCode = React.useMemo(() => {
    const m = new Map<string, Route>();
    if (routeMap) for (const r of routeMap.values()) m.set(`${r.route_type}:${r.route_short_name}`, r);
    return m;
  }, [routeMap]);
  if (!info) return null;

  const trainRoutes = info.trains.map((id) => routeMap?.get(id)).filter((r): r is Route => !!r);
  if (info.trams.length === 0 && info.buses.length === 0 && trainRoutes.length === 0) return null;

  // A connecting route number renders as its real route icon; numbers with no GTFS
  // route (e.g. some shuttle buses) fall back to a mode-coloured badge of the same size.
  const routeChip = (type: RouteType, num: string, fallbackColor: string) => {
    const route = byCode.get(`${type}:${num}`);
    return route ? (
      <Icon key={`${type}-${route.route_id}`} route={route} size="sm" />
    ) : (
      <ConnBadge key={`${type}-${num}`} color={fallbackColor} label={num} />
    );
  };

  return (
    <div>
      <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Connections</div>
      <div className="flex flex-wrap items-center gap-1">
        {info.trams.map((n) => routeChip(RouteType.Tram, n, COLORS.mode.tram))}
        {info.buses.map((n) => routeChip(RouteType.Bus, n, COLORS.mode.bus))}
        {trainRoutes.map((r) => (
          <Icon key={`train-${r.route_id}`} route={r} size="sm" />
        ))}
      </div>
    </div>
  );
}

// A mode-coloured route number badge, sized to match the "sm" route Icon — used for a
// connecting route that has no matching GTFS route to render a real icon from.
function ConnBadge({ color, label }: { color: string; label: string }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center font-normal text-white"
      style={{
        backgroundColor: color,
        height: 19 * 0.8,
        minWidth: 35 * 0.8,
        fontSize: 11 * 0.8,
        fontFamily: "var(--font-network-sans)",
      }}
    >
      {label}
    </span>
  );
}

// TramTracker-style board for a bare stop selection: the next services, each with
// a route badge, destination and a live-updating countdown. Estimated times (when
// PTV matched the trip) show in green with the scheduled time struck through if the
// service is running late; otherwise the plain scheduled countdown is shown.
const DeparturesBoard = React.memo(function DeparturesBoard({
  stopId,
  routeMap,
  variantKinds,
  onSelectDeparture,
}: {
  stopId: string;
  routeMap: Map<string, Route> | null | undefined;
  // shape_id → variant role, so each departure's icon shows its route variant
  // (e.g. tram "a"/"d" suffix) rather than the bare route.
  variantKinds: Map<string, VariantKind> | null | undefined;
  onSelectDeparture: (departure: StopDeparture) => void;
}) {
  const { data, loading } = useStopDepartures(stopId);
  const departures = data?.departures ?? [];

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-[11px] uppercase tracking-wide text-ptv-light-warm-grey">
        <span>Departures</span>
        {data?.live && (
          <span
            className="flex items-center gap-1 text-emerald-300"
            title={`Real-time estimates via ${data.source === "tramtracker" ? "TramTracker" : "PTV"}`}
          >
            <span className="size-1.5 animate-pulse rounded-full bg-emerald-300" />
            {data.source === "tramtracker" ? "TramTracker" : "Live"}
          </span>
        )}
      </div>
      {loading ? (
        <div className="flex h-20 items-center justify-center">
          <Loader2 className="animate-spin text-ptv-light-warm-grey" />
        </div>
      ) : departures.length === 0 ? (
        <div className="flex h-20 items-center justify-center text-xs text-zinc-500">No upcoming services</div>
      ) : (
        // -mx-2: bleed the list past the container p-2 so rows fill full-width
        <ol className="-mx-2 pr-1">
          {departures.map((d, i) => {
            const route = routeMap?.get(d.routeId);
            // Variant suffix (e.g. tram "a"/"d"): use the source's explicit suffix
            // (TramTracker RouteNo) when present, else derive it from the trip's shape.
            const suffix = route
              ? (d.suffix ?? variantSuffix(d.shapeId ? variantKinds?.get(d.shapeId) : undefined, route.route_type))
              : "";
            const select = () => onSelectDeparture(d);
            return (
              <li
                key={`${d.tripId}-${i}`}
                // px-2 re-insets the content to line up with the padded header; the fill
                // spans full-width because the <ol> above is bled past the container p-2.
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-hover focus:bg-focus"
                role="button"
                tabIndex={0}
                onClick={select}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    select();
                  }
                }}
              >
                {route && <Icon route={route} suffix={suffix} />}
                <span className="min-w-0 flex-1 truncate text-xs text-zinc-200">{d.destination || d.routeNumber}</span>
                {d.estimatedTt != null && (
                  <TramFront className="size-3.5 shrink-0 text-emerald-300" aria-label="Live via TramTracker" />
                )}
                <EstimateTimes scheduled={d.scheduled} estimatedTt={d.estimatedTt} estimatedPtv={d.estimatedPtv} />
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
});

function StopRow({
  stop,
  color,
  passed,
  current,
  first,
  last,
  onSelect: onClick,
  rowRef,
}: {
  stop: TimelineStop;
  color: string;
  passed: boolean;
  current: boolean;
  first: boolean;
  last: boolean;
  onSelect: () => void;
  rowRef?: React.Ref<HTMLLIElement>;
}) {
  // The segment above the dot is travelled once the tram is at/past this stop;
  // the segment below is travelled only once this stop itself is behind it.
  const lineColor = passed ? PASSED_STOP_COLOR : color;

  return (
    <li
      // px-2 keeps the dot column + content aligned with the header; the row fill spans
      // full-width because the <ol> above is bled past the container p-2 (-mx-2 there).
      className="flex cursor-pointer items-stretch gap-2 rounded px-2 hover:bg-hover focus:bg-focus"
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onClick();
        }
      }}
      onClick={onClick}
      ref={rowRef}
      role="button"
      tabIndex={0}
    >
      <div className="relative flex flex-none justify-center">
        {!first && (
          <span
            className="absolute left-1/2 top-0 h-3 w-1 -translate-x-1/2"
            style={{ backgroundColor: current ? PASSED_STOP_COLOR : lineColor }}
          />
        )}
        {!last && (
          <span
            className="absolute bottom-0 left-1/2 top-3 w-1 -translate-x-1/2"
            style={{ backgroundColor: lineColor }}
          />
        )}
        <span
          style={{ borderColor: lineColor, backgroundColor: COLORS.white }}
          className="relative mt-1.5 h-3 w-3 rounded-full border-2"
        />
      </div>
      <div className="flex min-w-0 flex-1 items-baseline justify-between gap-2 py-1">
        <span
          className={`truncate text-xs ${
            current ? "font-semibold text-emerald-300" : passed ? "text-zinc-500" : "text-zinc-200"
          }`}
        >
          {stop.name}
        </span>
        <EstimateTimes scheduled={stop.scheduled} estimatedTt={stop.estimatedTt} estimatedPtv={stop.estimatedPtv} />
      </div>
    </li>
  );
}

const StopTimeline = React.memo(function StopTimeline({
  stops,
  hasTimes,
  loading,
  focusKey,
  color,
  onFocus,
}: {
  stops: TimelineStop[];
  hasTimes: boolean; // true for a live run (times + progress), false for a route
  loading: boolean;
  focusKey: string; // changes when the selection changes → re-scroll to current
  color: string;
  onFocus: (position: LatLng) => void;
}) {
  const listRef = React.useRef<HTMLOListElement | null>(null);
  const currentRef = React.useRef<HTMLLIElement | null>(null);

  // "now" lives in state (ticked by an interval) so render stays pure — the
  // current stop advances as time passes without calling Date.now() in render.
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  // Stop closest to the current time = where the tram is right now.
  // Uses minimum |time - now| so: past-all → last stop, future-all → first
  // stop, in-between → whichever end of the current segment is nearer.
  const currentIndex = React.useMemo(() => {
    if (!hasTimes || stops.length === 0) return -1;
    let best = -1;
    let bestDiff = Infinity;
    for (let i = 0; i < stops.length; i++) {
      const t = stops[i].estimated ?? stops[i].utcAnchor;
      if (!t) continue;
      const diff = Math.abs(new Date(t).getTime() - now);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = i;
      }
    }
    return best;
  }, [stops, hasTimes, now]);

  // Scroll the current stop into view synchronously on the first render after
  // data lands for this focusKey, before the browser paints (no visible jump).
  // Runs unconditionally (Rules of Hooks); the guard inside handles skipping.
  const lastScrolledKey = React.useRef<string | null>(null);
  const lastScrolledList = React.useRef<HTMLOListElement | null>(null);
  // No dependency array — runs after every render. Guards handle the logic:
  // 1. skip until there is a valid current stop
  // 2. skip if both focusKey AND the <ol> element are unchanged — this
  //    deliberately re-scrolls when the <ol> is a new DOM node (StrictMode
  //    double-invoke, or re-mount after a deselect) even if focusKey is the
  //    same, because the new element starts at scrollTop = 0.
  // 3. skip (without committing) while the refs aren't in the DOM yet so the
  //    next render automatically retries.
  React.useLayoutEffect(() => {
    if (currentIndex < 0) return;
    const list = listRef.current;
    const el = currentRef.current;
    if (!list || !el) return;
    if (focusKey === lastScrolledKey.current && list === lastScrolledList.current) return;
    lastScrolledKey.current = focusKey;
    lastScrolledList.current = list;
    el.scrollIntoView({ block: "center" });
  });

  return (
    <div>
      {loading ? (
        <div className="flex h-20 items-center justify-center">
          <Loader2 className="animate-spin text-ptv-light-warm-grey" />
        </div>
      ) : (
        <ol ref={listRef} className="relative -mx-2 pr-1">
          {stops.map((s, i) => (
            <StopRow
              key={s.key}
              stop={s}
              color={color}
              passed={hasTimes && (currentIndex === -1 || i < currentIndex)}
              current={hasTimes && i === currentIndex}
              first={i === 0}
              last={i === stops.length - 1}
              onSelect={() => s.position && onFocus(s.position)}
              rowRef={hasTimes && i === currentIndex ? currentRef : undefined}
            />
          ))}
        </ol>
      )}
    </div>
  );
});

export function Information({ selected }: { selected: Selected }) {
  const { map, routeMap, stopMap, shapesMap, shapeMetaMap, tripShapeMap, variantKinds, vehicleMap, debugMode } =
    React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);
  const { stop, trip, vehicle } = selected;

  const { stop_id: _stopId } = stop || {};
  const { shape_id: _shapeId, trip_id: _tripId } = trip || {};
  const { position, timestamp, trip: _vehicleTrip, vehicle: _vehicle } = vehicle || {};
  const { startDate, startTime } = _vehicleTrip || {};
  const startDateTime = startDate && startTime ? parseDateTime(startDate, startTime) : null;

  const stopId = _stopId;
  const tripId = _tripId || _vehicleTrip?.tripId;
  const vehicleId = _vehicle?.id;

  const shapeId = _shapeId || (tripId ? tripShapeMap?.get(tripId) : undefined);
  const vehicleMeta = shapeId ? shapeMetaMap?.get(shapeId) : undefined;

  const routeId = trip?.route_id ?? vehicleMeta?.route_id ?? _vehicleTrip?.routeId;
  const route = routeId ? routeMap?.get(routeId) : null;
  const { route_color: _route_color, route_long_name, route_type } = route || {};
  const routeColor = _route_color ? `#${_route_color}` : COLORS.unknownRoute;

  // Live vehicles indexed by the trip they're running, so a departures-board row
  // can jump to the vehicle serving that trip (like clicking a stop on a run).
  const vehicleByTrip = React.useMemo(() => {
    const m = new Map<string, NonNullable<Selected["vehicle"]>>();
    vehicleMap?.forEach((v) => {
      const tid = v.trip?.tripId;
      if (tid) m.set(tid, v);
    });
    return m;
  }, [vehicleMap]);

  // Click a departure: if a live vehicle is running it, jump to that vehicle;
  // otherwise select the trip so its stopping pattern (static schedule) shows.
  const onSelectDeparture = React.useCallback(
    (d: StopDeparture) => {
      // TramTracker rows carry the physical tram number (vehicleMap is keyed by
      // vehicle id) — jump straight to that live tram when it's on the map.
      if (d.vehicleNo != null) {
        const byNo = vehicleMap?.get(String(d.vehicleNo));
        if (byNo) {
          setSelected({ vehicle: byNo });
          return;
        }
      }
      const v = vehicleByTrip.get(d.tripId);
      if (v) {
        setSelected({ vehicle: v });
        return;
      }
      // No live vehicle and no GTFS trip (a TramTracker row for an untracked tram) —
      // nothing to open.
      if (!d.tripId) return;
      const selectedTrip: Trip = {
        trip_id: d.tripId,
        route_id: d.routeId as Trip["route_id"],
        shape_id: tripShapeMap?.get(d.tripId),
        trip_headsign: d.destination,
        direction_id: (d.directionId ?? undefined) as Direction | undefined,
        service_id: "",
      };
      setSelected({ trip: selectedTrip });
    },
    [vehicleByTrip, vehicleMap, setSelected, tripShapeMap],
  );

  // When a vehicle is selected (no trip object), resolve direction/shape/headsign
  // from the vehicle's trip_id via tripShapeMap → shapeMetaMap.

  // Resolve the real GTFS route_id via the trip's shape. The feed's trip.routeId
  // is only a real route_id for trams/trains; buses send the (ambiguous) route
  // number, so only trust it when it is itself a known route_id.

  // route_id → a representative static trip (the most-served "main" pattern). V/Line
  // (regional) live trip_ids reference a service period absent from the static feed,
  // so getStopTimesForTrip on the live id returns nothing; fall back to this so the
  // stop timeline still populates from the route's stopping pattern.
  const routeRepTrip = React.useMemo(() => {
    const best = new Map<string, { trip: string; score: number }>();
    if (shapeMetaMap)
      for (const m of shapeMetaMap.values()) {
        if (!m.route_id || !m.trip_id) continue;
        const score = (m.kind === "main" ? 1e6 : 0) + (m.trips ?? 0);
        const cur = best.get(m.route_id);
        if (!cur || score > cur.score) best.set(m.route_id, { trip: m.trip_id, score });
      }
    const out = new Map<string, string>();
    for (const [rid, v] of best) out.set(rid, v.trip);
    return out;
  }, [shapeMetaMap]);

  // The trip whose static stop_times drive the timeline: an explicit selection, the
  // live trip when it resolves (metro/tram), else the route's representative trip.
  const gtfsTripId = tripId ?? (routeId ? routeRepTrip.get(routeId) : undefined);

  const direction_id = trip?.direction_id ?? (vehicleMeta?.direction as Direction);
  // Variant rollups (shared by every shape of the pattern): trip count + the days
  // it runs. Resolved from the selected shape's meta for both trip and vehicle
  // selections.
  const selectedMeta = shapeId ? shapeMetaMap?.get(shapeId) : undefined;
  const variantTrips = !vehicle && selectedMeta?.trips;
  const variantDays = formatDays(selectedMeta?.days ?? 0);

  const {
    accessible: _accessible,
    airConditioned,
    image,
    label: _label,
    name,
    ids: _ids,
  } = (vehicleId && getFleet(route_type, vehicleId)) || {};
  const label = _label || vehicle?.vehicle?.label || "";
  const labelName = name && label ? `${name} (${label})` : label;
  const ids = _ids?.map((id) => id.id).join(", ") || vehicle?.vehicle?.id;
  const units = _ids?.map((id) => id.unit).join(", ");

  // Live run pattern (needs trip_id + service date). Resolved before the header so a
  // V/Line run's destination can supply the headsign when the live trip isn't static.
  const { pattern, loading: patternLoading } = useRunPattern(tripId, startDate, vehicleId || null, routeId, startTime);

  // Live per-stop delays for the selected vehicle's trip — fills estimated times the
  // PTV run pattern lacks (trams have none). Only meaningful for a live vehicle.
  const tripStopDelays = useTripStopDelays(vehicle ? tripId : null);

  // TramTracker predictions for a selected tram (by fleet number = vehicle id) —
  // the preferred tram real-time source, keyed by GTFS stop_id. Also carries the
  // running route-variant suffix (e.g. "a" for a short-working "3a" run).
  const isTram = route?.route_type === RouteType.Tram;
  const { byStop: tramTrackerByStop, suffix: tramTrackerSuffix } = useTramTrackerRun(
    isTram && vehicle ? vehicleId : null,
  );

  // TramTracker StopNo for the selected stop — debug-only.
  const tramTrackerStopNos = useTramTrackerStopNos(stopId);

  // Header: destination (headsign) + route name. Regional live trips carry no static
  // headsign, so fall back to the resolved PTV run's destination.
  const trip_headsign =
    trip?.trip_headsign ?? vehicleMeta?.headsign ?? pattern?.destination?.replace(/\s+Railway Station$/i, "");
  const isStopOnly = !!stop && !trip && !vehicle;
  // TramTracker detail for a bare stop selection — its attribute chips render in the
  // metadata row below, and its connections feed the Connections block.
  const stopInfo = useStopInfo(stopId);
  const {
    buses,
    cityDirection,
    cityStop,
    easyAccess,
    flagStopNo,
    freeZone,
    name: _name,
    platformStop,
    shelter,
    stopLength,
    trains,
    trams,
    ytShelter,
    zones,
  } = stopInfo || {};

  const accessible = _accessible ?? easyAccess ?? false;
  const direction = direction_id != null ? directionLabels[direction_id] : null;

  const headerTitle = trip_headsign || (_name ?? stop?.stop_name);
  const headerSubtitle = route_long_name ?? cityDirection;
  // Route-variant suffix, in priority order: the running TramTracker variant (from
  // the tram's headboard route number), then the shape-derived variant check.
  const iconSuffix =
    tramTrackerSuffix ||
    (shapeId ? variantSuffix(variantKinds.get(shapeId), route ? route.route_type : RouteType.Bus) : "");

  const latLng = React.useMemo(() => {
    if (!stop && !position) return null;

    return {
      lat: stop?.stop_lat ?? position?.latitude ?? 0,
      lng: stop?.stop_lon ?? position?.longitude ?? 0,
    };
  }, [stop, position]);

  const { ref, overflowing, animationKey } = useIsOverflowing<HTMLSpanElement>([vehicleId]);
  // Its own overflow state (reset when the headsign changes) so the destination
  // marquee-scrolls independently of the route long name below it.
  const {
    ref: headsignRef,
    overflowing: headsignOverflowing,
    animationKey: headsignKey,
  } = useIsOverflowing<HTMLSpanElement>([headerTitle]);

  const focusPosition = React.useCallback(() => {
    if (!map || !latLng) return;
    const minZoom = stop ? MAP.zoom.stop : MAP.zoom.vehicle;
    // flyTo animates pan + zoom together, so it eases in smoothly even from a far
    // zoom (setZoom + panTo snapped the zoom first, then panned in a quick jump).
    map.flyTo({ center: [latLng.lng, latLng.lat], zoom: Math.max(map.getZoom() ?? 0, minZoom) });
  }, [map, latLng, stop]);

  // Fit the whole route shape into view — same result as clicking its line on the map.
  const shapeGeom = shapeId ? shapesMap?.get(shapeId) : undefined;
  const focusShape = React.useCallback(() => {
    if (!map || !shapeGeom) return;
    const bounds = shapeBounds(shapeGeom);
    if (bounds) map.fitBounds(bounds, { padding: FIT_PADDING });
  }, [map, shapeGeom]);

  const onFocusStop = React.useCallback(
    ({ lat, lng }: LatLng) => {
      if (!map) return;
      map.flyTo({ center: [lng, lat], zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.stop) });
    },
    [map],
  );

  // Fetch GTFS scheduled stops for the selected trip on demand.
  const [gtfsData, setGtfsData] = React.useState<StopTime[] | null>(null);
  const [gtfsLoading, setGtfsLoading] = React.useState(false);
  React.useEffect(() => {
    if (!gtfsTripId) {
      setGtfsData(null);
      return;
    }
    let cancelled = false;
    setGtfsLoading(true);
    getStopTimesForTrip(gtfsTripId)
      .then((d) => {
        if (!cancelled) {
          setGtfsData(d);
          setGtfsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGtfsData(null);
          setGtfsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [gtfsTripId]);

  // PTV stops sorted by departure sequence, used for the estimated-time overlay.
  const ptvSorted = React.useMemo(() => [...(pattern?.stops ?? [])].sort((a, b) => a.sequence - b.sequence), [pattern]);

  // Service date for GTFS→UTC time anchor conversion. Only live vehicles supply
  // startDate (from GTFS-RT); variant/filter selections have no date and must
  // not get past/current/next highlighting, so we don't fall back to today.
  const serviceDate = startDate ?? null;

  // Merged timeline: GTFS stops as the base (with map positions and local
  // scheduled times), overlaid with PTV real-time estimates by stop index.
  // Falls back to PTV-only if GTFS stop-times haven't loaded yet.
  const timelineStops: TimelineStop[] = React.useMemo(() => {
    const gtfsSorted = [...(gtfsData ?? [])].sort((a, b) => a.stop_sequence - b.stop_sequence);
    if (gtfsSorted.length === 0) {
      // GTFS not loaded yet — show PTV-only stops so something appears immediately.
      return ptvSorted.map(
        (ps, i): TimelineStop => ({
          key: `ptv-${i}`,
          name: ps.stopName,
          scheduled: ps.scheduled,
          estimated: ps.estimated,
          estimatedTt: null,
          estimatedPtv: ps.estimated,
          utcAnchor: ps.scheduled,
          position: null,
        }),
      );
    }
    // Applicable delay for a stop = the last TripUpdate at or before its sequence
    // (GTFS-RT propagates a delay forward until the next update). Sorted once here.
    const sortedDelays = [...tripStopDelays].sort((a, b) => a.stopSequence - b.stopSequence);
    const delayForSeq = (seq: number): number | null => {
      let applicable: (typeof sortedDelays)[number] | null = null;
      for (const u of sortedDelays) {
        if (u.stopSequence <= seq) applicable = u;
        else break;
      }
      return applicable?.delay ?? null;
    };

    return gtfsSorted.map((st, i): TimelineStop => {
      const s = stopMap?.get(st.stop_id ?? "");
      const ptv = ptvSorted[i];
      const gtfsTime = st.departure_time ?? st.arrival_time ?? null;
      // Normalise scheduled to a UTC ISO string (prefer PTV's, else derive from
      // the GTFS local time + service date) so it matches `estimated`'s format.
      // Only meaningful for live runs (serviceDate present) — static route/variant
      // selections run many times a day, so a single trip's schedule would be
      // misleading without a known date.
      const scheduledUtc =
        ptv?.scheduled ?? (serviceDate && gtfsTime ? gtfsLocalToUtcIso(serviceDate, gtfsTime) : null);
      // Two live sources, shown side by side: TramTracker (trams' default, keyed by
      // stop_id) and PTV (run pattern, else GTFS-R TripUpdates delay on the schedule).
      const delay = delayForSeq(st.stop_sequence);
      const estimatedTt = tramTrackerByStop.get(st.stop_id ?? "") ?? null;
      const estimatedPtv =
        ptv?.estimated ??
        (scheduledUtc && delay != null
          ? new Date(new Date(scheduledUtc).getTime() + delay * 1000).toISOString()
          : null);
      // Primary (progress tracking): TramTracker preferred, else PTV.
      const estimated = estimatedTt ?? estimatedPtv;
      return {
        key: `${st.stop_id}-${st.stop_sequence}`,
        name: s?.stop_name ?? st.stop_id ?? "",
        scheduled: scheduledUtc,
        estimated,
        estimatedTt,
        estimatedPtv,
        utcAnchor: scheduledUtc,
        position: stopPosition(s),
      };
    });
  }, [gtfsData, ptvSorted, stopMap, serviceDate, tripStopDelays, tramTrackerByStop]);

  // hasTimes drives progress tracking (passed/current stop highlight).
  // True whenever any stop has a UTC anchor — either from PTV or derived from
  // GTFS scheduled times + service date.
  const hasTimes = timelineStops.some((s) => s.utcAnchor !== null);
  const timelineLoading = patternLoading || gtfsLoading;
  // Whether the timeline carries live estimates, and which source supplied them —
  // shown in the timeline header badge (mirrors the Departures board).
  const timelineLive = timelineStops.some((s) => s.estimated != null);
  const timelineSource = tramTrackerByStop.size > 0 ? "TramTracker" : "Live";

  if (!Object.values(selected).some(Boolean)) return null;

  return (
    <Panel className="right-3 top-3 flex max-h-[calc(100vh-1.5rem)] w-80 flex-col gap-2 overflow-hidden p-2">
      <div
        className="flex shrink-0 flex-col gap-2 p-2"
        style={{
          paddingBottom: tripId ? 0 : undefined,
        }}
      >
        <div className="flex items-center gap-2">
          {route && <Icon route={route} size="lg" suffix={iconSuffix} />}
          <div className="min-w-0 flex-1">
            <span
              ref={headsignRef}
              className="relative block w-full overflow-hidden whitespace-nowrap text-ellipsis text-md font-semibold"
            >
              <span key={headsignKey} className={`marquee${headsignOverflowing ? " animate-auto" : ""}`}>
                {headerTitle}
              </span>
            </span>
            <span
              ref={ref}
              className="relative block w-full overflow-hidden whitespace-nowrap text-ellipsis text-xs text-ptv-light-warm-grey"
            >
              <span key={animationKey} className={`marquee${overflowing ? " animate-auto" : ""}`}>
                {headerSubtitle}
              </span>
            </span>
          </div>
          {(latLng || (trip && shapeGeom)) && (
            <button
              className="hover:bg-hover rounded p-1"
              title="Focus"
              onClick={latLng ? focusPosition : focusShape}
            >
              <Focus className="size-4" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-2 text-xs flex-wrap">
          {direction && (
            <div className="flex items-center gap-1" title="Direction">
              <Signpost className="size-4" />
              {direction}
            </div>
          )}
          {variantTrips && variantTrips > 0 && (
            <div className="flex items-center gap-1" title="Weekly trips">
              <Repeat className="size-4 shrink-0" />
              {variantTrips}
            </div>
          )}
          {variantDays && (
            <div className="flex items-center gap-1" title="Trip days">
              <CalendarRange className="size-4 shrink-0" />
              {variantDays}
            </div>
          )}
          {ids && (
            <div className="flex items-center gap-1" title={"ID" + (ids.includes(",") ? "s" : "")}>
              <IdCard className="size-4 shrink-0" />
              {ids}
            </div>
          )}
          {tramTrackerStopNos.length > 0 && (
            <div className="flex items-center gap-1" title="TramTracker StopNo(s)">
              <IdCard className="size-4" />
              {tramTrackerStopNos.join(", ")}
            </div>
          )}
          {flagStopNo && (
            <div className="flex items-center gap-1" title="Number">
              <Hash className="size-4 shrink-0" />
              {flagStopNo}
            </div>
          )}
          {units && (
            <div className="flex items-center gap-1" title={"Unit" + (units.includes(",") ? "s" : "")}>
              <TrainFront className="size-4 shrink-0" />
              {units}
            </div>
          )}
          {labelName && (
            <div className="flex items-center gap-1" title="Class">
              <Shapes className="size-4" />
              {labelName}
            </div>
          )}
          {accessible && (
            <span title="Accessible">
              <Accessibility className="size-4" />
            </span>
          )}
          {airConditioned && (
            <span title="Air Conditioned">
              <ThermometerSnowflake className="size-4" />
            </span>
          )}
          {startDateTime && (
            <>
              <div className="flex items-center gap-1" title="Start date">
                <Calendar1 className="size-4" />
                {startDateTime.toLocaleDateString()}
              </div>
              <div className="flex items-center gap-1" title="Start time">
                <Clock1 className="size-4" />
                {startDateTime.toLocaleTimeString(undefined, { hour: "numeric", minute: "numeric" })}
              </div>
            </>
          )}
          {timestamp && (
            <span title="Last updated">
              <LastUpdated timestamp={timestamp} />
            </span>
          )}

          {(shelter || ytShelter) && (
            <span title="Shelter">
              <Umbrella className="size-4" />
            </span>
          )}

          {process.env.NODE_ENV === "development" && debugMode && (
            <>
              {routeId && (
                <div className="flex items-center gap-1" title="Route ID">
                  <Bug className="size-4" />
                  {routeId}
                </div>
              )}
              {shapeId && (
                <div className="flex items-center gap-1" title="Shape ID">
                  <Bug className="size-4" />
                  {shapeId}
                </div>
              )}
              {stopId && (
                <div className="flex items-center gap-1" title="Stop ID">
                  <Bug className="size-4" />
                  {stopId}
                </div>
              )}
              {tripId && (
                <div className="flex items-center gap-1" title="Trip ID">
                  <Bug className="size-4" />
                  {tripId}
                </div>
              )}
              {vehicleId && (
                <div className="flex items-center gap-1" title="Vehicle ID">
                  <Bug className="size-4" />
                  {vehicleId}
                </div>
              )}
            </>
          )}
        </div>
        {image && (
          <div className="flex w-fit items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/trams/${image}.png`} alt={label} className="block h-8" />
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
        {tripId && (
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[11px] uppercase tracking-wide text-ptv-light-warm-grey">
              <span>Stops</span>
              {timelineLive && (
                <span
                  className="flex items-center gap-1 text-emerald-300"
                  title={`Real-time estimates via ${timelineSource === "TramTracker" ? "TramTracker" : "PTV"}`}
                >
                  <span className="size-1.5 animate-pulse rounded-full bg-emerald-300" />
                  {timelineSource}
                </span>
              )}
            </div>
            <StopTimeline
              stops={timelineStops}
              hasTimes={hasTimes}
              loading={timelineLoading}
              focusKey={tripId}
              color={routeColor}
              onFocus={onFocusStop}
            />
          </div>
        )}
        {isStopOnly && stopId && <Connections info={stopInfo} routeMap={routeMap} />}
        {isStopOnly && stopId && (
          <DeparturesBoard
            stopId={stopId}
            routeMap={routeMap}
            variantKinds={variantKinds}
            onSelectDeparture={onSelectDeparture}
          />
        )}
      </div>
    </Panel>
  );
}

function LastUpdated({ timestamp }: { timestamp: unknown }) {
  const [now, setNow] = React.useState(Date.now);
  const tsNum = num(timestamp);
  React.useEffect(() => {
    if (timestamp == null || tsNum === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [timestamp, tsNum]);
  if (timestamp == null || tsNum === 0) return null;
  const elapsed = Math.floor(now / 1000 - tsNum);
  if (elapsed <= 0) return null;
  return (
    <div className="flex items-center gap-1">
      <CalendarArrowUp className="size-4" />
      {`${Math.floor(elapsed / 60)}m ${elapsed % 60}s`}
    </div>
  );
}

const directionLabels: Record<Direction, string> = {
  [Direction.Inbound]: "Inbound",
  [Direction.Outbound]: "Outbound",
};

const DAY_ABBR = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

// Render a weekday bitmask (bit0=Mon … bit6=Sun) as a compact label, collapsing
// consecutive runs: 127→"Daily", 31→"Mon–Fri", 96→"Sat, Sun", 0→"".
function formatDays(mask: number): string {
  if (!mask) return "";
  if ((mask & 0b1111111) === 0b1111111) return "Daily";
  const days: number[] = [];
  for (let i = 0; i < 7; i++) if (mask & (1 << i)) days.push(i);
  const parts: string[] = [];
  let start = days[0];
  let prev = days[0];
  for (let k = 1; k <= days.length; k++) {
    const d = days[k];
    if (d === prev + 1) {
      prev = d;
      continue;
    }
    parts.push(start === prev ? DAY_ABBR[start] : `${DAY_ABBR[start]}–${DAY_ABBR[prev]}`);
    start = prev = d;
  }
  return parts.join(", ");
}

function parseDateTime(date?: string | null, time?: string | null): Date | null {
  if (!date && !time) return null;

  let year = 1970;
  let month = 0;
  let day = 1;

  if (date) {
    year = Number(date.slice(0, 4)) || year;
    month = (Number(date.slice(4, 6)) || 1) - 1;
    day = Number(date.slice(6, 8)) || day;
  }

  let hours = 0;
  let minutes = 0;
  let seconds = 0;

  if (time) {
    const [hStr = "0", mStr = "0", sStr = "0"] = time.split(":");

    const rawHours = Number(hStr) || 0;
    const extraDays = Math.floor(rawHours / 24);

    hours = rawHours % 24;
    minutes = Number(mStr) || 0;
    seconds = Number(sStr) || 0;

    const result = new Date(year, month, day, hours, minutes, seconds);
    result.setDate(result.getDate() + extraDays);

    return result;
  }

  return new Date(year, month, day, 0, 0, 0);
}
