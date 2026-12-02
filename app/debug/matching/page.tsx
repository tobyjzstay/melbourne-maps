"use client";

import React from "react";
import { MODES } from "@/app/lib/modes";

// Trip-assignment debug view: which trip each vehicle is on and whether that assignment holds up. Every
// marker's trip id comes from GTFS-R, so the table is sorted by the three ways it can fail:
//
//   · the trip id is not in the static feed at all (no timetable, stops or shape);
//   · it exists but has no plan for the feed's service date (the stale-static case);
//   · it has a plan but nothing could be placed from it.
//
// The chart is a time–space (Marey) plot: every scheduled trip in the window a faint line, every live vehicle
// a thick one from the feed's predictions (the timetable shifted by GTFS-R's per-stop delay). A vehicle on
// time sits on its own dashed scheduled line; parallel-but-offset is late; a line crossing its neighbours has
// predictions out of route order.

type Point = [number, number];

type Call = {
  name: string;
  predictedAtMs: number | null;
  scheduledAtMs: number;
  seq: number;
};

type FleetRow = {
  anchored: boolean;
  atStop: string | null;
  delayMs: number | null;
  ended: boolean;
  fixAgeSec: number | null;
  id: string;
  next: Call[];
  observed: boolean;
  parked: boolean;
  planStops: number | null;
  predictedStops: number;
  routeId: string | null;
  source: string;
  startDate: string | null;
  startTime: string | null;
  tripId: string | null;
  tripInStaticFeed: boolean;
  tripRunsOnServiceDate: boolean;
  unschedulable: boolean;
};

type ChartVehicle = {
  id: string;
  pattern: number | null;
  predictedStops: number;
  pts: Point[];
  source: string;
  tripId: string | null;
};

type Chart = {
  axisLength: number;
  axisNames: string[];
  bothDirections: boolean;
  offAxis: number;
  routeId: string;
  routeName: string;
  trips: { pattern: number; pts: Point[]; tripId: string }[];
  variants: { dir: number; isMain: boolean; pattern: number }[];
  vehicles: ChartVehicle[];
  windowFrom: number;
  windowTo: number;
};

type Payload = {
  chart: Chart | null;
  error?: string;
  fleet: FleetRow[];
  now: number;
  routes: RouteOption[];
  total: number;
};

type RouteOption = {
  /** The app's mode key (see Feed); null for a route with no feed in the route table. */
  feed: string | null;
  id: string;
  /** Tells two same-named routes apart (see the label below). */
  longName: string | null;
  name: string;
  vehicles: number;
};

// One colour per vehicle, from the theme's tram-route palette (built to tell a dozen lines of one family
// apart). Scheduled trips take the pattern greens so they read as one group.
const VEHICLE_COLORS = [
  5, 6, 86, 96, 59, 75, 19, 109, 30, 12, 35, 48, 64, 57, 67, 1, 70, 78, 82, 11,
  72, 3, 58, 16,
].map((route) => `var(--color-tram-${route})`);
const PATTERN_COLORS = [1, 2, 3, 4, 5, 6, 7].map(
  (pattern) => `var(--color-tram-pattern-${pattern})`,
);

const W = 1000;
// Room both sides for stop names (outbound left, inbound right); the plot grows with the axis rather than
// squeezing 80 rows into a fixed height.
const PAD = { bottom: 28, left: 210, right: 210, top: 16 };
const ROW_PITCH = 11;
const MIN_PLOT_H = 420;
/** Time-axis steps in minutes, chosen from the window, and the narrowest gap two labels may sit at
 *  (viewBox units; an hh:mm label is about 26). */
const TICK_STEPS_MIN = [5, 10, 15, 30, 60, 120, 180, 360, 720];
const MIN_TICK_GAP = 44;

/** A vehicle's points, split into runs. A run moves one way along the shared axis (down outbound, up
 *  inbound), so it ends where a step goes against its direction. Only a step where time advances counts:
 *  timetables give adjacent stops the same minute, and treating ties as reversals shredded inbound lines
 *  into a sawtooth. */
