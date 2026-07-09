import { Direction } from "@/types/common";
import { Stop } from "@/types/stops";
import { Trip } from "@/types/trips";
import { Accessibility, ThermometerSnowflake } from "lucide-react";
import React from "react";
import { IconButton } from "./components/IconButton";
import { Panel } from "./components/Panel";
import { useIsOverflowing } from "./components/util";
import { RouteIcon } from "./icon";
import { getVehicleFleet } from "./lib/fleet";
import { variantSuffix } from "./lib/variants";
import { MapContext } from "./maps";

const MELB = "Australia/Melbourne";
const fmtTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleTimeString("en-AU", {
        timeZone: MELB,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      })
    : "";

type TimelineStop = { sequence: number; stopName: string; scheduled: string | null; estimated: string | null };

// The stop list for the current selection: the live run's pattern (with
// scheduled + real-time times) when a vehicle is selected, otherwise the
// selected variant's stops (from stop_times, by shape_id) with no times.
// Estimates refresh while a live run is shown.
function useSelectionTimeline(
  routeNumber: string | undefined,
  trip: Trip | null,
  startDate: string | null | undefined,
  startTime: string | null | undefined,
  vehicleId: string | null | undefined,
  stopIdsByShape: Map<string, string[]> | null,
  stopMap: Map<string, Stop> | null,
) {
  const [state, setState] = React.useState<{ stops: TimelineStop[]; destination: string; hasTimes: boolean }>({
    stops: [],
    destination: "",
    hasTimes: false,
  });
  const [loading, setLoading] = React.useState(false);

  const shapeId = trip?.shape_id ?? null;
  const headsign = trip?.trip_headsign;
  const live = Boolean(startDate && startTime);

  React.useEffect(() => {
    // routeNumber is derived from the selected trip, so this also guards "no trip".
    if (!routeNumber) return;
    let cancelled = false;

    // Live run → pattern with times. Returns true if a pattern was found.
    const loadLive = async (): Promise<boolean> => {
      const q = new URLSearchParams({
        route: routeNumber,
        headsign: headsign ?? "",
        start_date: startDate!,
        start_time: startTime!,
      });
      const { pattern } = await fetch(`/api/run-pattern?${q}`).then((r) => r.json());
      if (cancelled || !pattern) return false;
      setState({ stops: pattern.stops, destination: pattern.destination, hasTimes: true });
      return true;
    };

    // Route only → the variant's stops (by shape_id, from stop_times), no times.
    const loadRoute = () => {
      const ids = shapeId ? (stopIdsByShape?.get(shapeId) ?? []) : [];
      const stops: TimelineStop[] = ids.map((id, i) => ({
        sequence: i + 1,
        stopName: stopMap?.get(id)?.stop_name ?? id,
        scheduled: null,
        estimated: null,
      }));
      setState({ stops, destination: headsign ?? "", hasTimes: false });
    };

    const run = async (initial: boolean) => {
      if (initial) setState({ stops: [], destination: "", hasTimes: false });
      setLoading(true);
      try {
        if (!(live && (await loadLive()))) loadRoute();
      } catch {
        if (!cancelled) loadRoute();
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    // queueMicrotask keeps the setState calls out of the synchronous effect body.
    queueMicrotask(() => run(true));
    const id = live ? setInterval(() => run(false), 30_000) : undefined; // refresh estimates
    return () => {
      cancelled = true;
      if (id) clearInterval(id);
    };
  }, [routeNumber, headsign, startDate, startTime, vehicleId, shapeId, stopIdsByShape, stopMap, live]);

  return { ...state, loading };
}

function StopRow({
  stop,
  passed,
  current,
  showTime,
  rowRef,
}: {
  stop: TimelineStop;
  passed: boolean;
  current: boolean;
  showTime: boolean;
  rowRef?: React.Ref<HTMLLIElement>;
}) {
  const scheduled = fmtTime(stop.scheduled);
  const estimated = fmtTime(stop.estimated);
  const delayed = estimated && estimated !== scheduled;

  return (
    <li ref={rowRef} className="relative py-1 pl-4">
      {/* dot sits on the ol's left border line */}
      <span
        className={`absolute left-0 top-2 h-2 w-2 -translate-x-1/2 rounded-full border ${
          current
            ? "border-emerald-400 bg-emerald-400"
            : passed
              ? "border-zinc-600 bg-zinc-600"
              : "border-zinc-500 bg-zinc-900"
        }`}
      />
      <div className="flex items-baseline justify-between gap-2">
        <span
          className={`truncate text-xs ${
            current ? "font-semibold text-emerald-300" : passed ? "text-zinc-500" : "text-zinc-200"
          }`}
        >
          {stop.stopName}
        </span>
        {showTime && (
          <span className="shrink-0 text-right text-[11px] tabular-nums">
            {delayed && <span className="mr-1 text-emerald-300">{estimated}</span>}
            <span className={delayed ? "text-zinc-500 line-through" : passed ? "text-zinc-500" : "text-zinc-400"}>
              {scheduled}
            </span>
          </span>
        )}
      </div>
    </li>
  );
}

function StopTimeline({
  stops,
  destination,
  hasTimes,
  loading,
  resetKey,
}: {
  stops: TimelineStop[];
  destination: string;
  hasTimes: boolean;
  loading: boolean;
  resetKey: string;
}) {
  const currentRef = React.useRef<HTMLLIElement | null>(null);

  // "now" lives in state (ticked by an interval) so render stays pure. Only
  // relevant when we have times.
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!hasTimes) return;
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, [hasTimes]);

  // First stop still ahead in time = where the tram is heading (times only).
  const currentIndex = React.useMemo(() => {
    if (!hasTimes) return -1;
    return stops.findIndex((s) => {
      const t = s.estimated ?? s.scheduled;
      return t ? new Date(t).getTime() >= now : false;
    });
  }, [stops, now, hasTimes]);

  // Bring the current stop into view when the selection changes.
  React.useEffect(() => {
    currentRef.current?.scrollIntoView({ block: "center" });
  }, [resetKey]);

  if (stops.length === 0) {
    return (
      <p className="border-t border-white/10 pt-2 text-xs text-zinc-500">
        {loading ? "Loading stops…" : "Stops unavailable."}
      </p>
    );
  }

  return (
    <div className="border-t border-white/10 pt-2">
      <div className="mb-1 flex items-center justify-between">
        <p className="text-[10px] font-medium uppercase tracking-wide text-zinc-500">
          Stops{destination ? ` → ${destination}` : ""}
        </p>
        {hasTimes && (
          <span className="text-[10px] text-zinc-500 tabular-nums">
            sched <span className="text-emerald-300">· live</span>
          </span>
        )}
      </div>
      <ol className="relative ml-1 max-h-[45vh] overflow-y-auto border-l border-white/10 pr-1">
        {stops.map((s, i) => (
          <StopRow
            key={s.sequence}
            stop={s}
            passed={hasTimes && currentIndex !== -1 && i < currentIndex}
            current={hasTimes && i === currentIndex}
            showTime={hasTimes}
            rowRef={hasTimes && i === currentIndex ? currentRef : undefined}
          />
        ))}
      </ol>
    </div>
  );
}

