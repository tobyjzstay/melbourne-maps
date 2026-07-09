import { Direction } from "@/types/common";
import { RunPattern, RunStop } from "@/types/runpattern";
import { Accessibility, ThermometerSnowflake } from "lucide-react";
import React from "react";
import { IconButton } from "./components/IconButton";
import { Panel } from "./components/Panel";
import { useIsOverflowing } from "./components/util";
import { COLORS } from "./constants";
import { RouteIcon } from "./icon";
import { getVehicleFleet } from "./lib/fleet";
import { variantSuffix } from "./lib/variants";
import { MapContext } from "./maps";
import { getRouteColors } from "./util";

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

// Fetch the live run's stopping pattern and keep estimates fresh while selected.
function useRunPattern(
  route: string | undefined,
  headsign: string | undefined,
  startDate: string | null | undefined,
  startTime: string | null | undefined,
  vehicleId: string | null | undefined,
) {
  const [pattern, setPattern] = React.useState<RunPattern | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    if (!route || !startDate || !startTime) return;
    let cancelled = false;
    const load = async (initial: boolean) => {
      if (initial) setPattern(null); // clear the previous tram's timeline
      setLoading(true);
      try {
        const q = new URLSearchParams({
          route,
          headsign: headsign ?? "",
          start_date: startDate,
          start_time: startTime,
        });
        const res = await fetch(`/api/run-pattern?${q}`);
        const data = await res.json();
        if (!cancelled) setPattern(data.pattern ?? null);
      } catch {
        if (!cancelled) setPattern(null);
      } finally {
        if (!cancelled) setLoading(false);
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
  }, [route, headsign, startDate, startTime, vehicleId]);

  return { pattern, loading };
}

// Travelled portion of the route is drawn in grey, matching the greyed-out
// stop names — colour is reserved for where the tram still has to go.
const PASSED = "#71717a"; // zinc-500

function StopRow({
  stop,
  color,
  passed,
  current,
  first,
  last,
  rowRef,
}: {
  stop: RunStop;
  color: string;
  passed: boolean;
  current: boolean;
  first: boolean;
  last: boolean;
  rowRef?: React.Ref<HTMLLIElement>;
}) {
  const scheduled = fmtTime(stop.scheduled);
  const estimated = fmtTime(stop.estimated);
  const delayed = estimated && estimated !== scheduled;

  // The segment above the dot is travelled once the tram is at/past this stop;
  // the segment below is travelled only once this stop itself is behind it.
  const aboveColor = passed || current ? PASSED : color;
  const belowColor = passed ? PASSED : color;
  const dotColor = passed ? PASSED : color;

  return (
    <li ref={rowRef} className="flex items-stretch gap-2">
      {/* rail: the route line with a rounded stop dot centred on it — white
          fill, route-colour outline, matching the map. Current stop is filled
          with the route colour. Full dot sits inside the rail (not clipped).
          Line is split above/below the dot so the first/last stops don't draw
          a dangling segment past the ends of the run. */}
      <div className="relative flex w-3 flex-none justify-center">
        {!first && (
          <span className="absolute left-1/2 top-0 h-3 w-1 -translate-x-1/2" style={{ backgroundColor: aboveColor }} />
        )}
        {!last && (
          <span
            className="absolute bottom-0 left-1/2 top-3 w-1 -translate-x-1/2"
            style={{ backgroundColor: belowColor }}
          />
        )}
        <span
          style={{ borderColor: dotColor, backgroundColor: current ? dotColor : COLORS.white }}
          className="relative mt-1.5 h-3 w-3 rounded-full border-2"
        />
      </div>
      <div className="flex min-w-0 flex-1 items-baseline justify-between gap-2 py-1">
        <span
          className={`truncate text-xs ${
            current ? "font-semibold text-emerald-300" : passed ? "text-zinc-500" : "text-zinc-200"
          }`}
        >
          {stop.stopName}
        </span>
        <span className="shrink-0 text-right text-[11px] tabular-nums">
          {delayed && <span className="mr-1 text-emerald-300">{estimated}</span>}
          <span className={delayed ? "text-zinc-500 line-through" : passed ? "text-zinc-500" : "text-zinc-400"}>
            {scheduled}
          </span>
        </span>
      </div>
    </li>
  );
}

function StopTimeline({
  pattern,
  loading,
  color,
}: {
  pattern: RunPattern | null;
  loading: boolean;
  color: string;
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

  // First stop whose (estimated ?? scheduled) time is still ahead = where the
  // tram is heading; everything before it has been passed.
  const currentIndex = React.useMemo(() => {
    if (!pattern) return -1;
    return pattern.stops.findIndex((s) => {
      const t = s.estimated ?? s.scheduled;
      return t ? new Date(t).getTime() >= now : false;
    });
  }, [pattern, now]);

  // Bring the current stop into view when the pattern (re)loads.
  React.useEffect(() => {
    currentRef.current?.scrollIntoView({ block: "center" });
  }, [pattern?.runRef]);

  if (!pattern) {
    return (
      <p className="border-t border-white/10 pt-2 text-xs text-zinc-500">
        {loading ? "Loading stops…" : "Live stop times unavailable for this run."}
      </p>
    );
  }

  return (
    <div className="border-t border-white/10 pt-2">
      <div className="mb-1 flex items-center justify-between">
        <p className="text-[10px] font-medium uppercase tracking-wide text-zinc-500">
          Stops → {pattern.destination}
        </p>
        <span className="text-[10px] text-zinc-500 tabular-nums">
          sched{" "}
          <span className="text-emerald-300">· live</span>
        </span>
      </div>
      {/* the route line lives inside each row's rail, so nothing is clipped */}
      <ol ref={listRef} className="relative max-h-[45vh] overflow-y-auto pr-1">
        {pattern.stops.map((s, i) => (
          <StopRow
            key={s.sequence}
            stop={s}
            color={color}
            passed={currentIndex === -1 ? true : i < currentIndex}
            current={i === currentIndex}
            first={i === 0}
            last={i === pattern.stops.length - 1}
            rowRef={i === currentIndex ? currentRef : undefined}
          />
        ))}
      </ol>
    </div>
  );
}

export function Information() {
  const { map, routeMap, selected, setSelected, variantKinds } = React.useContext(MapContext);
  const { trip, vehicleId, startTime, startDate } = selected;

  const route = trip && routeMap ? routeMap.get(trip.route_id) : undefined;
  const { ref, overflowing, animationKey } = useIsOverflowing<HTMLSpanElement>([trip?.route_id]);
  const { pattern, loading } = useRunPattern(
    route?.route_short_name,
    trip?.trip_headsign,
    startDate,
    startTime,
    vehicleId,
  );

  if (!map || !routeMap || !trip || !vehicleId || !route) return null;

  const { trip_headsign } = trip;
  const { route_long_name } = route;
  const { polylineColor } = getRouteColors(route);
  const iconSuffix = variantSuffix(trip.shape_id ? variantKinds.get(trip.shape_id) : undefined);
  const { image, class: label, accessible, airConditioned } = getVehicleFleet(vehicleId || "") || {};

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
      <StopTimeline pattern={pattern} loading={loading} color={polylineColor} />
    </Panel>
  );
}