function splitRuns(pts: Point[]): Point[][] {
  const runs: Point[][] = [];
  let current: Point[] = [];
  let direction = 0;
  for (const point of pts) {
    const previous = current[current.length - 1];
    if (previous && point[0] > previous[0]) {
      const step = Math.sign(point[1] - previous[1]);
      if (step !== 0) {
        if (direction === 0) direction = step;
        else if (step !== direction) {
          runs.push(current);
          current = [];
          direction = 0;
        }
      }
    }
    current.push(point);
  }
  if (current.length) runs.push(current);
  return runs;
}

const hhmm = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-AU", {
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    timeZone: "Australia/Melbourne",
  });

/** Minutes, signed as a delay reads: "+3m" late, "−1m" early. */
const mins = (ms: number | null) => {
  if (ms == null) return "—";
  const minutes = Math.round(ms / 60_000);
  if (minutes === 0) return "on time";
  return `${minutes > 0 ? "+" : "−"}${Math.abs(minutes)}m`;
};

/** What is wrong with this row's assignment, worst first, in the server's sort order. */
function verdict(row: FleetRow): { label: string; notable: boolean } {
  if (!row.tripId) return { label: "no trip", notable: true };
  if (!row.tripInStaticFeed) return { label: "unknown to GTFS", notable: true };
  if (!row.tripRunsOnServiceDate) return { label: "not running today", notable: true };
  if (row.unschedulable) return { label: "no position from plan", notable: true };
  return { label: "ok", notable: false };
}

const SOURCE_LABEL: Record<string, string> = {
  fix: "reported fix",
  schedule: "timetable",
  tracker: "TramTracker",
  trip: "ghost (no vehicle)",
};