export function Information() {
  const { map, routeMap, stopMap, stopIdsByShape, selected, setSelected, variantKinds } =
    React.useContext(MapContext);
  const { trip, vehicleId, startTime, startDate } = selected;

  const route = trip && routeMap ? routeMap.get(trip.route_id) : undefined;
  const { ref, overflowing, animationKey } = useIsOverflowing<HTMLSpanElement>([trip?.route_id]);
  const { stops, destination, hasTimes, loading } = useSelectionTimeline(
    route?.route_short_name,
    trip,
    startDate,
    startTime,
    vehicleId,
    stopIdsByShape,
    stopMap,
  );

  if (!map || !routeMap || !trip || !route) return null;

  const { trip_headsign } = trip;
  const { route_long_name } = route;
  const iconSuffix = variantSuffix(trip.shape_id ? variantKinds.get(trip.shape_id) : undefined);
  const fleet = vehicleId ? getVehicleFleet(vehicleId) : undefined;
  const { image, class: label, accessible, airConditioned } = fleet ?? {};

  const clear = () =>
    setSelected((prev) => {
      prev.polylines.forEach((polyline) => polyline.setMap(null));
      return { polylines: [], trip: null };
    });

  return (
    <Panel className="right-3 top-3 flex max-h-[calc(100vh-1.5rem)] w-80 flex-col gap-2 p-4">
      <div className="flex items-center gap-2">
        <RouteIcon route={route} size="lg" suffix={iconSuffix} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-md font-semibold">{trip_headsign}</p>
          <span
            ref={ref}
            className="relative block w-full overflow-hidden whitespace-nowrap text-ellipsis text-xs text-zinc-300"
          >
            <span key={animationKey} className={`marquee${overflowing ? " animate-auto" : ""}`}>
              {route_long_name}
            </span>
          </span>
        </div>
        <IconButton onClick={clear} label="Clear selection">
          ✕
        </IconButton>
      </div>
      <div className="flex items-center gap-2 text-xs">
        <span>{trip.direction_id === Direction.INBOUND ? "Inbound" : "Outbound"}</span>
        {vehicleId && <span className="text-zinc-400">Tram {vehicleId}</span>}
        {label && <span className="text-zinc-400">{label}</span>}
        {accessible && <Accessibility className="size-4" />}
        {airConditioned && <ThermometerSnowflake className="size-4" />}
      </div>
      {image && (
        <div className="flex w-fit items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/trams/${image}.png`} alt={label} className="block h-8" />
        </div>
      )}
      <StopTimeline
        stops={stops}
        destination={destination}
        hasTimes={hasTimes}
        loading={loading}
        resetKey={`${trip.trip_id}:${vehicleId ?? ""}`}
      />
    </Panel>
  );
}