export default function TripAssignmentDebug() {
  const [data, setData] = React.useState<Payload | null>(null);
  const [feed, setFeed] = React.useState("");
  const [routeId, setRouteId] = React.useState("");
  const [showAll, setShowAll] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async (route: string, all: boolean) => {
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams();
      if (route) query.set("route_id", route);
      if (all) query.set("all", "1");
      const response = await fetch(
        `/api/debug/trip-assignment${query.size ? `?${query}` : ""}`,
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = (await response.json()) as Payload;
      setData(payload);
      setError(payload.error ?? null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed");
    } finally {
      setLoading(false);
    }
  }, []);

  // The first load, on mount. `load` sets `loading` synchronously, which the rule flags, but that render is
  // wanted: it paints "Loading…" rather than an empty table. Same disable as useStopDepartures.
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load("", false);
  }, [load]);

  const chart = data?.chart ?? null;
  const patternColor = React.useMemo(() => {
    const map = new Map<number, string>();
    chart?.variants.forEach((variant, index) =>
      map.set(variant.pattern, PATTERN_COLORS[index % PATTERN_COLORS.length]),
    );
    return map;
  }, [chart]);
  const vehicleColor = React.useMemo(() => {
    const map = new Map<string, string>();
    chart?.vehicles.forEach((vehicle, index) =>
      map.set(vehicle.id, VEHICLE_COLORS[index % VEHICLE_COLORS.length]),
    );
    return map;
  }, [chart]);
  // The scheduled instance nearest the vehicle's first point: after midnight the same trip_id is on the chart
  // twice.
  const scheduledFor = React.useMemo(() => {
    const byId = new Map<string, Point[][]>();
    for (const trip of chart?.trips ?? []) {
      const list = byId.get(trip.tripId);
      if (list) list.push(trip.pts);
      else byId.set(trip.tripId, [trip.pts]);
    }
    return (tripId: string, at: number): Point[] | null => {
      const list = byId.get(tripId);
      if (!list) return null;
      return list.reduce((best, pts) =>
        Math.abs(pts[0][0] - at) < Math.abs(best[0][0] - at) ? pts : best,
      );
    };
  }, [chart]);

  const geom = React.useMemo(() => {
    if (!chart || chart.axisLength < 2) return null;
    const { axisLength, windowFrom: t0, windowTo: t1 } = chart;
    const plotH = Math.max(MIN_PLOT_H, (axisLength - 1) * ROW_PITCH);
    const x = (ms: number) =>
      PAD.left + ((ms - t0) / (t1 - t0)) * (W - PAD.left - PAD.right);
    const y = (index: number) => PAD.top + (index / (axisLength - 1)) * plotH;
    // Every point, not just in-window ones, so a line that began before the window crosses its edge; the plot
    // is clipped instead.
    const poly = (pts: Point[]) =>
      pts
        .map((point) => `${x(point[0]).toFixed(1)},${y(point[1]).toFixed(1)}`)
        .join(" ");
    const ticks: number[] = [];
    const narrowest = ((t1 - t0) * MIN_TICK_GAP) / (W - PAD.left - PAD.right);
    const step =
      TICK_STEPS_MIN.map((minutes) => minutes * 60_000).find(
        (candidate) => candidate >= narrowest,
      ) ?? 24 * 3_600_000;
    for (let ms = Math.ceil(t0 / step) * step; ms <= t1; ms += step)
      ticks.push(ms);
    return { plotH, poly, ticks, x, y };
  }, [chart]);

  // Only modes with something running, in MODES order, with their route counts.
  const modes = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const route of data?.routes ?? [])
      if (route.feed) counts.set(route.feed, (counts.get(route.feed) ?? 0) + 1);
    return MODES.filter((mode) => counts.has(mode.feed)).map((mode) => ({
      feed: mode.feed as string,
      label: mode.label,
      routes: counts.get(mode.feed) ?? 0,
    }));
  }, [data]);
  const routeOptions = React.useMemo(() => {
    const visible = (data?.routes ?? []).filter(
      (route) => !feed || route.feed === feed,
    );
    // A route's short name isn't unique (V/Line's is the corridor: `vic-01-SWL` Swan Hill and `vic-01-BGO`
    // Bendigo are both "Bendigo"). Where names collide, append the long name, and the id only if that repeats
    // too; only there, so 292 bus numbers stay readable.
    const seen = new Map<string, number>();
    for (const route of visible)
      seen.set(route.name, (seen.get(route.name) ?? 0) + 1);
    return visible.map((route) => ({
      ...route,
      label:
        (seen.get(route.name) ?? 0) > 1
          ? (route.longName ?? `${route.name} (${route.id})`)
          : route.name,
    }));
  }, [data, feed]);

  /** Plot a route and move the mode dropdown to match, so a table-row click can't leave the two
   *  contradicting. */
  const plot = (route: string) => {
    const option = (data?.routes ?? []).find((entry) => entry.id === route);
    if (option?.feed) setFeed(option.feed);
    setRouteId(route);
    void load(route, showAll);
  };

  return (
    <main className="min-h-full bg-white p-6 font-sans text-sm text-black">
      <h1 className="text-lg font-semibold">Trip assignment</h1>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        Every live vehicle and the trip GTFS-R says it is on, weakest assignment
        first. Nothing here is matched by us: a reported or timetable-placed
        vehicle carries the trip id from its own feed descriptor, and a ghost IS
        a trip update with no vehicle on it. What can still go wrong is the trip
        itself — an id the static feed has never heard of, or one that is not
        running on the service date the feed stated. Pick a route to plot its
        vehicles against the timetable.
      </p>

      <form
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          plot(routeId.trim());
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">Mode</span>
          <select
            className="w-56 rounded border px-2 py-1.5"
            // Narrowing the mode drops the route unless it belongs to the new mode.
            onChange={(event) => {
              const next = event.target.value;
              setFeed(next);
              const keeps = (data?.routes ?? []).some(
                (route) => route.id === routeId && (!next || route.feed === next),
              );
              if (!keeps) {
                setRouteId("");
                void load("", showAll);
              }
            }}
            value={feed}
          >
            <option value="">All modes</option>
            {modes.map((mode) => (
              <option key={mode.feed} value={mode.feed}>
                {mode.label} · {mode.routes} route
                {mode.routes === 1 ? "" : "s"}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">
            Route ({routeOptions.length} with vehicles on it)
          </span>
          <select
            className="w-80 rounded border px-2 py-1.5"
            onChange={(event) => plot(event.target.value)}
            value={routeId}
          >
            <option value="">— none —</option>
            {routeOptions.map((route) => (
              <option key={route.id} value={route.id}>
                {route.label} · {route.vehicles} vehicle
                {route.vehicles === 1 ? "" : "s"}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-gray-600">
          <input
            checked={showAll}
            onChange={(event) => {
              setShowAll(event.target.checked);
              void load(routeId.trim(), event.target.checked);
            }}
            type="checkbox"
          />
          every row (not just the weakest {data?.fleet.length ?? 0})
        </label>
        <button
          className="rounded bg-black px-3 py-1.5 text-white disabled:opacity-50"
          disabled={loading}
          type="submit"
        >
          {loading ? "Loading…" : "Reload"}
        </button>
        {data && (
          <span className="text-xs text-gray-600">
            {data.fleet.length} of {data.total} vehicles · as at{" "}
            {hhmm(data.now)}
            {chart
              ? ` · ${chart.routeName}: ${chart.trips.length} scheduled trips, ${chart.vehicles.length} plotted, axis ${chart.axisLength} stops${
                  chart.offAxis
                    ? ` · ${chart.offAxis} off-axis stop calls`
                    : ""
                }`
              : ""}
          </span>
        )}
        {error && <span className="text-xs text-red-700">{error}</span>}
      </form>

      {chart && geom && (
        <svg
          aria-label={`${chart.routeName}: live vehicles against scheduled trips, both directions`}
          className="mt-4 w-full"
          role="img"
          viewBox={`0 0 ${W} ${geom.plotH + PAD.top + PAD.bottom}`}
        >
          <defs>
            {/* Clipped, so lines can carry their whole trip (see poly). */}
            <clipPath id="plot-area">
              <rect
                height={geom.plotH + 8}
                width={W - PAD.left - PAD.right}
                x={PAD.left}
                y={PAD.top - 4}
              />
            </clipPath>
          </defs>
          <line
            stroke="#d1d5db"
            x1={PAD.left}
            x2={PAD.left}
            y1={PAD.top}
            y2={PAD.top + geom.plotH}
          />
          <line
            stroke="#d1d5db"
            x1={PAD.left}
            x2={W - PAD.right}
            y1={PAD.top + geom.plotH}
            y2={PAD.top + geom.plotH}
          />
          {geom.ticks.map((ms) => (
            <g key={ms}>
              <line
                stroke="#f3f4f6"
                x1={geom.x(ms)}
                x2={geom.x(ms)}
                y1={PAD.top}
                y2={PAD.top + geom.plotH}
              />
              <text
                className="fill-gray-500 text-[10px]"
                textAnchor="middle"
                x={geom.x(ms)}
                y={PAD.top + geom.plotH + 16}
              >
                {hhmm(ms)}
              </text>
            </g>
          ))}
          {/* One axis of places shared by both directions: outbound runs down it and inbound back up. */}
          {chart.axisNames.map((name, index) => {
            const label = name.length > 38 ? `${name.slice(0, 37)}…` : name;
            return (
              <g key={`${name}-${index}`}>
                <text
                  className="fill-gray-500 text-[7px]"
                  textAnchor="end"
                  x={PAD.left - 6}
                  y={geom.y(index) + 2.5}
                >
                  {label}
                </text>
                {chart.bothDirections && (
                  <text
                    className="fill-gray-500 text-[7px]"
                    x={W - PAD.right + 6}
                    y={geom.y(index) + 2.5}
                  >
                    {label}
                  </text>
                )}
              </g>
            );
          })}
          <g clipPath="url(#plot-area)">
            {/* Every trip scheduled in the window, faint, coloured by pattern. */}
            {chart.trips.map((trip, index) => (
              <polyline
                fill="none"
                key={`${trip.tripId}-${index}`}
                opacity={0.45}
                points={geom.poly(trip.pts)}
                stroke={patternColor.get(trip.pattern) ?? "#9ca3af"}
                strokeWidth={0.8}
              />
            ))}
            {/* Each vehicle's assigned trip, dashed in the vehicle's colour: a vehicle on time sits on its
                own dashes. */}
            {chart.vehicles.map((vehicle) => {
              if (!vehicle.tripId || vehicle.pts.length === 0) return null;
              const scheduled = scheduledFor(
                vehicle.tripId,
                vehicle.pts[0][0],
              );
              if (!scheduled) return null;
              return (
                <polyline
                  fill="none"
                  key={`assigned-${vehicle.id}`}
                  points={geom.poly(scheduled)}
                  stroke={vehicleColor.get(vehicle.id) ?? "#6b7280"}
                  strokeDasharray="5 4"
                  strokeWidth={1.2}
                />
              );
            })}
            {/* The vehicles, from the feed's predictions for their trip. */}
            {chart.vehicles.map((vehicle) =>
              splitRuns(vehicle.pts).map((run, index) =>
                run.length < 2 ? null : (
                  <polyline
                    fill="none"
                    key={`${vehicle.id}-${index}`}
                    points={geom.poly(run)}
                    stroke={vehicleColor.get(vehicle.id) ?? "#6b7280"}
                    strokeWidth={2}
                  />
                ),
              ),
            )}
          </g>
          {/* Now. */}
          {data && (
            <line
              stroke="#111827"
              strokeDasharray="2 2"
              x1={geom.x(data.now)}
              x2={geom.x(data.now)}
              y1={PAD.top}
              y2={PAD.top + geom.plotH}
            />
          )}
        </svg>
      )}

      {chart && chart.vehicles.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {chart.vehicles.map((vehicle) => (
            <li className="flex items-center gap-1.5" key={vehicle.id}>
              <span
                className="inline-block h-2 w-4 rounded"
                style={{ background: vehicleColor.get(vehicle.id) }}
              />
              <span className="font-medium">{vehicle.id}</span>
              <span className="text-gray-500">
                {SOURCE_LABEL[vehicle.source] ?? vehicle.source}
                {vehicle.predictedStops > 0
                  ? ` · ${vehicle.predictedStops} predicted stops`
                  : " · trip-level delay only"}
              </span>
            </li>
          ))}
        </ul>
      )}

      <table className="mt-6 w-full border-collapse text-xs">
        <thead>
          <tr className="border-b text-left">
            <th className="py-1 pr-2">Vehicle</th>
            <th className="py-1 pr-2">Route</th>
            <th className="py-1 pr-2">Placed by</th>
            <th className="py-1 pr-2">Assignment</th>
            <th className="py-1 pr-2">Trip</th>
            <th className="py-1 pr-2">Plan</th>
            <th className="py-1 pr-2">Predicted</th>
            <th className="py-1 pr-2">Delay</th>
            <th className="py-1 pr-2">Fix age</th>
            <th className="py-1 pr-2">Should be at</th>
            <th className="py-1">Next calls (sched → feed)</th>
          </tr>
        </thead>
        <tbody>
          {(data?.fleet ?? []).map((row) => {
            const state = verdict(row);
            return (
              <tr
                className="cursor-pointer border-b align-top hover:bg-gray-50"
                key={row.id}
                onClick={() => row.routeId && plot(row.routeId)}
                title={row.routeId ? "Plot this route" : "No route to plot"}
              >
                <td className="py-1 pr-2 font-medium">{row.id}</td>
                <td className="py-1 pr-2">{row.routeId ?? "—"}</td>
                <td className="py-1 pr-2 text-gray-600">
                  {SOURCE_LABEL[row.source] ?? row.source}
                </td>
                <td
                  className={`py-1 pr-2 ${state.notable ? "font-semibold text-red-700" : "text-gray-500"}`}
                >
                  {state.label}
                  {row.parked ? " · parked" : ""}
                  {row.ended ? " · ended" : ""}
                </td>
                <td className="py-1 pr-2 font-mono text-[10px] break-all text-gray-600">
                  {row.tripId ?? "—"}
                  {row.startTime ? ` @ ${row.startTime}` : ""}
                </td>
                <td className="py-1 pr-2">{row.planStops ?? "—"}</td>
                <td className="py-1 pr-2">
                  {row.predictedStops || (
                    <span className="text-gray-400">trip only</span>
                  )}
                </td>
                <td className="py-1 pr-2">{mins(row.delayMs)}</td>
                <td className="py-1 pr-2">
                  {row.fixAgeSec == null ? "—" : `${row.fixAgeSec}s`}
                  {row.observed ? "" : " ·"}
                  {row.anchored ? " anchored" : ""}
                </td>
                <td className="py-1 pr-2">{row.atStop ?? "—"}</td>
                <td className="py-1">
                  {row.next.length === 0 ? (
                    <span className="text-gray-400">—</span>
                  ) : (
                    row.next.map((call) => (
                      <span className="mr-3 inline-block" key={call.seq}>
                        {call.name} {hhmm(call.scheduledAtMs)}
                        {call.predictedAtMs != null &&
                        call.predictedAtMs !== call.scheduledAtMs
                          ? ` → ${hhmm(call.predictedAtMs)}`
                          : ""}
                      </span>
                    ))
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </main>
  );
}
